import fs from "node:fs";
import path from "node:path";

export interface UiChangeEvent {
  seq: number;
  file: string;
  at: string;
}

/**
 * Live SSE File Watcher + UI/UX Livestream Page (`GET /livestream` & `GET /api/ui/watch`).
 * Streams every file save in `debugger-service/public/` immediately over SSE so
 * an open browser tab stays continuously synchronized with UI/UX iterations.
 */
export class UiLivestreamHub {
  private static readonly MAX_CLIENTS = 32;
  private clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private backpressureStrikes = new Map<ReadableStreamDefaultController<Uint8Array>, number>();
  private abortCleanups = new Map<ReadableStreamDefaultController<Uint8Array>, () => void>();
  private watcher: fs.FSWatcher | null = null;
  private encoder = new TextEncoder();
  private seq = 0;
  private recent: UiChangeEvent[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private evictions = 0;

  get clientCount(): number {
    return this.clients.size;
  }

  get evictionCount(): number {
    return this.evictions;
  }

  constructor(private publicDir: string) {
    this.startWatcher();
    this.keepaliveTimer = setInterval(() => {
      if (this.clients.size === 0) return;
      const ping = this.encoder.encode(": keepalive\n\n");
      for (const ctrl of this.clients) {
        if (this.handleBackpressure(ctrl)) {
          continue;
        }
        try {
          ctrl.enqueue(ping);
        } catch {
          this.cleanupClient(ctrl);
        }
      }
    }, 15_000);
    if (typeof (this.keepaliveTimer as any).unref === "function") {
      (this.keepaliveTimer as any).unref();
    }
  }

  private handleBackpressure(ctrl: ReadableStreamDefaultController<Uint8Array>): boolean {
    if (ctrl.desiredSize !== null && ctrl.desiredSize <= 0) {
      const strikes = (this.backpressureStrikes.get(ctrl) ?? 0) + 1;
      this.backpressureStrikes.set(ctrl, strikes);
      if (strikes >= 2) {
        this.evictClient(ctrl);
      }
      return true;
    }
    if (this.backpressureStrikes.has(ctrl)) {
      this.backpressureStrikes.delete(ctrl);
    }
    return false;
  }

  private cleanupClient(ctrl: ReadableStreamDefaultController<Uint8Array>) {
    this.clients.delete(ctrl);
    this.backpressureStrikes.delete(ctrl);
    const cleanup = this.abortCleanups.get(ctrl);
    if (cleanup) {
      this.abortCleanups.delete(ctrl);
      try {
        cleanup();
      } catch {}
    }
  }

  private evictClient(ctrl: ReadableStreamDefaultController<Uint8Array>) {
    this.evictions += 1;
    this.cleanupClient(ctrl);
    try {
      ctrl.close();
    } catch {}
  }

  private startWatcher() {
    if (!fs.existsSync(this.publicDir)) return;
    try {
      this.watcher = fs.watch(this.publicDir, { persistent: false }, (_eventType, filename) => {
        const file = String(filename || "public");
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.seq += 1;
          const ev: UiChangeEvent = { seq: this.seq, file, at: new Date().toISOString() };
          this.recent = [ev, ...this.recent].slice(0, 30);
          this.broadcast("ui-change", ev);
        }, 120);
      });
    } catch {
      // Fallback gracefully if OS watcher unavailable
    }
  }

  broadcast(eventName: string, payload: unknown) {
    const chunk = this.encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    for (const ctrl of this.clients) {
      if (this.handleBackpressure(ctrl)) {
        continue;
      }
      try {
        ctrl.enqueue(chunk);
      } catch {
        this.cleanupClient(ctrl);
      }
    }
  }

  createSseResponse(corsHeaders: Record<string, string>, signal?: AbortSignal): Response {
    if (this.clients.size >= UiLivestreamHub.MAX_CLIENTS) {
      return new Response(
        JSON.stringify({ ok: false, error: `SSE client limit reached (${UiLivestreamHub.MAX_CLIENTS})` }),
        {
          status: 503,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...corsHeaders,
          },
        },
      );
    }

    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const onAbort = () => {
      if (controllerRef) {
        this.evictClient(controllerRef);
        controllerRef = null;
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        if (signal?.aborted) {
          try {
            controller.close();
          } catch {}
          return;
        }
        controllerRef = controller;
        this.clients.add(controller);
        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
          this.abortCleanups.set(controller, () => signal.removeEventListener("abort", onAbort));
        }
        try {
          controller.enqueue(
            this.encoder.encode(
              `event: hello\ndata: ${JSON.stringify({ ok: true, seq: this.seq, recent: this.recent })}\n\n`,
            ),
          );
        } catch {
          this.evictClient(controller);
          controllerRef = null;
        }
      },
      cancel: () => {
        if (controllerRef) {
          this.cleanupClient(controllerRef);
          controllerRef = null;
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...corsHeaders,
      },
    });
  }

  close() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    try {
      this.watcher?.close();
    } catch {}
    for (const ctrl of this.clients) {
      try {
        ctrl.close();
      } catch {}
    }
    for (const cleanup of this.abortCleanups.values()) {
      try {
        cleanup();
      } catch {}
    }
    this.clients.clear();
    this.backpressureStrikes.clear();
    this.abortCleanups.clear();
  }
}

export function renderLivestreamHtml(baseUrl: string, nonce?: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid livestream baseUrl protocol: ${parsed.protocol}`);
  }
  const safeBaseUrl = `${parsed.origin}/`;
  const escapedAttrBaseUrl = safeBaseUrl
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const jsBaseUrlLiteral = JSON.stringify(safeBaseUrl).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Live UI/UX Stream · State Machine Debugger</title>
  <style>
    :root { --bg:#161513; --panel:#1E1C19; --border:#332F29; --text:#EDE8DE; --muted:#9E9688; --accent:#D47A58; --ok:#6EB292; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif; background:var(--bg); color:var(--text); height:100vh; display:flex; flex-direction:column; overflow:hidden; }
    header { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 14px; background:var(--panel); border-bottom:1px solid var(--border); font-size:12px; flex-wrap:wrap; }
    .dot { width:8px; height:8px; border-radius:50%; background:var(--ok); display:inline-block; box-shadow:0 0 8px var(--ok); }
    .row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
    button { background:#26231F; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:5px 10px; font-size:12px; cursor:pointer; }
    button:hover { border-color:var(--accent); }
    button.active { background:#38241C; border-color:var(--accent); }
    main { flex:1; display:grid; grid-template-columns:1fr 340px; min-height:0; }
    .stage { background:#191714; display:flex; justify-content:center; align-items:stretch; padding:10px; overflow:auto; }
    iframe { border:1px solid var(--border); border-radius:10px; background:#fff; width:100%; height:100%; transition:width .2s ease; }
    iframe.compact { width:420px; }
    aside { background:var(--panel); border-left:1px solid var(--border); display:flex; flex-direction:column; min-height:0; }
    .sec { padding:10px 12px; border-bottom:1px solid var(--border); font-size:12px; }
    .sec h3 { margin:0 0 6px; font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); }
    .feed { flex:1; overflow:auto; padding:10px 12px; display:flex; flex-direction:column; gap:6px; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; }
    .ev { padding:6px 8px; border:1px solid var(--border); border-radius:6px; background:rgba(255,255,255,.02); }
    .ev strong { color:var(--accent); }
    .film { display:flex; gap:6px; overflow-x:auto; padding-top:6px; }
    .film img { height:68px; border-radius:4px; border:1px solid var(--border); cursor:pointer; }
    @media (max-width:900px) { main { grid-template-columns:1fr; } aside { max-height:240px; border-left:0; border-top:1px solid var(--border); } }
  </style>
</head>
<body>
  <header>
    <div class="row">
      <span class="dot" id="sse-dot"></span>
      <strong>LIVE UI/UX STREAM</strong>
      <span id="sse-state" style="color:var(--muted)">Connecting SSE…</span>
      <span id="loop-pill" style="color:var(--ok)">Loops: …</span>
    </div>
    <div class="row">
      <button id="btn-desk" class="active">Desktop (100%)</button>
      <button id="btn-mob">Compact (420px)</button>
      <button id="btn-reload">Force Reload</button>
      <button id="btn-snap">Capture CDP Frame</button>
      <a href="/" target="_blank" style="color:var(--accent);text-decoration:none">Open Full App ↗</a>
    </div>
  </header>
  <main>
    <div class="stage"><iframe id="preview" src="${escapedAttrBaseUrl}" title="Live State Machine Debugger Preview"></iframe></div>
    <aside>
      <div class="sec">
        <h3>CDP Visual Filmstrip</h3>
        <div id="cdp-meta" style="color:var(--muted)">Click "Capture CDP Frame" or wait for auto-reload</div>
        <div class="film" id="film"></div>
      </div>
      <div class="sec"><h3>Live SSE & Loop Events</h3></div>
      <div class="feed" id="feed"></div>
    </aside>
  </main>
  <script${nonce ? ` nonce="${nonce.replace(/"/g, "")}"` : ""}>
    const frame = document.getElementById('preview');
    const feed = document.getElementById('feed');
    const film = document.getElementById('film');
    const sseState = document.getElementById('sse-state');
    const loopPill = document.getElementById('loop-pill');
    const cdpMeta = document.getElementById('cdp-meta');

    function pushLog(tag, msg) {
      const div = document.createElement('div');
      div.className = 'ev';
      const strong = document.createElement('strong');
      strong.textContent = String(tag ?? '');
      div.appendChild(strong);
      div.appendChild(document.createTextNode(' ' + String(msg ?? '')));
      const ts = document.createElement('div');
      ts.style.color = 'var(--muted)';
      ts.textContent = new Date().toLocaleTimeString();
      div.appendChild(ts);
      feed.prepend(div);
      while (feed.children.length > 40) feed.lastChild.remove();
    }

    function reloadPreview(reason) {
      frame.src = '/?live=' + Date.now();
      pushLog('RELOAD', reason);
    }

    document.getElementById('btn-desk').onclick = () => { frame.classList.remove('compact'); };
    document.getElementById('btn-mob').onclick = () => { frame.classList.add('compact'); };
    document.getElementById('btn-reload').onclick = () => reloadPreview('manual reload');
    document.getElementById('btn-snap').onclick = async () => {
      cdpMeta.textContent = 'Capturing real Chrome CDPSession frame…';
      try {
        const r = await fetch('/api/cdp/xray', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: ${jsBaseUrlLiteral}, includeScreenshots: true, includeCompact: false })
        }).then(x => x.json());
        cdpMeta.textContent = r.summary || 'Captured';
        if (r.desktop && r.desktop.screenshotBase64) {
          const img = document.createElement('img');
          img.src = 'data:image/png;base64,' + r.desktop.screenshotBase64;
          img.title = r.summary || '';
          film.prepend(img);
          while (film.children.length > 12) film.lastChild.remove();
        }
        pushLog('CDP X-RAY', r.summary || 'ok');
      } catch (e) { cdpMeta.textContent = 'CDP error: ' + e.message; }
    };

    let es = null;
    async function connectStream() {
      let ticket = '';
      try {
        const ticketRes = await fetch('/api/ui/watch/ticket', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}'
        });
        if (ticketRes.ok) {
          const ticketData = await ticketRes.json();
          ticket = String(ticketData.ticket || '');
        }
      } catch {}
      if (!ticket) {
        sseState.textContent = 'SSE ticket unavailable';
        setTimeout(connectStream, 3000);
        return;
      }
      if (es) { try { es.close(); } catch {} }
      es = new EventSource('/api/ui/watch?ticket=' + encodeURIComponent(ticket));
      es.addEventListener('hello', (e) => {
        sseState.textContent = 'SSE Live (watching debugger-service/public)';
        pushLog('SSE', 'Connected — auto-reloads on every UI/CSS/SVG change');
      });
      es.addEventListener('ui-change', (e) => {
        const d = JSON.parse(e.data);
        reloadPreview('file updated: ' + d.file + ' (#' + d.seq + ')');
      });
      es.onerror = () => {
        sseState.textContent = 'Reconnecting SSE…';
        try { es.close(); } catch {}
        es = null;
        setTimeout(connectStream, 3000);
      };
    }
    connectStream();

    let pollInFlight = false;
    async function pollLoops() {
      if (document.hidden) return;
      if (pollInFlight) return;
      pollInFlight = true;
      try {
        const s = await fetch('http://127.0.0.1:4130/api/loop/state', { signal: AbortSignal.timeout(3000) }).then(r => r.json());
        if (s && s.activeFocus) {
          loopPill.textContent = 'Focus: ' + s.activeFocus.targetService + ' · iter #' + s.activeFocus.iteration;
        }
      } catch {} finally {
        pollInFlight = false;
      }
    }
    pollLoops();
    setInterval(pollLoops, 4000);
  </script>
</body>
</html>`;
}

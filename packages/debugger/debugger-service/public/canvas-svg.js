(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const VW = 760;
  const VH = 390;
  const NODE_R = 32;
  const SUBS = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];
  const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫"];

  function toSub(n) {
    return String(n).split("").map((d) => SUBS[Number(d)] || d).join("");
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function getMooreMeta(aut) {
    const map = new Map();
    if (!aut || !Array.isArray(aut.states)) return map;
    const isClassicQ = aut.states.every((s) => /^Q\d+$/i.test(s.id));
    aut.states.forEach((s, idx) => {
      const qLabel = "q" + toSub(idx + 1);
      const isAccept = s.kind === "accept" || (aut.acceptStates || []).includes(s.id);
      const hasBp = Array.isArray(s.breakpointTools) && s.breakpointTools.length > 0;
      let shortOut = isAccept ? "1" : "0";
      let fullOut = isAccept ? "1" : "0";
      if (!isClassicQ) {
        if (hasBp) {
          shortOut = "BP";
          fullOut = "pause:" + s.breakpointTools.join(",");
        } else if (isAccept) {
          shortOut = "1";
          fullOut = "1 (accept)";
        } else if (s.kind === "gate") {
          shortOut = "G";
          fullOut = "gate";
        }
      }
      map.set(s.id, {
        idx: idx + 1,
        qLabel,
        shortOut,
        fullOut,
        isAccept,
        isClassicQ,
        hasBp,
      });
    });
    return map;
  }

  function storageKey(aut) {
    return "moore-pos-v3:" + (aut.automatonId || aut.name || "default");
  }

  function loadPositions(aut) {
    try {
      const raw = localStorage.getItem(storageKey(aut));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
    return null;
  }

  function savePositions(aut, posMap) {
    try {
      const obj = {};
      for (const [id, p] of posMap.entries()) {
        obj[id] = { x: Math.round(p.x), y: Math.round(p.y) };
      }
      localStorage.setItem(storageKey(aut), JSON.stringify(obj));
    } catch {}
  }

  function resetLayout(automatonId) {
    try {
      localStorage.removeItem("moore-pos-v3:" + automatonId);
    } catch {}
  }

  function computeDefaultPositions(aut) {
    const pos = new Map();
    const states = aut.states || [];
    const n = states.length;
    if (n === 0) return pos;

    // Classic 4-state Moore Machine B diamond layout
    if (n === 4) {
      const coords = [
        { x: 165, y: 195 },
        { x: 380, y: 92 },
        { x: 380, y: 298 },
        { x: 595, y: 195 },
      ];
      states.forEach((s, i) => pos.set(s.id, { ...coords[i] }));
      return pos;
    }

    // Golden 6-state arched layout (mathematically verified zero pill overlap; matches Release 1.0 diagram)
    if (n === 6) {
      const coords = [
        { x: 96, y: 266 },
        { x: 130, y: 96 },
        { x: 312, y: 96 },
        { x: 660, y: 326 },
        { x: 518, y: 116 },
        { x: 712, y: 116 },
      ];
      states.forEach((s, i) => pos.set(s.id, { ...coords[i] }));
      return pos;
    }

    // BFS depth layering for general N-state automatons
    const adj = new Map();
    for (const t of aut.transitions || []) {
      const arr = adj.get(t.from) || [];
      arr.push(t.to);
      adj.set(t.from, arr);
    }
    const depth = new Map();
    const start = aut.initialState || states[0].id;
    depth.set(start, 0);
    const q = [start];
    while (q.length > 0) {
      const cur = q.shift();
      const d = depth.get(cur);
      for (const nxt of adj.get(cur) || []) {
        if (!depth.has(nxt)) {
          depth.set(nxt, d + 1);
          q.push(nxt);
        }
      }
    }
    let maxD = 0;
    for (const s of states) {
      if (!depth.has(s.id)) depth.set(s.id, maxD + 1);
      maxD = Math.max(maxD, depth.get(s.id));
    }
    const cols = new Map();
    for (const s of states) {
      const d = depth.get(s.id);
      const list = cols.get(d) || [];
      list.push(s.id);
      cols.set(d, list);
    }
    const colKeys = [...cols.keys()].sort((a, b) => a - b);
    const leftPad = 128;
    const rightPad = 78;
    const usableW = VW - leftPad - rightPad;
    const stepX = colKeys.length > 1 ? usableW / (colKeys.length - 1) : 0;

    colKeys.forEach((ck, ci) => {
      const ids = cols.get(ck);
      const x = colKeys.length === 1 ? VW / 2 : leftPad + ci * stepX;
      if (ids.length === 1) {
        const stagger = colKeys.length >= 5 ? (ci % 2 === 0 ? -24 : 24) : 0;
        pos.set(ids[0], { x, y: VH / 2 + stagger });
      } else {
        const span = Math.min(220, (ids.length - 1) * 116);
        const topY = VH / 2 - span / 2;
        ids.forEach((id, ri) => {
          pos.set(id, { x, y: topY + (span * ri) / (ids.length - 1) });
        });
      }
    });
    return pos;
  }

  function buildDefs(svg) {
    const defs = svgEl("defs");

    // Subtle drafting dot grid
    const dots = svgEl("pattern", { id: "moore-dots", width: 22, height: 22, patternUnits: "userSpaceOnUse" });
    dots.appendChild(svgEl("circle", { cx: 11, cy: 11, r: 0.85, fill: "var(--svg-dot-grid)" }));
    defs.appendChild(dots);

    // Subtle organic pencil-drawn stroke filter (negative x/y bounds cover local node circles AND horizontal paths)
    const flt = svgEl("filter", { id: "pencil-stroke", filterUnits: "userSpaceOnUse", x: -80, y: -80, width: VW + 160, height: VH + 160 });
    flt.appendChild(svgEl("feTurbulence", { type: "fractalNoise", baseFrequency: "0.038", numOctaves: 2, result: "n" }));
    flt.appendChild(svgEl("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "0.85", xChannelSelector: "R", yChannelSelector: "G" }));
    defs.appendChild(flt);

    // Tokenized Soft Diagonal-Hatch Patterns for each state role
    const roles = [
      ["initial", "var(--state-initial-fill)"],
      ["normal", "var(--state-normal-fill)"],
      ["gate", "var(--state-gate-fill)"],
      ["accept", "var(--state-accept-fill)"],
    ];
    for (const [role, fillVar] of roles) {
      const pat = svgEl("pattern", {
        id: "hatch-" + role,
        width: 7,
        height: 7,
        patternUnits: "userSpaceOnUse",
        patternTransform: "rotate(42)",
      });
      pat.appendChild(svgEl("rect", { width: 7, height: 7, fill: fillVar }));
      pat.appendChild(svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 7, stroke: "var(--hatch-stroke)", "stroke-width": 1.35 }));
      defs.appendChild(pat);
    }

    // Crisp classic arrowheads
    const markers = [
      ["arrow-default", "var(--svg-edge)"],
      ["arrow-active", "var(--svg-edge-active)"],
      ["arrow-bp", "var(--svg-edge-bp)"],
    ];
    for (const [id, color] of markers) {
      const mk = svgEl("marker", {
        id,
        viewBox: "0 0 10 8",
        refX: 9,
        refY: 4,
        markerWidth: 8.5,
        markerHeight: 7,
        orient: "auto",
      });
      mk.appendChild(svgEl("path", { d: "M 0.5 0.8 L 9.2 4 L 0.5 7.2 L 2.2 4 Z", fill: color }));
      defs.appendChild(mk);
    }

    svg.appendChild(defs);
  }

  function groupEdges(transitions) {
    const map = new Map();
    for (const t of transitions || []) {
      const key = t.from + "->" + t.to;
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          from: t.from,
          to: t.to,
          events: [],
          guards: [],
          transitionIds: [],
          breakpoint: false,
          primaryTransition: t,
        };
        map.set(key, g);
      }
      if (!g.events.includes(t.event)) g.events.push(t.event);
      if (t.guard && !g.guards.includes(t.guard)) g.guards.push(t.guard);
      g.transitionIds.push(t.id);
      if (t.breakpoint) g.breakpoint = true;
    }
    return [...map.values()];
  }

  function computeEdgeGeometry(g, posMap, hasReverse, centroid) {
    const p1 = posMap.get(g.from);
    const p2 = posMap.get(g.to);
    if (!p1 || !p2) return null;

    // Self-loop protruding cleanly away from centroid
    if (g.from === g.to) {
      const vx = p1.x - centroid.x;
      const vy = p1.y - centroid.y;
      const len = Math.hypot(vx, vy) || 1;
      const ux = len < 10 ? 1 : vx / len;
      const uy = len < 10 ? 0 : vy / len;
      const a1 = Math.atan2(uy, ux) - 0.52;
      const a2 = Math.atan2(uy, ux) + 0.52;
      const sx = p1.x + Math.cos(a1) * (NODE_R + 2);
      const sy = p1.y + Math.sin(a1) * (NODE_R + 2);
      const ex = p1.x + Math.cos(a2) * (NODE_R + 3);
      const ey = p1.y + Math.sin(a2) * (NODE_R + 3);
      const c1x = p1.x + Math.cos(a1 - 0.25) * (NODE_R + 58);
      const c1y = p1.y + Math.sin(a1 - 0.25) * (NODE_R + 58);
      const c2x = p1.x + Math.cos(a2 + 0.25) * (NODE_R + 58);
      const c2y = p1.y + Math.sin(a2 + 0.25) * (NODE_R + 58);
      const lx = p1.x + ux * (NODE_R + 54);
      const ly = p1.y + uy * (NODE_R + 54);
      const bx = p1.x + Math.cos(a1 - 0.1) * (NODE_R + 24);
      const by = p1.y + Math.sin(a1 - 0.1) * (NODE_R + 24);
      return { d: `M ${sx} ${sy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${ex} ${ey}`, lx, ly, bx, by };
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;

    // Parallel separated straight arrows for bidirectional pairs (Moore Machine B signature!)
    if (hasReverse) {
      const sep = 12;
      const rPad = NODE_R + 4;
      const sx = p1.x + ux * rPad + nx * sep;
      const sy = p1.y + uy * rPad + ny * sep;
      const ex = p2.x - ux * (rPad + 2) + nx * sep;
      const ey = p2.y - uy * (rPad + 2) + ny * sep;
      const lx = (sx + ex) / 2 + nx * 13;
      const ly = (sy + ey) / 2 + ny * 13;
      const bx = sx + (ex - sx) * 0.24 + nx * 11;
      const by = sy + (ey - sy) * 0.24 + ny * 11;
      return { d: `M ${sx} ${sy} L ${ex} ${ey}`, lx, ly, bx, by };
    }

    // Gentle bow for backward/long-span transitions, crisp straight/slight arc otherwise
    const isBackward = dx < -45;
    const curve = isBackward ? 74 : dist > 260 ? 32 : 0;
    const rPad = NODE_R + 4;
    if (curve === 0) {
      const sx = p1.x + ux * rPad;
      const sy = p1.y + uy * rPad;
      const ex = p2.x - ux * (rPad + 2);
      const ey = p2.y - uy * (rPad + 2);
      const lx = (sx + ex) / 2 + nx * 12;
      const ly = (sy + ey) / 2 + ny * 12;
      const bx = sx + (ex - sx) * 0.22 - nx * 14;
      const by = sy + (ey - sy) * 0.22 - ny * 14;
      return { d: `M ${sx} ${sy} L ${ex} ${ey}`, lx, ly, bx, by };
    }

    const mx = (p1.x + p2.x) / 2 + nx * curve;
    const my = (p1.y + p2.y) / 2 + ny * curve;
    const sa = Math.atan2(my - p1.y, mx - p1.x);
    const ea = Math.atan2(my - p2.y, mx - p2.x);
    const sx = p1.x + Math.cos(sa) * rPad;
    const sy = p1.y + Math.sin(sa) * rPad;
    const ex = p2.x + Math.cos(ea) * (rPad + 2);
    const ey = p2.y + Math.sin(ea) * (rPad + 2);
    const lx = 0.25 * sx + 0.5 * mx + 0.25 * ex;
    const ly = 0.25 * sy + 0.5 * my + 0.25 * ey;
    const bx = 0.774 * sx + 0.211 * mx + 0.014 * ex - nx * 6;
    const by = 0.774 * sy + 0.211 * my + 0.014 * ey - ny * 6;
    return { d: `M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`, lx, ly, bx, by };
  }

  function render(container, opts, callbacks) {
    const aut = opts.automaton;
    const connectMode = Boolean(opts.connectMode);
    const hatched = opts.canvasStyle !== "ink";
    const selectedState = opts.selectedState || (aut ? aut.currentState : null);

    while (container.firstChild) container.removeChild(container.firstChild);
    if (!aut || !aut.states || aut.states.length === 0) return;

    const mooreMeta = getMooreMeta(aut);
    const saved = loadPositions(aut);
    const posMap = computeDefaultPositions(aut);
    if (saved) {
      for (const s of aut.states) {
        if (saved[s.id] && Number.isFinite(saved[s.id].x) && Number.isFinite(saved[s.id].y)) {
          posMap.set(s.id, { x: saved[s.id].x, y: saved[s.id].y });
        }
      }
    }

    const svg = svgEl("svg", {
      class: "automaton-svg",
      viewBox: `0 0 ${VW} ${VH}`,
      role: "img",
      "aria-label": `${aut.name} state transition diagram`,
    });
    buildDefs(svg);
    svg.appendChild(svgEl("rect", { width: VW, height: VH, fill: "url(#moore-dots)" }));

    const entryLayer = svgEl("g", { class: "layer-entry" });
    const edgeLayer = svgEl("g", { class: "layer-edges" });
    const nodeLayer = svgEl("g", { class: "layer-nodes" });
    const rubberLine = svgEl("line", { class: "svg-rubber-line", visibility: "hidden" });
    svg.appendChild(entryLayer);
    svg.appendChild(edgeLayer);
    svg.appendChild(nodeLayer);
    svg.appendChild(rubberLine);

    const grouped = groupEdges(aut.transitions);
    const pairKeys = new Set(grouped.map((g) => g.key));
    const edgeRefs = [];

    function calcCentroid() {
      let cx = 0;
      let cy = 0;
      for (const p of posMap.values()) {
        cx += p.x;
        cy += p.y;
      }
      return { x: cx / posMap.size, y: cy / posMap.size };
    }

    // Entry dot + arrow pointing cleanly into initial state
    const entryDot = svgEl("circle", { r: 4.5, fill: "var(--svg-entry-dot)" });
    const entryText = svgEl("text", { class: "svg-entry-label" }, "Entry");
    const entryPath = svgEl("path", {
      class: "svg-edge-path",
      "marker-end": "url(#arrow-default)",
      filter: "url(#pencil-stroke)",
    });
    entryLayer.appendChild(entryPath);
    entryLayer.appendChild(entryDot);
    entryLayer.appendChild(entryText);

    function updateEntry() {
      const p0 = posMap.get(aut.initialState);
      if (!p0) return;
      const ex = Math.max(26, p0.x - 86);
      const ey = p0.y;
      entryDot.setAttribute("cx", ex);
      entryDot.setAttribute("cy", ey);
      entryText.setAttribute("x", ex);
      entryText.setAttribute("y", ey - 11);
      entryPath.setAttribute("d", `M ${ex + 6} ${ey} L ${p0.x - NODE_R - 5} ${ey}`);
    }

    // Build all edges
    grouped.forEach((g, idx) => {
      const isOutgoing = g.from === aut.currentState;
      const marker = g.breakpoint
        ? "url(#arrow-bp)"
        : isOutgoing
        ? "url(#arrow-active)"
        : "url(#arrow-default)";
      const pathCls = "svg-edge-path" + (isOutgoing ? " is-active" : "") + (g.breakpoint ? " is-bp" : "");
      const path = svgEl("path", { class: pathCls, "marker-end": marker, filter: "url(#pencil-stroke)" });

      // Step-order numbered badge (①, ②, ③...)
      const badgeG = svgEl("g", { class: "svg-step-badge" });
      badgeG.appendChild(svgEl("circle", { r: 8.5 }));
      badgeG.appendChild(svgEl("text", {}, CIRCLED[idx] || String(idx + 1)));

      // Clickable edge pill (>= 26px tall, >= 40px wide for comfortable hit targets)
      const labelText = g.events.join(", ");
      const pillW = Math.max(42, labelText.length * 7.2 + (g.breakpoint ? 26 : 16));
      const pillH = 26;
      const pillG = svgEl("g", {
        class: "svg-edge-pill" + (g.breakpoint ? " is-bp" : isOutgoing ? " is-active" : ""),
        "data-testid": "edge-pill-" + g.primaryTransition.id,
      });
      pillG.appendChild(svgEl("title", null, `Transition ${g.from} → ${g.to} on ${labelText} (Click: toggle BP · Shift+Click: step)`));
      pillG.appendChild(svgEl("rect", { x: -pillW / 2, y: -pillH / 2, width: pillW, height: pillH, rx: 13 }));
      if (g.breakpoint) {
        pillG.appendChild(svgEl("circle", { cx: -pillW / 2 + 10, cy: 0, r: 3.5, fill: "var(--danger-solid)" }));
      }
      pillG.appendChild(svgEl("text", { class: "svg-edge-text", x: g.breakpoint ? 5 : 0, y: 0 }, labelText));

      const onActivateEdge = (ev) => {
        ev.stopPropagation();
        if (ev.shiftKey && callbacks.onStepEvent) {
          callbacks.onStepEvent(g.events[0], g.to);
        } else if (callbacks.onToggleBreakpoint) {
          callbacks.onToggleBreakpoint(g.primaryTransition.id);
        }
      };
      pillG.addEventListener("click", onActivateEdge);
      pillG.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onActivateEdge(ev);
        }
      });

      edgeLayer.appendChild(path);
      edgeLayer.appendChild(badgeG);
      edgeLayer.appendChild(pillG);
      edgeRefs.push({ g, path, badgeG, pillG, hasReverse: g.from !== g.to && pairKeys.has(g.to + "->" + g.from) });
    });

    function updateAllEdges() {
      const centroid = calcCentroid();
      for (const ref of edgeRefs) {
        const geom = computeEdgeGeometry(ref.g, posMap, ref.hasReverse, centroid);
        if (!geom) continue;
        ref.path.setAttribute("d", geom.d);
        ref.pillG.setAttribute("transform", `translate(${geom.lx.toFixed(1)}, ${geom.ly.toFixed(1)})`);
        ref.badgeG.setAttribute("transform", `translate(${geom.bx.toFixed(1)}, ${geom.by.toFixed(1)})`);
      }
      updateEntry();
    }

    function clientToSvg(clientX, clientY) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
    }

    // Build circular Moore state nodes
    const nodeGroups = new Map();
    for (const s of aut.states) {
      const p = posMap.get(s.id);
      const meta = mooreMeta.get(s.id);
      const isCurrent = s.id === aut.currentState;
      const isSelected = s.id === selectedState;
      const role = meta.isAccept ? "accept" : s.kind === "initial" ? "initial" : s.kind === "gate" || meta.hasBp ? "gate" : "normal";

      const g = svgEl("g", {
        class: "svg-node",
        transform: `translate(${p.x}, ${p.y})`,
        role: "button",
        tabindex: "0",
        "data-state-id": s.id,
        "data-testid": "state-node-" + s.id,
        "aria-label": `State ${meta.qLabel} (${s.id}), output ${meta.fullOut}${isCurrent ? ", active" : ""}`,
      });

      if (isCurrent) {
        g.appendChild(svgEl("circle", { class: "svg-node-halo", r: NODE_R + 7 }));
      }

      const circleFill = hatched ? `url(#hatch-${role})` : "var(--svg-node-ink-bg)";
      const circleStroke = isSelected || isCurrent
        ? "var(--accent)"
        : hatched
        ? `var(--state-${role}-stroke)`
        : "var(--svg-node-ink-stroke)";

      g.appendChild(svgEl("circle", {
        class: "svg-node-circle",
        r: NODE_R,
        fill: circleFill,
        stroke: circleStroke,
        filter: "url(#pencil-stroke)",
      }));

      if (meta.isAccept) {
        g.appendChild(svgEl("circle", {
          class: "svg-node-inner",
          r: NODE_R - 5.5,
          stroke: circleStroke,
          filter: "url(#pencil-stroke)",
        }));
      }

      // Classic Moore inside label: q₁ ; 0 or q₄ ; 1
      g.appendChild(svgEl("text", { class: "svg-node-moore", y: 0 }, `${meta.qLabel} ; ${meta.shortOut}`));

      // Semantic state name cleanly below circle (for non-Q1..Q4 automatons)
      if (!meta.isClassicQ) {
        g.appendChild(svgEl("text", { class: "svg-node-sub", y: NODE_R + 15 }, s.id));
      }

      // Breakpoint badge above circle if state has breakpointTools
      if (meta.hasBp) {
        const bpTxt = "BP: " + s.breakpointTools[0];
        const bpW = Math.max(52, bpTxt.length * 6.5 + 12);
        const bpG = svgEl("g", { class: "svg-bp-chip", transform: `translate(0, ${-(NODE_R + 14)})` });
        bpG.appendChild(svgEl("rect", { x: -bpW / 2, y: -9, width: bpW, height: 18, rx: 9 }));
        bpG.appendChild(svgEl("text", {}, bpTxt));
        g.appendChild(bpG);
      }

      // 60fps Pointer Drag + Shift/Connect-Mode Rubber-Band Wiring
      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        g.setPointerCapture(ev.pointerId);
        const startSvg = clientToSvg(ev.clientX, ev.clientY);
        const orig = { ...posMap.get(s.id) };
        const wiring = connectMode || ev.shiftKey;
        let moved = false;
        let rafPending = false;
        let lastPt = startSvg;

        if (wiring) {
          rubberLine.setAttribute("x1", orig.x);
          rubberLine.setAttribute("y1", orig.y);
          rubberLine.setAttribute("x2", orig.x);
          rubberLine.setAttribute("y2", orig.y);
          rubberLine.setAttribute("visibility", "visible");
        } else {
          g.classList.add("is-dragging");
        }

        const applyFrame = () => {
          rafPending = false;
          if (wiring) {
            rubberLine.setAttribute("x2", lastPt.x);
            rubberLine.setAttribute("y2", lastPt.y);
          } else {
            const nx = Math.max(46, Math.min(VW - 46, orig.x + (lastPt.x - startSvg.x)));
            const ny = Math.max(46, Math.min(VH - 46, orig.y + (lastPt.y - startSvg.y)));
            posMap.set(s.id, { x: nx, y: ny });
            g.setAttribute("transform", `translate(${nx.toFixed(1)}, ${ny.toFixed(1)})`);
            updateAllEdges();
          }
        };

        const onMove = (mv) => {
          lastPt = clientToSvg(mv.clientX, mv.clientY);
          if (Math.hypot(lastPt.x - startSvg.x, lastPt.y - startSvg.y) > 4) moved = true;
          if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(applyFrame);
          }
        };

        const onUp = (up) => {
          g.removeEventListener("pointermove", onMove);
          g.removeEventListener("pointerup", onUp);
          g.removeEventListener("pointercancel", onUp);
          g.classList.remove("is-dragging");
          rubberLine.setAttribute("visibility", "hidden");

          if (wiring) {
            const endPt = clientToSvg(up.clientX, up.clientY);
            let targetId = null;
            for (const [id, pt] of posMap.entries()) {
              if (Math.hypot(pt.x - endPt.x, pt.y - endPt.y) <= NODE_R + 14) {
                targetId = id;
                break;
              }
            }
            if (targetId && callbacks.onConnectEdge) {
              callbacks.onConnectEdge(s.id, targetId);
            }
          } else if (moved) {
            savePositions(aut, posMap);
          } else if (callbacks.onSelectState) {
            callbacks.onSelectState(s.id);
          }
        };

        g.addEventListener("pointermove", onMove);
        g.addEventListener("pointerup", onUp);
        g.addEventListener("pointercancel", onUp);
      });

      g.addEventListener("keydown", (ev) => {
        if ((ev.key === "Enter" || ev.key === " ") && callbacks.onSelectState) {
          ev.preventDefault();
          callbacks.onSelectState(s.id);
        }
      });

      nodeLayer.appendChild(g);
      nodeGroups.set(s.id, g);
    }

    updateAllEdges();
    container.appendChild(svg);
  }

  window.MooreCanvas = { render, resetLayout, getMooreMeta };
})();

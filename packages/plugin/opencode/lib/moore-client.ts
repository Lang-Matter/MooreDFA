/**
 * Loopback HTTP client for the Moore Automaton symmetric reverse-driver
 * (`POST /api/reverse/dispatch`, `GET /api/moore/object-manifest`, `GET /api/automaton/list`).
 * Every call is bounded by an AbortSignal timeout and never throws from hooks.
 */

export interface MooreAutomatonSummary {
  automatonId: string | null;
  name: string | null;
  state: string | null;
  stepCount: number | null;
}

export interface MooreDispatchResult {
  ok: boolean;
  verb: string;
  [key: string]: unknown;
}

export interface MooreClientLike {
  baseUrl: string;
  dispatch(verb: string, args: Record<string, unknown>, origin?: string): Promise<MooreDispatchResult>;
  listAutomatons(): Promise<Record<string, unknown>>;
  manifest(): Promise<Record<string, unknown>>;
}

export class MooreClient implements MooreClientLike {
  readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 8000) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
  }

  async dispatch(verb: string, args: Record<string, unknown> = {}, origin = "opencode"): Promise<MooreDispatchResult> {
    const res = await fetch(`${this.baseUrl}/api/reverse/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verb, origin, args }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Moore dispatch ${verb}: non-JSON response (HTTP ${res.status})`);
    }
    if (!res.ok || data?.ok === false) {
      throw new Error(`Moore dispatch ${verb} failed (HTTP ${res.status}): ${data?.error || text.slice(0, 200)}`);
    }
    return data as MooreDispatchResult;
  }

  async listAutomatons(): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl}/api/automaton/list`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Moore automaton list failed (HTTP ${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  }

  async manifest(): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl}/api/moore/object-manifest`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`Moore object manifest failed (HTTP ${res.status})`);
    return (await res.json()) as Record<string, unknown>;
  }
}

export function extractAutomatonSummary(input: unknown): MooreAutomatonSummary {
  const root = input && typeof input === "object" ? (input as Record<string, any>) : {};
  const aut = root.automaton && typeof root.automaton === "object" ? root.automaton : root;
  const automatonId = typeof aut.automatonId === "string" ? aut.automatonId : null;
  const name = typeof aut.name === "string" ? aut.name : null;
  const state = typeof aut.currentState === "string" ? aut.currentState : typeof aut.state === "string" ? aut.state : null;
  const stepCount = typeof aut.stepCount === "number" ? aut.stepCount : null;
  return { automatonId, name, state, stepCount };
}

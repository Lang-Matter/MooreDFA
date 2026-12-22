export type SloBucket = "health" | "step_c4" | "sqlite_ro" | "ui_frame";

export interface SloBucketSnapshot {
  p95: number;
  max: number;
  count: number;
}

export interface SloSnapshot extends Record<SloBucket, SloBucketSnapshot> {
  sseClients: number;
  sseEvictions: number;
  zeroToleranceViolations: number;
}

const BUCKETS: readonly SloBucket[] = ["health", "step_c4", "sqlite_ro", "ui_frame"];
const CAPACITY = 128;

export class HealthSloProbe {
  private readonly rings = { health: new Float64Array(CAPACITY), step_c4: new Float64Array(CAPACITY), sqlite_ro: new Float64Array(CAPACITY), ui_frame: new Float64Array(CAPACITY) };
  private readonly counts: Record<SloBucket, number> = { health: 0, step_c4: 0, sqlite_ro: 0, ui_frame: 0 };
  private readonly cursors: Record<SloBucket, number> = { health: 0, step_c4: 0, sqlite_ro: 0, ui_frame: 0 };
  private readonly scratch = new Float64Array(CAPACITY);
  private violations = 0;

  constructor(private readonly counters?: () => { sseClients: number; sseEvictions: number }) {}

  record(bucket: SloBucket, ms: number): void {
    if (!(bucket in this.rings) || !Number.isFinite(ms) || ms < 0) return void (this.violations += 1);
    this.rings[bucket][this.cursors[bucket]] = ms;
    this.cursors[bucket] = (this.cursors[bucket] + 1) % CAPACITY;
    if (this.counts[bucket] < CAPACITY) this.counts[bucket] += 1;
  }

  recordZeroToleranceViolation(): void {
    this.violations += 1;
  }

  snapshot(): SloSnapshot {
    const result = {} as SloSnapshot;
    for (const bucket of BUCKETS) {
      const n = this.counts[bucket];
      const ring = this.rings[bucket];
      let max = 0;
      for (let i = 0; i < n; i += 1) {
        this.scratch[i] = ring[i]!;
        if (ring[i]! > max) max = ring[i]!;
      }
      for (let i = 1; i < n; i += 1) {
        const value = this.scratch[i]!;
        let j = i - 1;
        while (j >= 0 && this.scratch[j]! > value) this.scratch[j + 1] = this.scratch[j--]!;
        this.scratch[j + 1] = value;
      }
      const p95 = n === 0 ? 0 : this.scratch[Math.ceil(n * 0.95) - 1]!;
      result[bucket] = { p95, max, count: n };
    }
    const ext = this.counters?.() ?? { sseClients: 0, sseEvictions: 0 };
    result.sseClients = ext.sseClients;
    result.sseEvictions = ext.sseEvictions;
    result.zeroToleranceViolations = this.violations;
    return result;
  }
}

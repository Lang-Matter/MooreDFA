/**
 * Monotonic request-ID guard used by async UI loaders (inspector tabs, tree refreshes).
 * Every `next()` supersedes prior requests; `invalidate()` cancels all in-flight requests
 * (e.g. on close, session switch, or tab change) so stale responses are ignored.
 */
export class RequestGuard {
  private current = 0;

  /** Starts a new request and returns its ID; all previously issued IDs become stale. */
  next(): number {
    this.current += 1;
    return this.current;
  }

  /** Marks every in-flight request as stale without starting a new one. */
  invalidate(): void {
    this.current += 1;
  }

  /** True only for the most recently issued request ID that has not been invalidated. */
  isCurrent(id: number): boolean {
    return id === this.current;
  }

  get value(): number {
    return this.current;
  }
}

/** Groups related guards so a single close/session switch can invalidate every loader at once. */
export class RequestGuardGroup<K extends string> {
  private readonly guards = new Map<K, RequestGuard>();

  constructor(keys: readonly K[]) {
    for (const key of keys) this.guards.set(key, new RequestGuard());
  }

  get(key: K): RequestGuard {
    let guard = this.guards.get(key);
    if (!guard) {
      guard = new RequestGuard();
      this.guards.set(key, guard);
    }
    return guard;
  }

  invalidateAll(): void {
    for (const guard of this.guards.values()) guard.invalidate();
  }
}

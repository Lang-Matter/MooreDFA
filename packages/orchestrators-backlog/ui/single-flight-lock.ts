/**
 * Single-flight lock: while an async action is running, repeated triggers (double clicks,
 * Enter key repeats) are dropped instead of queuing duplicate side effects.
 */
export type SingleFlightResult<T> = { ran: true; value: T } | { ran: false };

export interface SingleFlightLock {
  readonly inFlight: boolean;
  run<T>(fn: () => Promise<T>): Promise<SingleFlightResult<T>>;
}

export function createSingleFlightLock(onChange?: (inFlight: boolean) => void): SingleFlightLock {
  let inFlight = false;
  const setInFlight = (next: boolean): void => {
    if (inFlight === next) return;
    inFlight = next;
    onChange?.(next);
  };
  return {
    get inFlight(): boolean {
      return inFlight;
    },
    async run<T>(fn: () => Promise<T>): Promise<SingleFlightResult<T>> {
      if (inFlight) return { ran: false };
      setInFlight(true);
      try {
        const value = await fn();
        return { ran: true, value };
      } finally {
        setInFlight(false);
      }
    },
  };
}

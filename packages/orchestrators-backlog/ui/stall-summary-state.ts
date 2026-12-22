/**
 * Keeps the stall summary consistent with the session it was computed for, so badges and the
 * "Stalled N" section never show another session's (or a superseded refresh's) stalls.
 */
export interface StallSummaryReconcileInput<T> {
  readonly previousSessionId: string | null;
  readonly nextSessionId: string | null;
  readonly currentSummary: T | null;
  /** Summary carried by the incoming payload; `undefined` when the payload omitted it. */
  readonly incomingSummary: T | null | undefined;
  /** True when the incoming payload replaced the tree (a fresh tree without a summary is stale-safe only as null). */
  readonly treeReplaced: boolean;
}

export function reconcileStallSummary<T>(input: StallSummaryReconcileInput<T>): T | null {
  if (input.incomingSummary !== undefined) return input.incomingSummary;
  if (input.previousSessionId !== input.nextSessionId) return null;
  if (input.treeReplaced) return null;
  return input.currentSummary;
}

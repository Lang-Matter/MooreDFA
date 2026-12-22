/**
 * Pure focus-trap and focus-restore decisions for modal dialogs (Unified Inspector slide-over,
 * overflow menus). DOM wiring lives in main.ts; these helpers stay unit-testable without a DOM.
 */

export const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Decides where Tab / Shift+Tab should move focus inside a trap.
 * Returns the index to focus, or `null` when the browser default is already correct.
 * `activeIndex` is -1 when focus is outside the focusable list (e.g. on the dialog container).
 */
export function computeTrapFocusTarget(count: number, activeIndex: number, shiftKey: boolean): number | null {
  if (count <= 0) return null;
  if (activeIndex < 0 || activeIndex >= count) return shiftKey ? count - 1 : 0;
  if (shiftKey && activeIndex === 0) return count - 1;
  if (!shiftKey && activeIndex === count - 1) return 0;
  return null;
}

interface ConnectableTarget {
  readonly isConnected: boolean;
}

/**
 * Picks the element that should regain focus when a dialog closes: the saved opener when it is
 * still attached to the document, otherwise the first fallback lookup that resolves (re-rendered
 * row button, section heading, ...). Returns null when nothing suitable exists.
 */
export function resolveRestoreTarget<T extends ConnectableTarget>(
  saved: T | null | undefined,
  fallbacks: ReadonlyArray<() => T | null | undefined>,
): T | null {
  if (saved && saved.isConnected) return saved;
  for (const lookup of fallbacks) {
    const candidate = lookup();
    if (candidate && candidate.isConnected) return candidate;
  }
  return null;
}

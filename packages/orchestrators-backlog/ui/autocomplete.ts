export interface AutocompleteOption {
  readonly id: string;
  readonly insertLabel: string;
  readonly role: string;
  readonly typeName: string;
  readonly shortId: string;
  readonly omaStatus: string;
  readonly liveStatus: "running" | "idle" | "killed";
  readonly parentRole?: string;
  readonly isSpecial?: boolean;
  readonly description?: string;
}

export interface AutocompleteTrigger {
  readonly delimiter: "[" | "{";
  readonly closeChar: "]" | "}";
  readonly startIndex: number;
  readonly endIndex: number;
  readonly query: string;
}

const VALID_PREFIX_CHARS = /[\s/(,;:'"]/;
const NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"]);

/**
 * Detect whether the cursor sits inside an unclosed `[` or `{` recipient token.
 * Ignores closed `[foo] bar`, multiline breaks, mid-identifier brackets like `arr[0`,
 * and nested mismatched `[foo {` delimiters.
 */
export function detectAutocompleteTrigger(text: string, cursorPos: number): AutocompleteTrigger | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  let foundOpenIdx = -1;
  let foundOpenChar: "[" | "{" | null = null;

  for (let i = safeCursor - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === "]" || ch === "}") {
      return null;
    }
    if (ch === "[" || ch === "{") {
      if (i > 0 && !VALID_PREFIX_CHARS.test(text[i - 1]!)) {
        return null;
      }
      foundOpenIdx = i;
      foundOpenChar = ch;
      break;
    }
  }

  if (foundOpenIdx === -1 || !foundOpenChar) {
    return null;
  }

  // Reject nested mismatched triggers like `[foo {bar` on the same line
  const oppositeOpen = foundOpenChar === "[" ? "{" : "[";
  const oppositeClose = oppositeOpen === "[" ? "]" : "}";
  let oppositeBalance = 0;
  for (let j = foundOpenIdx - 1; j >= 0; j--) {
    const ch = text[j]!;
    if (ch === "\n" || ch === "\r") break;
    if (ch === oppositeClose) oppositeBalance++;
    else if (ch === oppositeOpen) {
      if (oppositeBalance === 0) {
        return null;
      }
      oppositeBalance--;
    }
  }

  const query = text.slice(foundOpenIdx + 1, safeCursor);
  return {
    delimiter: foundOpenChar,
    closeChar: foundOpenChar === "[" ? "]" : "}",
    startIndex: foundOpenIdx,
    endIndex: safeCursor,
    query,
  };
}

function statusOrder(status: "running" | "idle" | "killed"): number {
  if (status === "running") return 0;
  if (status === "idle") return 1;
  return 2;
}

/**
 * Filter and rank autocomplete candidates active-first (`running` > `idle` > `killed`).
 */
export function filterAutocompleteOptions(
  options: readonly AutocompleteOption[],
  query: string,
): AutocompleteOption[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter((opt) => {
        const hay = `${opt.role} ${opt.insertLabel} ${opt.typeName} ${opt.shortId} ${opt.id} ${opt.parentRole ?? ""} ${opt.description ?? ""}`.toLowerCase();
        return hay.includes(q);
      })
    : [...options];

  filtered.sort((a, b) => {
    const statusDiff = statusOrder(a.liveStatus) - statusOrder(b.liveStatus);
    if (statusDiff !== 0) return statusDiff;
    if (Boolean(a.isSpecial) !== Boolean(b.isSpecial)) {
      return a.isSpecial ? 1 : -1;
    }
    return a.role.localeCompare(b.role);
  });

  return filtered;
}

/**
 * Insert the matched bracket pair `[Label]` or `{Label}` and preserve surrounding text.
 */
export function applyAutocompleteSelection(
  text: string,
  trigger: AutocompleteTrigger,
  insertLabel: string,
  addTrailingSpace = true,
): { readonly nextText: string; readonly nextCursorPos: number } {
  const before = text.slice(0, trigger.startIndex);
  let after = text.slice(trigger.endIndex);
  if (after.startsWith(trigger.closeChar)) {
    after = after.slice(1);
  }
  const needsSpace = addTrailingSpace && (after.length === 0 || !/^\s/.test(after));
  const insertion = `${trigger.delimiter}${insertLabel}${trigger.closeChar}${needsSpace ? " " : ""}`;
  return {
    nextText: `${before}${insertion}${after}`,
    nextCursorPos: before.length + insertion.length,
  };
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | undefined>,
  children?: Array<Node | string | null | undefined>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === false) continue;
      if (val === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, val);
      }
    }
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

export interface AutocompleteControllerCallbacks {
  getOptions: () => readonly AutocompleteOption[];
  onSelect?: (option: AutocompleteOption, delimiter: "[" | "{") => void;
  onValueChange?: (value: string) => void;
}

let acInstanceCounter = 0;

export class AutocompleteController {
  private readonly input: HTMLInputElement | HTMLTextAreaElement;
  private readonly callbacks: AutocompleteControllerCallbacks;
  private readonly popup: HTMLDivElement;
  private readonly listboxId: string;
  private activeTrigger: AutocompleteTrigger | null = null;
  private lastQuery: string | null = null;
  private visibleOptions: AutocompleteOption[] = [];
  private activeIndex = 0;
  private isOpen = false;
  private blurTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly onInputBound: () => void;
  private readonly onKeyDownBound: (ev: Event) => void;
  private readonly onKeyUpBound: (ev: Event) => void;
  private readonly onBlurBound: () => void;
  private readonly onClickBound: () => void;
  private readonly onDocPointerDownBound: (ev: Event) => void;
  private readonly onRepositionBound: () => void;

  public constructor(
    input: HTMLInputElement | HTMLTextAreaElement,
    callbacks: AutocompleteControllerCallbacks,
  ) {
    this.input = input;
    this.callbacks = callbacks;
    this.listboxId = `gobp-ac-list-${++acInstanceCounter}`;

    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-autocomplete", "list");
    this.input.setAttribute("aria-expanded", "false");
    this.input.setAttribute("aria-controls", this.listboxId);

    this.popup = createEl("div", {
      id: this.listboxId,
      class: "gobp-ac-popup",
      role: "listbox",
      "aria-label": "Target orchestrator or subagent suggestions",
      hidden: true,
    });
    document.body.appendChild(this.popup);

    this.onInputBound = () => this.refresh();
    this.onClickBound = () => this.refresh();
    this.onKeyDownBound = (ev) => this.handleKeyDown(ev as KeyboardEvent);
    this.onKeyUpBound = (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.isComposing || ke.keyCode === 229) return;
      if (NAV_KEYS.has(ke.key)) return;
      this.refresh();
    };
    this.onBlurBound = () => {
      this.clearBlurTimer();
      this.blurTimer = setTimeout(() => {
        this.blurTimer = undefined;
        this.close();
      }, 120);
    };
    this.onDocPointerDownBound = (ev) => {
      const target = ev.target as Node | null;
      if (target && !this.popup.contains(target) && target !== this.input) {
        this.close();
      }
    };
    this.onRepositionBound = () => {
      if (!this.isOpen) return;
      const rect = this.input.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        this.close();
        return;
      }
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        this.close();
        return;
      }
      this.positionPopup();
    };

    this.input.addEventListener("input", this.onInputBound);
    this.input.addEventListener("click", this.onClickBound);
    this.input.addEventListener("keydown", this.onKeyDownBound);
    this.input.addEventListener("keyup", this.onKeyUpBound);
    this.input.addEventListener("blur", this.onBlurBound);
    document.addEventListener("pointerdown", this.onDocPointerDownBound);
    window.addEventListener("resize", this.onRepositionBound);
    window.addEventListener("scroll", this.onRepositionBound, true);
  }

  private clearBlurTimer(): void {
    if (this.blurTimer !== undefined) {
      clearTimeout(this.blurTimer);
      this.blurTimer = undefined;
    }
  }

  public refresh(): void {
    const start = this.input.selectionStart ?? this.input.value.length;
    const end = this.input.selectionEnd ?? start;
    // Close cleanly when the user has a non-empty text selection
    if (start !== end) {
      this.close();
      return;
    }

    const trigger = detectAutocompleteTrigger(this.input.value, start);
    if (!trigger) {
      this.close();
      return;
    }

    // Reset selection highlight whenever query text changes
    if (this.lastQuery !== trigger.query) {
      this.activeIndex = 0;
      this.lastQuery = trigger.query;
    }

    const filtered = filterAutocompleteOptions(this.callbacks.getOptions(), trigger.query);
    if (filtered.length === 0) {
      this.activeTrigger = trigger;
      this.visibleOptions = [];
      this.renderEmpty(trigger);
      this.open();
      return;
    }

    this.activeTrigger = trigger;
    this.visibleOptions = filtered;
    if (this.activeIndex >= filtered.length) {
      this.activeIndex = 0;
    }
    this.renderOptions(trigger);
    this.open();
  }

  private open(): void {
    this.clearBlurTimer();
    this.isOpen = true;
    this.popup.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.positionPopup();
  }

  public close(): void {
    this.clearBlurTimer();
    if (!this.isOpen) return;
    this.isOpen = false;
    this.popup.hidden = true;
    this.activeTrigger = null;
    this.lastQuery = null;
    this.visibleOptions = [];
    this.activeIndex = 0;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }

  public destroy(): void {
    this.clearBlurTimer();
    this.input.removeEventListener("input", this.onInputBound);
    this.input.removeEventListener("click", this.onClickBound);
    this.input.removeEventListener("keydown", this.onKeyDownBound);
    this.input.removeEventListener("keyup", this.onKeyUpBound);
    this.input.removeEventListener("blur", this.onBlurBound);
    document.removeEventListener("pointerdown", this.onDocPointerDownBound);
    window.removeEventListener("resize", this.onRepositionBound);
    window.removeEventListener("scroll", this.onRepositionBound, true);
    this.popup.remove();
  }

  private positionPopup(): void {
    const rect = this.input.getBoundingClientRect();
    const popupWidth = Math.max(240, Math.min(420, rect.width, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - popupWidth - 8));
    this.popup.style.width = `${popupWidth}px`;
    this.popup.style.left = `${left}px`;

    const spaceAbove = rect.top - 10;
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const desiredHeight = Math.min(230, Math.max(80, this.popup.scrollHeight || 180));

    if (spaceBelow < desiredHeight && spaceAbove >= Math.min(120, desiredHeight)) {
      this.popup.style.top = "auto";
      this.popup.style.bottom = `${Math.max(8, window.innerHeight - rect.top + 4)}px`;
      this.popup.style.maxHeight = `${Math.max(96, Math.min(230, spaceAbove))}px`;
    } else {
      this.popup.style.bottom = "auto";
      this.popup.style.top = `${Math.max(8, rect.bottom + 4)}px`;
      this.popup.style.maxHeight = `${Math.max(96, Math.min(230, spaceBelow))}px`;
    }
  }

  private renderEmpty(trigger: AutocompleteTrigger): void {
    this.popup.replaceChildren(
      createEl("div", { class: "gobp-ac-header" }, [
        `Target (${trigger.delimiter}…${trigger.closeChar}) · No matches`,
      ]),
      createEl("div", { class: "gobp-ac-empty" }, [
        `No agent matched "${trigger.query}". Press Escape to dismiss.`,
      ]),
    );
    this.input.removeAttribute("aria-activedescendant");
  }

  private renderOptions(trigger: AutocompleteTrigger): void {
    const nodes: Node[] = [
      createEl("div", { class: "gobp-ac-header" }, [
        `Insert ${trigger.delimiter}recipient${trigger.closeChar} · ${this.visibleOptions.length} available`,
      ]),
    ];

    this.visibleOptions.forEach((opt, idx) => {
      const optId = `${this.listboxId}-opt-${idx}`;
      const selected = idx === this.activeIndex;
      const optionEl = createEl(
        "div",
        {
          id: optId,
          class: "gobp-ac-option",
          role: "option",
          "aria-selected": selected ? "true" : "false",
        },
        [
          createEl("div", { class: "gobp-ac-option-top" }, [
            createEl("span", {
              class: `status-dot ${opt.liveStatus}`,
              "aria-label": opt.liveStatus,
              title: opt.liveStatus,
            }),
            createEl("span", { class: "gobp-ac-option-name" }, [opt.role]),
            createEl("span", { class: "gobp-ac-type", title: `OMA status: ${opt.omaStatus}` }, [opt.typeName]),
          ]),
          createEl("div", { class: "gobp-ac-option-sub" }, [
            createEl("span", { class: "gobp-mono gobp-ac-short-id" }, [opt.shortId]),
            opt.parentRole ? createEl("span", { class: "gobp-ac-parent" }, [`child of ${opt.parentRole}`]) : null,
            opt.isSpecial && opt.description ? createEl("span", { class: "gobp-ac-parent" }, [opt.description]) : null,
          ]),
        ],
      );

      optionEl.addEventListener("mouseenter", () => {
        this.activeIndex = idx;
        this.updateSelectionHighlight();
      });
      optionEl.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        this.commitOption(opt);
      });

      nodes.push(optionEl);
    });

    this.popup.replaceChildren(...nodes);
    this.updateSelectionHighlight();
  }

  private updateSelectionHighlight(): void {
    const optEls = this.popup.querySelectorAll(".gobp-ac-option");
    let activeId = "";
    optEls.forEach((node, idx) => {
      const isSelected = idx === this.activeIndex;
      node.setAttribute("aria-selected", isSelected ? "true" : "false");
      if (isSelected) {
        activeId = node.id;
        (node as HTMLElement).scrollIntoView({ block: "nearest" });
      }
    });
    if (activeId) {
      this.input.setAttribute("aria-activedescendant", activeId);
    } else {
      this.input.removeAttribute("aria-activedescendant");
    }
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    if (ev.isComposing || ev.keyCode === 229) {
      return;
    }
    if (!this.isOpen) {
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      this.close();
      return;
    }
    if (this.visibleOptions.length === 0) {
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      this.activeIndex = (this.activeIndex + 1) % this.visibleOptions.length;
      this.updateSelectionHighlight();
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      this.activeIndex = (this.activeIndex - 1 + this.visibleOptions.length) % this.visibleOptions.length;
      this.updateSelectionHighlight();
      return;
    }
    if (ev.key === "Enter" || ev.key === "Tab") {
      // Allow Ctrl+Enter (send) and Shift+Enter (newline) / modified Tab to pass through untouched
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) {
        return;
      }
      const chosen = this.visibleOptions[this.activeIndex];
      if (chosen) {
        ev.preventDefault();
        ev.stopPropagation();
        this.commitOption(chosen);
      }
    }
  }

  private commitOption(opt: AutocompleteOption): void {
    if (!this.activeTrigger) return;
    const trigger = this.activeTrigger;
    const { nextText, nextCursorPos } = applyAutocompleteSelection(
      this.input.value,
      trigger,
      opt.insertLabel,
      true,
    );
    this.input.value = nextText;
    this.input.focus();
    this.input.setSelectionRange(nextCursorPos, nextCursorPos);
    this.close();
    this.callbacks.onValueChange?.(nextText);
    this.callbacks.onSelect?.(opt, trigger.delimiter);
  }
}

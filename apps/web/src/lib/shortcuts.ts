import { useEffect, useRef } from "react";

/**
 * Keys: `mod+k` (mod = Ctrl or Cmd), `shift+/`, `?`, `escape`, or a two-key sequence `g b`.
 * Matching is by `event.key` (lower-cased); modifiers other than those listed must be absent.
 */
export type ShortcutOptions = {
  /** Shown in the shortcut help (T34). */
  description?: string;
  /** Fire while focus is in an input, textarea, select or contenteditable. Default false. */
  allowInInputs?: boolean;
  /** Fire while a modal dialog is open. Default false. */
  allowInDialogs?: boolean;
};

/** `run` may return `false` to leave the event unhandled, which keeps the browser default (arrow-key scrolling). */
export type Shortcut = ShortcutOptions & {
  keys: string;
  run: (e: KeyboardEvent) => void | boolean;
};

const SEQUENCE_MS = 1000;
const shortcuts = new Set<Shortcut>();
let pending: { key: string; at: number } | null = null;
let attached = false;

export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return (
    t.isContentEditable ||
    t.contentEditable === "true" ||
    /^(input|textarea|select)$/i.test(t.tagName)
  );
}

export function isDialogOpen(doc: Document = document): boolean {
  return doc.querySelector('[role="dialog"][aria-modal="true"], dialog[open]') !== null;
}

type Step = { key: string; mod: boolean; shift: boolean; alt: boolean };

function parse(keys: string): Step[] {
  return keys
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((step) => {
      const parts = step === "+" ? ["+"] : step.split("+");
      const key = parts[parts.length - 1]!;
      const mods = parts.slice(0, -1);
      return {
        key,
        mod: mods.includes("mod"),
        shift: mods.includes("shift"),
        alt: mods.includes("alt"),
      };
    });
}

function stepMatches(step: Step, e: KeyboardEvent): boolean {
  if (e.key.toLowerCase() !== step.key) return false;
  if ((e.ctrlKey || e.metaKey) !== step.mod) return false;
  if (e.altKey !== step.alt) return false;
  // Shift is implied by characters such as "?"; only enforce it for named shift combos.
  if (step.shift && !e.shiftKey) return false;
  return true;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat) return;
  if (["control", "meta", "shift", "alt"].includes(e.key.toLowerCase())) return;
  const editable = isEditableTarget(e.target);
  const dialog = isDialogOpen();
  const now = Date.now();
  const prev = pending && now - pending.at <= SEQUENCE_MS ? pending.key : null;
  pending = null;
  let startedSequence = false;
  for (const s of [...shortcuts]) {
    if (editable && !s.allowInInputs) continue;
    if (dialog && !s.allowInDialogs) continue;
    const steps = parse(s.keys);
    if (steps.length === 1) {
      if (stepMatches(steps[0]!, e)) {
        if (s.run(e) !== false) e.preventDefault();
        return;
      }
    } else if (steps.length === 2) {
      if (prev === steps[0]!.key && stepMatches(steps[1]!, e)) {
        if (s.run(e) !== false) e.preventDefault();
        return;
      }
      if (stepMatches(steps[0]!, e)) startedSequence = true;
    }
  }
  if (startedSequence) pending = { key: e.key.toLowerCase(), at: now };
}

function sync() {
  if (typeof document === "undefined") return;
  if (shortcuts.size > 0 && !attached) {
    document.addEventListener("keydown", onKeyDown);
    attached = true;
  } else if (shortcuts.size === 0 && attached) {
    document.removeEventListener("keydown", onKeyDown);
    attached = false;
    pending = null;
  }
}

/** Registers a global shortcut; returns the unregister function. */
export function registerShortcut(shortcut: Shortcut): () => void {
  shortcuts.add(shortcut);
  sync();
  return () => {
    shortcuts.delete(shortcut);
    sync();
  };
}

/** Registered shortcuts that have a description, for the help dialog. */
export const listShortcuts = (): { keys: string; description: string }[] =>
  [...shortcuts].flatMap((s) =>
    s.description ? [{ keys: s.keys, description: s.description }] : [],
  );

/** Registers `handler` for `keys` while mounted. The latest handler is always used. */
export function useShortcut(
  keys: string,
  handler: (e: KeyboardEvent) => void | boolean,
  options: ShortcutOptions = {},
): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  const { description, allowInInputs, allowInDialogs } = options;
  useEffect(
    () =>
      registerShortcut({
        keys,
        description,
        allowInInputs,
        allowInDialogs,
        run: (e) => ref.current(e),
      }),
    [keys, description, allowInInputs, allowInDialogs],
  );
}

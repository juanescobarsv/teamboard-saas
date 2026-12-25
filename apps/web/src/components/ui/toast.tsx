"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { IconButton } from "./button";
import { cn } from "./cn";
import { Icon } from "./icons";

export type ToastTone = "info" | "success" | "error";
export type ToastInput = { title: string; description?: string; tone?: ToastTone };
type ToastItem = ToastInput & { id: number };

const ToastContext = createContext<{ show: (t: ToastInput) => void } | null>(null);

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

const toneIcon = { info: "info", success: "check", error: "alert" } as const;
const toneText = { info: "text-accent", success: "text-good", error: "text-critical" } as const;

function Toast({
  item,
  onDismiss,
  durationMs,
}: {
  item: ToastItem;
  onDismiss: (id: number) => void;
  durationMs: number;
}) {
  const sticky = item.tone === "error";
  useEffect(() => {
    if (sticky) return; // errors persist until dismissed
    const t = setTimeout(() => onDismiss(item.id), durationMs);
    return () => clearTimeout(t);
  }, [item.id, onDismiss, durationMs, sticky]);
  const tone = item.tone ?? "info";
  return (
    <div className="pointer-events-auto flex items-start gap-2 rounded-panel border border-border-strong bg-raised p-2.5 pl-3">
      <Icon name={toneIcon[tone]} className={cn("mt-0.5 shrink-0", toneText[tone])} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-text">{item.title}</p>
        {item.description && <p className="text-[12px] text-text-2">{item.description}</p>}
      </div>
      <IconButton label="Dismiss" icon="close" onClick={() => onDismiss(item.id)} />
    </div>
  );
}

/** Two persistent live regions (polite for info and success, assertive for errors) so announcements are reliable. */
export function ToastProvider({
  children,
  durationMs = 5000,
}: {
  children: ReactNode;
  durationMs?: number;
}) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (t: ToastInput) => setItems((l) => [...l, { ...t, id: nextId.current++ }]),
    [],
  );
  const api = useMemo(() => ({ show }), [show]);
  const polite = items.filter((t) => t.tone !== "error");
  const assertive = items.filter((t) => t.tone === "error");
  const region = "pointer-events-none flex flex-col gap-2";
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[60] flex flex-col gap-2 md:inset-x-auto md:right-4 md:bottom-4 md:w-[360px]">
        <div
          data-testid="toast-region"
          role="status"
          aria-live="polite"
          aria-atomic="false"
          className={region}
        >
          {polite.map((t) => (
            <Toast key={t.id} item={t} onDismiss={dismiss} durationMs={durationMs} />
          ))}
        </div>
        <div
          data-testid="toast-region-assertive"
          role="alert"
          aria-live="assertive"
          aria-atomic="false"
          className={region}
        >
          {assertive.map((t) => (
            <Toast key={t.id} item={t} onDismiss={dismiss} durationMs={durationMs} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

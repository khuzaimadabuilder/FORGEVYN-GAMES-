"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, X } from "lucide-react";

type ConfirmOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
};

type ConfirmContextValue = {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
};

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

// Module-level bridge so plain event handlers can await a dialog without
// adding a hook to every component.
let showConfirm: ((options: ConfirmOptions) => Promise<boolean>) | null = null;

export function confirmDialog(
  options: ConfirmOptions | string,
): Promise<boolean> {
  const normalized: ConfirmOptions =
    typeof options === "string" ? { message: options } : options;
  return showConfirm ? showConfirm(normalized) : Promise.resolve(false);
}

export function useConfirm(): ConfirmContextValue["confirm"] {
  const context = useContext(ConfirmContext);
  return context?.confirm ?? (async () => false);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback((next: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolverRef.current?.(false);
      resolverRef.current = resolve;
      setOptions(next);
    });
  }, []);

  const close = useCallback((value: boolean) => {
    resolverRef.current?.(value);
    resolverRef.current = null;
    setOptions(null);
  }, []);

  useEffect(() => {
    showConfirm = confirm;
    return () => {
      showConfirm = null;
    };
  }, [confirm]);

  useEffect(() => {
    if (!options) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(false);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [options, close]);

  return (
    <ConfirmContext.Provider value={{ confirm }}>
      {children}

      {options && (
        <div
          className="animate-fade-in fixed inset-0 z-[250] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => close(false)}
          role="dialog"
          aria-modal="true"
          aria-label={options.title ?? "Confirm"}
        >
          <div
            className="animate-pop w-full max-w-sm rounded-2xl border border-white/10 bg-[#0b1220] p-5 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  options.tone === "danger"
                    ? "bg-rose-500/15 text-rose-300"
                    : "bg-accent/15 text-accent"
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </span>

              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold text-white">
                  {options.title ?? "Are you sure?"}
                </h2>
                <p className="mt-1 text-xs leading-5 text-slate-400">
                  {options.message}
                </p>
              </div>

              <button
                type="button"
                onClick={() => close(false)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => close(false)}
                className="h-10 rounded-xl border border-white/10 bg-white/5 px-4 text-xs font-medium text-slate-200 transition-colors hover:text-white"
              >
                {options.cancelLabel ?? "Cancel"}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => close(true)}
                className={`h-10 rounded-xl px-4 text-xs font-semibold transition active:scale-95 ${
                  options.tone === "danger"
                    ? "bg-rose-500 text-white hover:bg-rose-400"
                    : "bg-accent text-[#04120a] hover:brightness-110"
                }`}
              >
                {options.confirmLabel ?? "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

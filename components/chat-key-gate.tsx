"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { KeyRound, Loader, LockKeyhole } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { getChatKey, saveChatKey } from "@/lib/chat/client";
import {
  createIdentity,
  unlockIdentity,
  validatePassphrase,
  type StoredChatKey,
} from "@/lib/chat/crypto";

type GateState =
  | { kind: "loading" }
  | { kind: "setup" }
  | { kind: "unlock"; stored: StoredChatKey }
  | { kind: "ready"; privateKey: CryptoKey };

export function ChatKeyGate({ children }: { children: (key: CryptoKey) => ReactNode }) {
  const { user } = useAuth();
  const [state, setState] = useState<GateState>({ kind: "loading" });
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) {
      setState({ kind: "loading" });
      return;
    }

    const stored = await getChatKey(user.id);
    setState(stored ? { kind: "unlock", stored } : { kind: "setup" });
  }, [user]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!user || busy) return;

    const problem = validatePassphrase(passphrase);
    if (problem) {
      setError(problem);
      return;
    }

    if (state.kind === "setup" && passphrase !== confirm) {
      setError("The two passphrases don't match.");
      return;
    }

    setBusy(true);
    setError(null);

    try {
      if (state.kind === "setup") {
        const identity = await createIdentity(passphrase);
        const saveError = await saveChatKey(user.id, identity);
        if (saveError) throw new Error(saveError);
        const privateKey = await unlockIdentity(identity, passphrase);
        setState({ kind: "ready", privateKey });
      } else if (state.kind === "unlock") {
        const privateKey = await unlockIdentity(state.stored, passphrase);
        setState({ kind: "ready", privateKey });
      }
    } catch (unlockError) {
      setError(
        unlockError instanceof Error
          ? unlockError.message
          : "Could not unlock your chat key.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!user) return null;

  if (state.kind === "ready") return <>{children(state.privateKey)}</>;

  return (
    <div className="mx-auto w-full max-w-md px-4 py-12 sm:px-6">
      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-6">
        <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
          {state.kind === "setup" ? (
            <KeyRound className="h-6 w-6" />
          ) : (
            <LockKeyhole className="h-6 w-6" />
          )}
        </span>

        <h1 className="text-center text-xl font-semibold text-white">
          {state.kind === "setup" ? "Set up encrypted chat" : "Unlock your chat"}
        </h1>
        <p className="mt-2 text-center text-sm leading-6 text-slate-400">
          {state.kind === "setup"
            ? "Your messages are encrypted on this device. Choose a passphrase you can remember — ForgeVyn never stores it."
            : "Enter your chat passphrase to restore your encryption key on this browser."}
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label className="block">
            <span className="text-xs text-slate-400">Passphrase</span>
            <input
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              minLength={8}
              autoComplete="off"
              className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>

          {state.kind === "setup" && (
            <>
              <label className="block">
                <span className="text-xs text-slate-400">Confirm passphrase</span>
                <input
                  type="password"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  minLength={8}
                  autoComplete="off"
                  className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  const generated = crypto.randomUUID().replace(/-/g, "").slice(0, 18);
                  setPassphrase(generated);
                  setConfirm(generated);
                }}
                className="text-xs font-medium text-accent hover:underline"
              >
                Generate a strong passphrase
              </button>
            </>
          )}

          {error && (
            <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || state.kind === "loading"}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <Loader className="h-4 w-4 animate-spin" />
            ) : state.kind === "setup" ? (
              <KeyRound className="h-4 w-4" />
            ) : (
              <LockKeyhole className="h-4 w-4" />
            )}
            {state.kind === "setup" ? "Create key" : "Unlock chat"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs leading-5 text-slate-500">
          Keep this passphrase safe. Without it, encrypted messages cannot be
          recovered on a new browser session.
        </p>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { MessageSquare, Loader, X, Send } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";

type CommentRow = {
  id: string;
  body: string;
  created_at: string;
  user_id: string;
  profiles: { username: string } | { username: string }[] | null;
};

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Recently";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function GameComments({
  gameId,
  onClose,
  onCommented,
}: {
  gameId: string;
  onClose: () => void;
  onCommented?: () => void;
}) {
  const { user, openAuthModal } = useAuth();

  const [comments, setComments] = useState<CommentRow[]>([]);
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { data, error: fetchError } = await supabase
      .from("game_comments")
      .select(
        "id, body, created_at, user_id, profiles!game_comments_user_id_fkey(username)",
      )
      .eq("game_id", gameId)
      .order("created_at", { ascending: false })
      .limit(100);

    if (fetchError) {
      setError(fetchError.message);
    } else {
      setComments((data ?? []) as CommentRow[]);
    }

    setLoading(false);
  }, [gameId]);

  useEffect(() => {
    async function refreshComments() {
      await load();
    }

    void refreshComments();
  }, [load]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!user || busy) return;

    const message = body.trim();
    if (!message) return;
    if (message.length > 500) {
      setError("Comments must be 500 characters or fewer.");
      return;
    }

    setBusy(true);
    setError(null);

    const { error: insertError } = await supabase.from("game_comments").insert({
      game_id: gameId,
      user_id: user.id,
      body: message,
    });

    setBusy(false);

    if (insertError) {
      setError(insertError.message);
      return;
    }

    setBody("");
    onCommented?.();
    void load();
  }

  return (
    <div className="flex h-full w-full flex-col border-l border-white/10 bg-[#0b1220]">
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-medium text-white">
          <MessageSquare className="h-4 w-4 text-accent" />
          Comments
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close comments"
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader className="h-5 w-5 animate-spin text-accent" />
          </div>
        ) : comments.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500">
            No comments yet. Be the first to say something.
          </p>
        ) : (
          <ul className="space-y-3">
            {comments.map((comment) => {
              const embed = comment.profiles;
              const username = Array.isArray(embed)
                ? embed[0]?.username
                : embed?.username;

              return (
                <li
                  key={comment.id}
                  className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-white">
                      @{username ?? "player"}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {formatDate(comment.created_at)}
                    </span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-xs text-slate-300">
                    {comment.body}
                  </p>
                </li>
              );
            })}
          </ul>
        )}

        {error && <p className="mt-3 text-xs text-rose-300">{error}</p>}
      </div>

      <form onSubmit={submit} className="border-t border-white/[0.06] p-3">
        {user ? (
          <>
            <textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Add a comment…"
              className="w-full resize-none rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-500">{body.length}/500</span>
              <button
                type="submit"
                disabled={busy || !body.trim()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <Loader className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Post
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={() =>
              openAuthModal("Sign in to comment on games and get notifications.")
            }
            className="flex h-10 w-full items-center justify-center rounded-xl bg-accent text-xs font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in to comment
          </button>
        )}
      </form>
    </div>
  );
}

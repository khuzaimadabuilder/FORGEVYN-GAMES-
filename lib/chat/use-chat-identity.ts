"use client";

import { useEffect, useState } from "react";
import { getChatKey, saveChatKey } from "./client";
import { createIdentity, importPrivateKey } from "./crypto";

// Shared across mounts/tabs so two threads can't create competing identities.
const identityCache = new Map<string, CryptoKey>();
const inflight = new Map<string, Promise<CryptoKey>>();

export async function ensureChatIdentity(userId: string): Promise<CryptoKey> {
  const cached = identityCache.get(userId);
  if (cached) return cached;

  let request = inflight.get(userId);
  if (!request) {
    request = (async () => {
      let stored = await getChatKey(userId);

      if (!stored) {
        const identity = await createIdentity();
        const saveError = await saveChatKey(userId, identity);
        if (saveError) throw new Error(saveError);
        stored = { user_id: userId, ...identity };
      }

      const key = await importPrivateKey(stored.private_key_raw);
      identityCache.set(userId, key);
      return key;
    })().finally(() => {
      inflight.delete(userId);
    });

    inflight.set(userId, request);
  }

  return request;
}

/**
 * Loads or silently creates the user's ECDH identity. No passphrase, no setup
 * screen: the private key is stored owner-only in Supabase and imported on
 * every browser session, so messages stay readable.
 */
export function useChatIdentity(userId: string | null): {
  privateKey: CryptoKey | null;
  loading: boolean;
  error: string | null;
} {
  const [privateKey, setPrivateKey] = useState<CryptoKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) {
      queueMicrotask(() => {
        setPrivateKey(null);
        setLoading(false);
      });
      return;
    }

    let cancelled = false;

    queueMicrotask(async () => {
      setLoading(true);
      setError(null);

      try {
        const key = await ensureChatIdentity(userId);
        if (!cancelled) setPrivateKey(key);
      } catch (identityError) {
        if (!cancelled) {
          setError(
            identityError instanceof Error
              ? identityError.message
              : "Could not prepare encrypted chat.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  return { privateKey, loading, error };
}

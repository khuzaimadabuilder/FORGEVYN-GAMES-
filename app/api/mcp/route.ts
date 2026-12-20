import { getAdminSupabase } from "@/lib/supabase/admin";
import { publicSupabase } from "@/lib/supabase/public";
import { getTemplatePayload } from "@/lib/mcp/starter-templates";
import { buildSpec } from "@/lib/mcp/spec-server";
import { inferTemplateSlug, isStarterTemplateId } from "@/lib/feed/template";
import {
  GAME_CATEGORIES,
  normalizeGameCategory,
} from "@/lib/games/categories";
import {
  FORGEVYN_BUCKET,
  FORGEVYN_RATIO,
  FORGEVYN_WORKFLOW,
  MCP_TOOLS,
} from "@/lib/mcp/spec";

/**
 * ForgeVyn remote MCP endpoint (stateless JSON-RPC 2.0 over HTTP).
 *
 * External AI clients authenticate with Authorization: Bearer <mcp_token>.
 * The raw token is hashed in-process and resolved by public.mcp_authenticate.
 * Game code is only ever treated as text — it is never executed on the server.
 */

type JsonRpcId = string | number | null;

type RpcRequest = {
  jsonrpc?: unknown;
  id?: JsonRpcId;
  method?: unknown;
  params?: unknown;
};

type McpAuth = {
  userId: string;
  developerName: string;
  teamName: string;
  storageUsedBytes: number;
  storageLimitBytes: number;
  remainingBytes: number;
  scope?: string;
};

type ToolArgs = Record<string, unknown>;

type PendingRow = {
  code?: string | null;
  title?: string | null;
  description?: string | null;
  hashtags?: string[] | null;
  template_slug?: string | null;
  version?: number | null;
  updated_at?: string | null;
};

function isMissingPendingTable(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;

  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    /game_pending_updates/i.test(error.message ?? "")
  );
}

function firstPending(value: unknown): PendingRow | null {
  if (Array.isArray(value)) {
    return (value[0] as PendingRow | undefined) ?? null;
  }

  return value && typeof value === "object" ? (value as PendingRow) : null;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
};

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ??
  "https://forgevyn.com";

const MCP_RESOURCE = `${SITE_URL}/api/mcp`;

const RESOURCE_METADATA = `${SITE_URL}/.well-known/oauth-protected-resource`;

class ToolError extends Error {
  constructor(
    message: string,
    readonly code: number = -32602,
  ) {
    super(message);
  }
}

function jsonRpcResult(id: JsonRpcId, result: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result }),
    {
      status,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    },
  );
}

function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  status = 200,
  data?: unknown,
  withAuthChallenge = false,
): Response {
  const error: Record<string, unknown> = { code, message };
  if (data !== undefined) error.data = data;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...CORS_HEADERS,
  };

  if (withAuthChallenge) {
    headers["WWW-Authenticate"] =
      `Bearer realm="ForgeVyn MCP", ` +
      `resource="${MCP_RESOURCE}", ` +
      `resource_metadata="${RESOURCE_METADATA}"`;
  }

  return new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error }), {
    status,
    headers,
  });
}

function unauthorized(id: JsonRpcId, message: string): Response {
  return jsonRpcError(id, -32001, message, 401, undefined, true);
}

function hasScope(auth: McpAuth, scope: string): boolean {
  // Personal dashboard tokens have no scope list and retain full access.
  if (!auth.scope) return true;
  return auth.scope
    .split(/\s+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(scope);
}

function toolResult(payload: unknown) {
  const text = JSON.stringify(payload, null, 2);

  // MCP requires structuredContent to be a JSON object. Some tools (list_games)
  // return arrays, so wrap those instead of sending an invalid schema that
  // strict clients like ChatGPT reject as an UNKNOWN error.
  const structuredContent =
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload)
      ? payload
      : { result: payload };

  return {
    content: [{ type: "text" as const, text }],
    structuredContent,
  };
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function num(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value ?? fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readString(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

/** Static checks only. The bundle is never evaluated or executed here. */
function validateBundle(rawCode: unknown): string {
  if (typeof rawCode !== "string" || !rawCode.trim()) {
    throw new ToolError("code must be a non-empty HTML string.");
  }

  const code = rawCode.trim();

  if (!/<!doctype\s+html|<html[\s>]/i.test(code)) {
    throw new ToolError("code must be a complete HTML document.");
  }

  if (!/<\/html>\s*$/i.test(code)) {
    throw new ToolError("code must end with </html>.");
  }

  if (!/name\s*=\s*["']viewport["'][^>]*width=device-width/i.test(code)) {
    throw new ToolError(
      'code must include a viewport meta tag with width=device-width.',
    );
  }

  if (/\b16\s*(?::|\/)\s*9\b/.test(code)) {
    throw new ToolError("ForgeVyn games are strictly 9:16 — remove 16:9 markup.");
  }

  const verticalMarker =
    /\b9\s*(?::|\/)\s*16\b/.test(code) ||
    /aspect-ratio\s*:\s*9\s*\/\s*16/i.test(code);

  if (!verticalMarker) {
    throw new ToolError(
      "code must declare a 9:16 container (aspect-ratio: 9 / 16 or data-forgevyn-ratio=\"9:16\").",
    );
  }

  if (/<\s*(?:iframe|frame|object|embed)\b/i.test(code)) {
    throw new ToolError(
      "nested frames and embedded objects are not allowed inside ForgeVyn games.",
    );
  }

  if (/\b(?:src|href)\s*=\s*["']https?:\/\//i.test(code)) {
    throw new ToolError(
      "game bundles must be self-contained — remove external script/style/image URLs.",
    );
  }

  const bytes = new TextEncoder().encode(code).byteLength;

  if (bytes > 25 * 1024 * 1024) {
    throw new ToolError("a single game bundle must be 25 MB or smaller.");
  }

  return code;
}

function validateMetadata(args: ToolArgs, requireTitle: boolean) {
  const title = readString(args, "title")?.trim();
  const description = readString(args, "description")?.trim();

  if (requireTitle && (!title || title.length > 120)) {
    throw new ToolError("title must be 1-120 characters.");
  }

  if (title !== undefined && (title.length < 1 || title.length > 120)) {
    throw new ToolError("title must be 1-120 characters.");
  }

  if (description !== undefined && description.length > 1000) {
    throw new ToolError("description must be 1000 characters or fewer.");
  }

  return { title, description };
}

function readTemplate(args: ToolArgs, code: string): string | null {
  const raw = args.template;
  if (isStarterTemplateId(raw)) return raw;
  return inferTemplateSlug(code);
}

function readHashtags(args: ToolArgs): string[] | undefined {
  const raw = args.hashtags;
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new ToolError("hashtags must be an array of strings.");
  }

  const cleaned = raw.map((item) =>
    typeof item === "string"
      ? item.trim().replace(/^#/, "").toLowerCase()
      : "",
  );

  if (cleaned.some((tag) => !/^[a-z0-9_]{1,24}$/.test(tag))) {
    throw new ToolError(
      "Each hashtag must be 1-24 letters, numbers or underscores.",
    );
  }

  const unique = [...new Set(cleaned)];
  if (unique.length > 10) {
    throw new ToolError("Use at most 10 hashtags.");
  }

  return unique;
}

/**
 * Category: undefined = not provided, null = explicitly cleared, string = set.
 */
function readCategory(args: ToolArgs): string | null | undefined {
  if (args.category === undefined) return undefined;

  if (args.category === null || args.category === "") return null;

  const category = normalizeGameCategory(args.category);
  if (!category) {
    throw new ToolError(
      `category must be one of: ${GAME_CATEGORIES.join(", ")}.`,
    );
  }

  return category;
}

function readThumbnail(args: ToolArgs): string | null {
  const raw = args.thumbnail;
  if (raw === undefined) return null;

  if (typeof raw !== "string") {
    throw new ToolError("thumbnail must be SVG markup.");
  }

  const svg = raw.trim();

  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) {
    throw new ToolError("thumbnail must be a complete <svg>...</svg> document.");
  }

  const bytes = new TextEncoder().encode(svg).byteLength;
  if (bytes > 51200) {
    throw new ToolError("thumbnail SVG must be 50 KB or smaller.");
  }

  if (
    /<script[\s>]/i.test(svg) ||
    /<foreignObject[\s>]/i.test(svg) ||
    /<iframe[\s>]/i.test(svg) ||
    /\son[a-z]+\s*=/i.test(svg) ||
    /javascript:/i.test(svg) ||
    /(?:href|src)\s*=\s*["']\s*(?:https?:)?\/\//i.test(svg)
  ) {
    throw new ToolError(
      "thumbnail SVG cannot contain scripts, event handlers, external URLs or embedded HTML.",
    );
  }

  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

async function loadQuota(userId: string) {
  const admin = getAdminSupabase();

  const { data, error } = await admin
    .from("developer_profiles")
    .select("storage_used_bytes, storage_limit_bytes")
    .eq("id", userId)
    .maybeSingle();

  if (error || !data) {
    throw new ToolError("Could not load your developer storage quota.", -32003);
  }

  const used = num(data.storage_used_bytes);
  const limit = num(data.storage_limit_bytes);

  return { used, limit, remaining: Math.max(limit - used, 0) };
}

function feedUrl(origin: string, gameId: string): string {
  const base = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") || origin;
  return `${base}/?game=${encodeURIComponent(gameId)}`;
}

async function handleListGames(auth: McpAuth): Promise<unknown> {
  // Resolve by the authenticated user id (not the raw token), so personal
  // tokens and OAuth tokens both work.
  const admin = getAdminSupabase();
  const base = "id, title, status, version, storage_bytes, updated_at";

  let rows: Array<Record<string, unknown>> = [];
  let error: { code?: string; message?: string } | null = null;

  const withPending = await admin
    .from("games")
    .select(`${base}, game_pending_updates(version, updated_at)`)
    .eq("creator_id", auth.userId)
    .order("updated_at", { ascending: false });

  if (withPending.error && isMissingPendingTable(withPending.error)) {
    // The pending-updates migration has not been applied yet.
    const plain = await admin
      .from("games")
      .select(base)
      .eq("creator_id", auth.userId)
      .order("updated_at", { ascending: false });

    rows = (plain.data ?? []) as Array<Record<string, unknown>>;
    error = plain.error;
  } else {
    rows = (withPending.data ?? []) as Array<Record<string, unknown>>;
    error = withPending.error;
  }

  if (error) {
    throw new ToolError("Could not list your games.", -32003);
  }

  return rows.map((row) => {
    const pending = firstPending(row.game_pending_updates);
    const pendingVersion = pending
      ? Number(pending.version ?? 0) || null
      : null;

    return {
      id: row.id,
      title: row.title,
      status: row.status,
      version: num(row.version, 1),
      storageBytes: num(row.storage_bytes),
      updatedAt: row.updated_at,
      hasPendingUpdate: Boolean(pending),
      pendingVersion,
    };
  });
}

async function handleGetGame(auth: McpAuth, args: ToolArgs): Promise<unknown> {
  const admin = getAdminSupabase();
  const gameId = readString(args, "gameId")?.trim();

  if (!gameId) {
    throw new ToolError("gameId is required.");
  }

  const { data, error } = await admin
    .from("games")
    .select(
      "id, title, description, status, version, hashtags, category, template_slug, game_code, source_code, updated_at",
    )
    .eq("id", gameId)
    .eq("creator_id", auth.userId)
    .maybeSingle();

  if (error || !data) {
    throw new ToolError("Game not found for this developer.", -32004);
  }

  const storedCode = typeof data.game_code === "string" ? data.game_code : "";
  const sourceUrl = /^https?:\/\//i.test(storedCode.trim())
    ? storedCode.trim()
    : null;
  // URL-hosted games keep a readable HTML snapshot in source_code so MCP
  // clients can upgrade them without fetching the URL server-side.
  const sourceSnapshot =
    typeof data.source_code === "string" && data.source_code.trim()
      ? data.source_code
      : null;

  const { data: pendingData } = await admin
    .from("game_pending_updates")
    .select("code, title, description, hashtags, template_slug, version, updated_at")
    .eq("game_id", gameId)
    .maybeSingle();

  const pending = (pendingData ?? null) as PendingRow | null;

  return {
    id: data.id,
    title: data.title,
    description: data.description,
    status: data.status,
    version: num(data.version, 1),
    hashtags: Array.isArray(data.hashtags) ? data.hashtags : [],
    category: typeof data.category === "string" ? data.category : null,
    template: data.template_slug ?? null,
    updatedAt: data.updated_at,
    sourceUrl,
    codeResolved: Boolean(sourceUrl && sourceSnapshot),
    code: sourceUrl ? (sourceSnapshot ?? storedCode) : storedCode,
    hasPendingUpdate: Boolean(pending),
    pendingVersion: pending ? Number(pending.version ?? 0) || null : null,
    pendingCode: pending?.code ?? null,
    pending: pending
      ? {
          code: pending.code ?? "",
          title: pending.title ?? null,
          description: pending.description ?? null,
          hashtags: Array.isArray(pending.hashtags) ? pending.hashtags : [],
          template: pending.template_slug ?? null,
          version: num(pending.version, num(data.version, 1) + 1),
          updatedAt: pending.updated_at ?? null,
        }
      : null,
  };
}

async function handleDeploy(
  auth: McpAuth,
  args: ToolArgs,
  origin: string,
): Promise<unknown> {
  const admin = getAdminSupabase();
  const { title, description } = validateMetadata(args, true);
  const code = validateBundle(args.code);
  const thumbnail = readThumbnail(args);

  const newBytes =
    new TextEncoder().encode(code).byteLength +
    (thumbnail ? new TextEncoder().encode(thumbnail).byteLength : 0);
  const quota = await loadQuota(auth.userId);

  if (quota.used + newBytes > quota.limit) {
    throw new ToolError(
      `Storage limit exceeded. ${quota.remaining} bytes remaining of ${quota.limit}.`,
      -32004,
    );
  }

  const gameId = crypto.randomUUID();
  const bundlePath = `${auth.userId}/${gameId}/index.html`;

  const { error: uploadError } = await admin.storage
    .from(FORGEVYN_BUCKET)
    .upload(bundlePath, code, {
      contentType: "text/html; charset=utf-8",
      upsert: false,
    });

  if (uploadError) {
    throw new ToolError(`Could not store the game bundle: ${uploadError.message}`, -32003);
  }

  const { error: insertError } = await admin.from("games").insert({
    id: gameId,
    creator_id: auth.userId,
    title: title as string,
    description: description ?? "",
    game_code: code,
    bundle_path: bundlePath,
    aspect_ratio: FORGEVYN_RATIO,
    hashtags: readHashtags(args) ?? [],
    category: readCategory(args) ?? null,
    template_slug: readTemplate(args, code),
    thumbnail_url: thumbnail,
    status: "draft",
    is_published: false,
    version: 1,
  });

  if (insertError) {
    await admin.storage.from(FORGEVYN_BUCKET).remove([bundlePath]);
    throw new ToolError(`Could not publish the game: ${insertError.message}`, -32003);
  }

  const after = await loadQuota(auth.userId);

  return {
    gameId,
    feedUrl: feedUrl(origin, gameId),
    remainingBytes: after.remaining,
    version: 1,
    bundlePath,
  };
}

async function handleUpdate(
  auth: McpAuth,
  args: ToolArgs,
  origin: string,
): Promise<unknown> {
  const admin = getAdminSupabase();
  const gameId = readString(args, "gameId")?.trim();

  if (!gameId) {
    throw new ToolError("gameId is required.");
  }

  const { data: game, error: gameError } = await admin
    .from("games")
    .select(
      "id, creator_id, title, description, game_code, version, status, template_slug",
    )
    .eq("id", gameId)
    .eq("creator_id", auth.userId)
    .maybeSingle();

  if (gameError || !game) {
    throw new ToolError("Game not found for this developer.", -32004);
  }

  if (game.status === "banned") {
    throw new ToolError("This game is banned and cannot be updated.", -32004);
  }

  const { title, description } = validateMetadata(args, false);
  const rawCode = args.code;

  const code = rawCode === undefined ? undefined : validateBundle(rawCode);
  const thumbnail = readThumbnail(args);
  const hashtags = readHashtags(args);
  const category = readCategory(args);
  const template = isStarterTemplateId(args.template) ? args.template : undefined;

  const writesPending =
    code !== undefined ||
    title !== undefined ||
    description !== undefined ||
    hashtags !== undefined ||
    template !== undefined;

  if (!writesPending && !thumbnail && category === undefined) {
    throw new ToolError(
      "Nothing to update. Pass code, title, description, hashtags, category, template or thumbnail.",
    );
  }

  let existing: PendingRow | null = null;

  if (writesPending) {
    const { data: pendingData, error: pendingReadError } = await admin
      .from("game_pending_updates")
      .select("code, title, description, hashtags, template_slug, version")
      .eq("game_id", gameId)
      .maybeSingle();

    if (pendingReadError && isMissingPendingTable(pendingReadError)) {
      throw new ToolError(
        "Pending updates aren't set up yet. Run supabase/pending-updates.sql in the Supabase SQL editor.",
        -32003,
      );
    }

    if (pendingReadError) {
      throw new ToolError("Could not load the pending update.", -32003);
    }

    existing = (pendingData ?? null) as PendingRow | null;
  }

  let pendingVersion: number | null = existing
    ? num(existing.version, num(game.version, 1) + 1)
    : null;
  let remainingBytes: number | null = null;

  if (writesPending) {
    const nextCode = code ?? existing?.code ?? String(game.game_code ?? "");
    const nextTitle = title ?? existing?.title ?? null;
    const nextDescription = description ?? existing?.description ?? null;
    const nextHashtags = hashtags ?? existing?.hashtags ?? null;
    const nextTemplate =
      template ??
      (code !== undefined
        ? inferTemplateSlug(code)
        : (existing?.template_slug ?? null));
    const nextVersion = existing
      ? num(existing.version, num(game.version, 1) + 1)
      : num(game.version, 1) + 1;

    const previousPendingBytes = existing?.code
      ? new TextEncoder().encode(existing.code).byteLength
      : 0;
    const nextPendingBytes = new TextEncoder().encode(nextCode).byteLength;
    const pendingDelta = nextPendingBytes - previousPendingBytes;

    const quota = await loadQuota(auth.userId);

    if (quota.used + pendingDelta > quota.limit) {
      throw new ToolError(
        `Storage limit exceeded. ${quota.remaining} bytes remaining of ${quota.limit}.`,
        -32004,
      );
    }

    remainingBytes = Math.max(quota.limit - (quota.used + pendingDelta), 0);

    // The bundle stays out of Storage until the developer publishes the
    // pending update from Studio.
    const { error: pendingError } = await admin
      .from("game_pending_updates")
      .upsert(
        {
          game_id: gameId,
          code: nextCode,
          title: nextTitle,
          description: nextDescription,
          hashtags: nextHashtags,
          template_slug: nextTemplate,
          version: nextVersion,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "game_id" },
      );

    if (pendingError) {
      throw new ToolError(
        `Could not save the pending update: ${pendingError.message}`,
        -32003,
      );
    }

    pendingVersion = nextVersion;
  }

  // Thumbnails and categories are live metadata, not part of the pending
  // code update, so they apply immediately.
  const liveUpdate: Record<string, unknown> = {};
  if (thumbnail) liveUpdate.thumbnail_url = thumbnail;
  if (category !== undefined) liveUpdate.category = category;

  if (Object.keys(liveUpdate).length > 0) {
    const { error: metadataError } = await admin
      .from("games")
      .update(liveUpdate)
      .eq("id", gameId)
      .eq("creator_id", auth.userId);

    if (metadataError) {
      throw new ToolError(
        `Could not save the game metadata: ${metadataError.message}`,
        -32003,
      );
    }
  }

  if (remainingBytes === null) {
    remainingBytes = (await loadQuota(auth.userId)).remaining;
  }

  return {
    gameId,
    feedUrl: feedUrl(origin, gameId),
    remainingBytes,
    pending: writesPending,
    pendingVersion,
    version: num(game.version, 1),
  };
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match?.[1]) {
    return unauthorized(
      null,
      "Missing Authorization: Bearer <mcp_token_or_oauth_token> header.",
    );
  }

  let payload: RpcRequest;

  try {
    payload = (await request.json()) as RpcRequest;
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON body.");
  }

  const id = payload?.id ?? null;

  if (payload?.jsonrpc !== "2.0" || typeof payload?.method !== "string") {
    return jsonRpcError(id, -32600, "Invalid JSON-RPC 2.0 request.");
  }

  // JSON-RPC notifications have no id and must not receive a response.
  if (id === undefined && payload.method.startsWith("notifications/")) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }

  try {
    const tokenHash = await sha256Hex(match[1].trim());

    // Personal dashboard tokens work for Cursor, Claude, OpenCode and agents.
    // OAuth access tokens work for Gemini / Connected Apps.
    const [personal, oauth] = await Promise.all([
      publicSupabase.rpc("mcp_authenticate", { p_token_hash: tokenHash }),
      publicSupabase.rpc("mcp_oauth_authenticate", {
        p_token_hash: tokenHash,
        p_resource: MCP_RESOURCE,
      }),
    ]);

    const candidate =
      !oauth.error && oauth.data && typeof oauth.data === "object"
        ? oauth.data
        : !personal.error && personal.data && typeof personal.data === "object"
          ? personal.data
          : null;

    if (!candidate) {
      return unauthorized(id, "Invalid, expired or revoked MCP token.");
    }

    const auth = candidate as McpAuth;

    if (!auth.userId) {
      return unauthorized(id, "Invalid MCP token.");
    }

    const params =
      payload.params && typeof payload.params === "object"
        ? (payload.params as ToolArgs)
        : {};

    if (payload.method === "initialize") {
      return jsonRpcResult(id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        instructions:
          "Call get_forgevyn_spec first and follow every rule. " +
          FORGEVYN_WORKFLOW.join(" "),
        serverInfo: { name: "forgevyn-remote-mcp", version: "1.0.0" },
      });
    }

    if (payload.method === "ping") {
      return jsonRpcResult(id, {});
    }

    if (payload.method === "tools/list") {
      return jsonRpcResult(id, { tools: MCP_TOOLS });
    }

    if (payload.method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as ToolArgs)
          : {};
      const origin = new URL(request.url).origin;

      try {
        if (name === "list_games") {
          if (!hasScope(auth, "mcp.read")) {
            throw new ToolError("Token does not include the mcp.read scope.", -32003);
          }

          return jsonRpcResult(
            id,
            toolResult(await handleListGames(auth)),
          );
        }

        if (name === "get_forgevyn_spec") {
          if (!hasScope(auth, "mcp.read")) {
            throw new ToolError("Token does not include the mcp.read scope.", -32003);
          }

          return jsonRpcResult(
            id,
            toolResult(
              buildSpec({
                developerName: auth.developerName,
                teamName: auth.teamName,
                storageUsedBytes: num(auth.storageUsedBytes),
                storageLimitBytes: num(auth.storageLimitBytes),
                remainingBytes: num(auth.remainingBytes),
              }),
            ),
          );
        }

        if (name === "get_template") {
          if (!hasScope(auth, "mcp.read")) {
            throw new ToolError("Token does not include the mcp.read scope.", -32003);
          }

          const slug = typeof args.slug === "string" ? args.slug.trim() : "";
          if (!slug) {
            throw new ToolError("slug is required. Use lane-runner, tap-arcade, shooter-catcher or quick-puzzle.");
          }

          const payload = getTemplatePayload(slug);
          if ("error" in payload && typeof payload.error === "string") {
            throw new ToolError(payload.error, -32602);
          }

          return jsonRpcResult(id, toolResult(payload));
        }

        if (name === "get_game") {
          if (!hasScope(auth, "mcp.read")) {
            throw new ToolError("Token does not include the mcp.read scope.", -32003);
          }

          return jsonRpcResult(id, toolResult(await handleGetGame(auth, args)));
        }

        if (name === "deploy_game") {
          if (!hasScope(auth, "mcp.deploy")) {
            throw new ToolError("Token does not include the mcp.deploy scope.", -32003);
          }

          if (!process.env.SUPABASE_SERVICE_ROLE_KEY && !process.env.SUPABASE_SECRET_KEY) {
            throw new ToolError(
              "Server missing SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY). Add it to Cloudflare Worker secrets.",
              -32003,
            );
          }

          return jsonRpcResult(
            id,
            toolResult(await handleDeploy(auth, args, origin)),
          );
        }

        if (name === "update_game") {
          if (!hasScope(auth, "mcp.deploy")) {
            throw new ToolError("Token does not include the mcp.deploy scope.", -32003);
          }

          if (!process.env.SUPABASE_SERVICE_ROLE_KEY && !process.env.SUPABASE_SECRET_KEY) {
            throw new ToolError(
              "Server missing SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY). Add it to Cloudflare Worker secrets.",
              -32003,
            );
          }

          return jsonRpcResult(
            id,
            toolResult(await handleUpdate(auth, args, origin)),
          );
        }

        return jsonRpcError(id, -32602, `Unknown tool: ${name || "(empty)"}.`);
      } catch (toolError) {
        if (toolError instanceof ToolError) {
          return jsonRpcError(id, toolError.code, toolError.message);
        }

        const message =
          toolError instanceof Error ? toolError.message : "Tool call failed.";
        return jsonRpcError(id, -32603, message, 200, {
          name,
        });
      }
    }

    return jsonRpcError(id, -32601, `Unknown method: ${payload.method}.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error.";
    return jsonRpcError(id, -32603, message, 200);
  }
}

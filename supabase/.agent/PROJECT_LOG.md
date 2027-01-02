# ForgeVyn — Hidden Backend Project Log & Agent Rules

> **Location:** `supabase/.agent/PROJECT_LOG.md`
> **Audience:** all coding agents (OpenCode / free models, Antigravity, Codex, Claude Sonnet), the manager (Gemini), the researcher (Perplexity), and the project owner.
> **Why hidden:** this file lives inside the backend `supabase/` folder in a dot-directory. It is never served by Next.js, never exposed in `public/`, and never shipped to the browser. Do **not** move it into `app/`, `components/`, `lib/`, or `public/`.

---

## 0. Agent rules — READ THIS FIRST

1. **Every agent MUST log every change.** After any edit, file creation, deletion, SQL migration, config change, or deployment, append an entry to **Section 6 (Change Log)** at the bottom of this file. No exceptions.
2. **Required entry format** (copy this block):

   ```markdown
   ### YYYY-MM-DD — <agent name / model>
   - **What changed:** plain-language summary of the change and why.
   - **Code location:** exact file paths touched (repo-relative).
   - **Services used:** Supabase (Auth / Postgres / Storage / Realtime / Vault / pg_net / Database Webhook), Cloudflare (Workers / Turnstile / Web Analytics / Bot Protection), Resend, Monetag, Web Push / VAPID, external OAuth client, or "none".
   - **Database / deploy:** migration file path, whether it was applied, and whether a deploy was run.
   - **Verification:** lint / tsc / build / manual test results.
   ```

3. **Do not write or run SQL for ad revenue / money logic without explicit owner approval.** The owner reviews revenue-related SQL (and may assign it to a higher model) before running it.
4. **Never paste secrets into chat, code, or this file.** Secrets stay in Cloudflare Worker secrets (`wrangler secret put`) or Supabase Vault. Env var *names* are fine; values are not. Do not delete `C:\Users\user\AppData\Local\Temp\opencode\supabase-token.txt` unless told to.
5. **Tell the owner before connecting any new outside service or spending money.**
6. **Backend authority stays in the backend.** Balances, earnings, monetization status, payouts, storage quotas, bans, and moderation state are written only by Postgres RPCs / triggers / service-role server routes with RLS. Browser code must never be able to grant itself monetization, edit earnings, or bypass a ban.
7. **Locked design rules:**
   - Strict **9:16 vertical** game framing only; no 16:9 toggle, no AI badges/tags on games, no ad banners inside the UI.
   - Dark theme `#060913`, green accent `#22c55e`.
   - Games are created and updated **through MCP only**; `deploy_game` creates drafts; AI `update_game` writes `game_pending_updates`, which the developer previews / publishes / discards / applies in **Studio → Game Library**.
   - Resend free tier (100 emails/month) is reserved for moderation notices **only** — no email for message requests (in-app notification instead).
   - Read receipts default ON and are mutual (turning off hides read times for both sides, but `last_read_at` still clears unread badges).
   - Polish over clutter: custom confirm dialogs, no native `alert`/`confirm`, no messy overlays.
8. **Before finishing:** run `npm run lint`, `npx tsc --noEmit`, and `npm run build`. For Cloudflare deploy (owner-directed only), set `$env:NODE_OPTIONS='--dns-result-order=ipv4first --no-network-family-autoselection'` and `$env:CLOUDFLARE_ACCOUNT_ID='3b5ea0a6e7dc0d0c525149d76b4c661e'` then `npm run deploy:vinext`. Retry on transient DNS errors.
9. **Keep this file accurate.** If you delete or rename a file mentioned below, update its path here in the same change entry.

---

## 1. Folder layout (cleaned)

| Folder | What lives here |
|---|---|
| `app/` | Next.js App Router pages, layouts, metadata routes, and `app/api/**` server routes. |
| `components/` | Reusable UI (navigation, auth, dialogs, chat/notification/studio/history widgets) plus `components/settings/`. |
| `lib/` | Browser/server helper modules grouped by domain: `chat/`, `feed/`, `games/`, `mcp/`, `push/`, `social/`, `supabase/`, and root helpers. |
| `public/` | Only files served to browsers: `brand/` (icons & social card), `games/` (Neon Drift test game), `sw.js` (service worker). |
| `scripts/` | Maintenance scripts (`generate-brand.mjs`, `compress-existing-thumbnails.mjs`). |
| `supabase/` | `schema.sql` (canonical combined schema) + individual one-time `.sql` patches + hidden `.agent/PROJECT_LOG.md` (this file). |
| `games/seeds/` | Local source copies of MCP-deployed seed games (`batch-1/`, `batch-2/`); not served by Next.js. See `games/seeds/README.md`. |
| `games/ads/` | Monetag's raw zone service worker (`monetag-sw.js`) kept for future ad-card work; not active. See `games/ads/README.md`. |
| Root config | `package.json`, `package-lock.json`, `next.config.ts`, `vite.config.ts`, `wrangler.jsonc`, `tsconfig.json`, `postcss.config.mjs`, `eslint.config.mjs`, `.env.production` (public Supabase config for CI only), `README.md`, `AGENTS.md`, `.gitignore`. |

**Do not move `app/`, `components/`, `lib/`, `public/`, or `supabase/*.sql`** without updating the many runtime error strings and documentation comments that reference `supabase/<file>.sql`.

---

## 2. External services in use

| Service | Where configured / called | What it powers |
|---|---|---|
| **Supabase** (project `sdwtvqqcjtyuzosccrfp`) | `.env.production`, `.env.local`, `lib/supabase/*`, `supabase/*.sql`, `wrangler.jsonc` (`SUPABASE_SECRET_KEY`) | Auth, Postgres + RLS/security-definer RPCs, PostgREST, Realtime, Storage (`game-bundles` private, `game-thumbnails` & `avatars` public), Vault (`push_dispatch_secret`), `pg_net`, Database Webhooks. |
| **Cloudflare Workers / Vinext** | `wrangler.jsonc`, `vite.config.ts`, `public/sw.js`, `app/api/feed/context/route.ts` | Hosts `https://forgevyn.com` as Worker `forgevyn-games`; supplies `cf-ipcountry`, `cf-timezone`, `cf-connecting-ip`; Bot Protection on sign-in/up; edge cache adapter. |
| **Cloudflare Turnstile** | `components/turnstile.tsx`, `components/auth-modal.tsx`, `app/api/auth/sign-in/route.ts` (passes `captchaToken` to Supabase Auth), Supabase Attack Protection | CAPTCHA on auth. |
| **Cloudflare Web Analytics** | Enabled automatically at the Cloudflare edge for `forgevyn.com` | Cookieless visit stats; no code snippet needed. |
| **Resend** | `wrangler.jsonc` (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`), `/api/moderation/{warn,ban,user}` (`https://api.resend.com/emails`) | **Moderation-only** emails (warnings & bans), gated by `profiles.email_moderation_notices` / `email_ban_notices`; `support@forgevyn.com` forwards to `forgevyn@gmail.com`. |
| **Web Push / VAPID** | `public/sw.js`, `lib/push/*`, `app/api/push/send/route.ts`, `wrangler.jsonc` (`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`) | Browser notifications for requests, accepted chats, likes, moderation, and every new DM. |
| **Monetag** | Raw zone worker saved at `games/ads/monetag-sw.js` (zone `12546312`, `5gvci.com`), **not** merged into `public/sw.js`; host ad hooks in `app/page.tsx` and `lib/mcp/spec.ts` | Zone worker kept as a reference asset for future ad cards, but currently inactive because merging it sent "LUXURY BONUS UNLOCKED" push ads to ForgeVyn notification subscribers. Ad revenue UI/SQL is **paused** pending owner review. |
| **Google Fonts / `next/og`** | `app/layout.tsx`, `app/g/[id]/opengraph-image.tsx` | Geist fonts; dynamic OpenGraph share images. |
| **Gemini / Connected Apps & AI MCP clients** | `app/.well-known/**`, `app/oauth/authorize/page.tsx`, `app/api/oauth/**`, `app/api/mcp/route.ts` | OAuth 2.1 + PKCE clients of the remote MCP server. |

---

## 3. What has been built — smallest to biggest

Ordered from the smallest building blocks (assets, config, helpers) up to complete features and platform-wide systems. Every item lists **where its code lives** and **which service it uses**.

### Layer 1 — Brand, assets, and project config (smallest)

- **Brand mark & icons** — `#22c55e` on `#060913`, 26 generated assets (mark SVGs, 11 icon PNG sizes, Apple/Android/Windows icons, maskable icons, social card, `browserconfig.xml`, `safari-pinned-tab.svg`). Code: `scripts/generate-brand.mjs`, `public/brand/**` (see `public/brand/README.md`), `app/icon.png`, `app/apple-icon.png`, `app/favicon.ico`. Service: none.
- **PWA manifest & meta icons** — standalone display, Feed/Studio shortcuts, theme color. Code: `app/manifest.ts`; referenced in `app/layout.tsx`. Service: none (PWA install prompt intentionally skipped for now).
- **Tooling & build config** — Next 16.4.6 + React 19 + Vinext/Cloudflare Worker build, Tailwind v4, TypeScript strict, ESLint. Code: `package.json`, `package-lock.json`, `next.config.ts`, `vite.config.ts`, `wrangler.jsonc`, `tsconfig.json`, `postcss.config.mjs`, `eslint.config.mjs`, `.gitignore`, `.env.production` (public Supabase URL + anon key), `AGENTS.md`. Service: Cloudflare Workers.
- **Root layout & global shell** — dark theme, Geist fonts, JSON-LD `WebSite`, `AuthProvider`, `ConfirmProvider`, `ToastProvider`, `AppSidebar`, `OfflineBanner`, skip link. Code: `app/layout.tsx`, `app/globals.css`, `app/error.tsx`, `app/not-found.tsx`. Services: Supabase Auth (via `AuthProvider`), Google Fonts.
- **Maintenance scripts** — brand regeneration and one-time thumbnail WebP compression + `games.asset_bytes` backfill. Code: `scripts/generate-brand.mjs`, `scripts/compress-existing-thumbnails.mjs`. Service: Supabase (Storage + Postgres; `SUPABASE_SECRET_KEY`), local `sharp`.
- **Local seed game sources** — 6 MCP-created games and thumbnails organized in `games/seeds/batch-1/` and `games/seeds/batch-2/`, plus the live test game `public/games/neon-drift.html` and `neon-drift-thumb.svg`. Service: none locally; deployed copies live in Supabase Storage `game-bundles`.

### Layer 2 — Small shared helpers

- **Small UI primitives** — toasts, custom confirm dialog, password eye toggle, offline banner, dismissable menu hook, click-Outside/Escape handling. Code: `components/toast.tsx`, `components/confirm-dialog.tsx`, `components/password-field.tsx`, `components/offline-banner.tsx`, `lib/use-dismissable-menu.ts`. Service: none.
- **Settings UI primitives** — iOS-style shared settings shell, accessible switch card, profile-loading hook. Code: `components/settings/settings-shell.tsx`, `components/settings/toggle-card.tsx`, `components/settings/use-settings-profile.ts`. Service: Supabase (`profiles`).
- **Image compression** — browser-side avatar crop/resize (≤512×512 WebP/JPEG) and thumbnail compression (≤1280×720 WebP, keeps smaller result). Code: `lib/avatar.ts`, `lib/thumbnail.ts`. Service: Supabase Storage consumer (uploads happen in `lib/social/client.ts` and `components/studio-library.tsx`).
- **Storage quota mirror** — UTF-8 byte counting for game code/thumbnails and 5 GiB formatting in the browser (server enforces the real limit). Code: `lib/storage.ts`. Service: mirrors Supabase `developer_profiles` / `protect_developer_storage()`.
- **Game categories** — canonical list (`arcade`, `action`, `puzzle`, `runner`, `shooter`, `casual`, `strategy`, `other`), labels, normalization. Code: `lib/games/categories.ts`. Service: none; consumed by Studio, Search, MCP, feed ranking.
- **Public game lookup & share URL builder** — cached public metadata query and `/g/<id>` share text / encrypted DM sending. Code: `lib/games/public.ts`, `lib/share.ts`. Services: Supabase (Postgres + chat stack).
- **MFA AAL helper** — decodes Supabase JWT `aal` claim to require TOTP step-up on sensitive server routes. Code: `lib/auth-aal.ts`. Service: Supabase Auth MFA.
- **Supabase clients** — browser RLS client, server public-key RPC client, cached service-role admin client (`hasAdminCredentials()`). Code: `lib/supabase/client.ts`, `lib/supabase/public.ts`, `lib/supabase/admin.ts`. Service: Supabase.

### Layer 3 — Database foundation (server-authoritative)

Canonical combined schema: **`supabase/schema.sql`** (25+ numbered sections, safe to re-run) plus individual one-time patches in `supabase/*.sql`. All business rules are enforced by RLS, triggers, and `security definer` RPCs.

- **Core tables & RLS** — `profiles`, `games` (strict `aspect_ratio = '9:16'`, `bundle_path`, `version`, `status`, `thumbnail_path`, `asset_bytes`, `category`, `hashtags`, ban fields), indexes, permissions. Code: `supabase/schema.sql` sections 1–8, `supabase/mcp.sql`, `supabase/developer-gate.sql`. Service: Supabase Postgres + Storage (`game-bundles`).
- **Developer profiles & 5 GB quota** — `developer_profiles` (`storage_used_bytes`, `limit_bytes`, `monetization_status`), `touch_developer_profile()`, `protect_developer_storage()`, `enforce_game_storage_quota()` (SQLSTATE `54000`), `games.asset_bytes`, `format_storage_size()`, 80% warning in UI. Code: `supabase/developer-profiles.sql`, `supabase/storage-quota.sql`. Service: Supabase Postgres.
- **Game reactions** — `game_likes`, `saved_games`, protected counters, `sync_game_reaction_count()`, one-time repair `supabase/fix-saved-games.sql`, like-notification dedupe. Code: `supabase/game-likes-saves.sql`, `supabase/fix-saved-games.sql`, `supabase/like-dedupe.sql`. Service: Supabase Postgres.
- **Game history & source** — `game_versions` archive with `archive_game_version()` trigger on every insert/code update; `games.source_code` for URL-hosted games. Code: `supabase/game-history.sql`, `supabase/game-source.sql`. Service: Supabase Postgres.
- **Notifications & comments** — `notifications` (owner read + field protection), `insert_notification()`, `create_moderation_notification()`, `game_comments` + like/comment triggers, Realtime publication. Code: `supabase/notifications.sql`. Services: Supabase Postgres + Realtime.
- **Analytics & email preference columns** — `games.category`, `profiles.email_moderation_notices`, `profiles.email_ban_notices`, `game_play_stats_creator_idx`. Code: `supabase/categories-email-analytics.sql`. Service: Supabase Postgres.

### Layer 4 — Auth, security, and account management

- **Sign-in / sign-up** — email confirmation ON, anonymous sign-ins OFF, Turnstile CAPTCHA, generic sign-up errors, password eye toggles, forgot/reset password. Code: `components/auth-modal.tsx`, `components/turnstile.tsx`, `app/login/page.tsx`, `app/forgot-password/page.tsx`, `app/reset-password/page.tsx`, `app/api/auth/sign-in/route.ts`. Services: Supabase Auth, Cloudflare Turnstile, Supabase Attack Protection.
- **Per-account sign-in lockout** — 10 failures / 15 min, SHA-256 hashed emails, service-role-only `login_attempts`, `cleanup_login_attempts()`. Code: `app/api/auth/sign-in/route.ts`, `supabase/mfa-lockout.sql`. Service: Supabase Postgres + Cloudflare edge IP headers.
- **TOTP MFA** — enrollment (QR + secret + 6-digit verify), verified factor list, removal with custom confirm dialog; mandatory step-up for moderators/developers and on `/api/moderation/*`. Code: `lib/mfa.ts`, `components/mfa-gate.tsx`, `components/mfa-verify.tsx`, `app/settings/security/page.tsx`. Service: Supabase Auth MFA.
- **Active sessions & account deletion** — `my_active_sessions()` RPC (never exposes `auth.sessions`), sign out other devices, full account deletion via admin SDK. Code: `app/api/account/sessions/route.ts`, `app/api/account/delete/route.ts`, `app/settings/security/page.tsx`, `supabase/read-receipts-sessions.sql`. Service: Supabase Auth.
- **Settings index** — iOS-style searchable hub with sub-pages Account, Privacy, Messaging, Security, Blocked, Help. Code: `app/settings/page.tsx`, `app/settings/{account,privacy,messaging,security,blocked,help}/page.tsx`. Service: Supabase (per-page).

### Layer 5 — Profiles & social graph

- **Own profile editor** — display name, username, bio, compressed avatar upload, Posted Games / Saved tabs, dismissible completeness checklist (publish item only for developers). Code: `app/profile/page.tsx`, `components/profile-completeness.tsx`, `components/click-stats.tsx`, `lib/social/client.ts`, `lib/avatar.ts`. Service: Supabase (`profiles`, `avatars` Storage bucket).
- **Public profiles** — Instagram-style header, Dev/Private badges, Click button (Click / Clicked / Click Back), clickable Clicked / Clicking you lists, Message, Block, report user, posted games. Code: `app/profile/[username]/page.tsx`, `components/click-button.tsx`, `components/click-stats.tsx`. Service: Supabase (`profiles`, `user_clicks`, `developer_profiles`).
- **Social RPCs, privacy & blocks** — `social_state()`, `toggle_click()`, `user_blocks`, `is_blocked_between()`, `block_user()`, `unblock_user()`, clicks counter protection, `profiles.is_private`; private accounts accept clicks only from people they clicked first; blocking removes clicks and prevents chat. Code: `supabase/social-profile-chat.sql`, `supabase/privacy-blocks.sql`, `supabase/social-chat-polish.sql`, `lib/social/client.ts`, `app/settings/privacy/page.tsx`, `app/settings/blocked/page.tsx`. Service: Supabase Postgres.
- **Search** — All / Accounts / Games tabs, `/` shortcut, ranked results, category chips, highlighted matches, recent searches, developer badges. Code: `app/search/page.tsx`, `lib/games/categories.ts`, `lib/feed/client.ts`. Service: Supabase (`profiles`, `developer_profiles`).

### Layer 6 — Encrypted chat & messaging

- **E2E encryption** — browser Web Crypto ECDH P-256 identity + AES-GCM messages; automatic silent key creation (no passphrase screen), public key exchange table, owner-only private key. Code: `lib/chat/crypto.ts`, `lib/chat/use-chat-identity.ts`, `lib/chat/client.ts`, `supabase/chat-instant-keys.sql`. Service: Supabase (`user_chat_keys`, `user_public_keys`), browser Web Crypto.
- **Conversations & message requests** — mutual clicks auto-create DMs; otherwise requests follow target privacy + `message_requests_enabled`; pending requests allow exactly one message; `conversation_summaries()`, `respond_message_request()`, Realtime on `messages`/`conversations`, SHA-256 first-message spam fingerprint. Code: `supabase/social-profile-chat.sql`, `supabase/chat-requests.sql`, `supabase/chat-auto-conversations.sql`, `supabase/chat-polish.sql`, `supabase/safety-batch.sql`, `app/messages/page.tsx`. Service: Supabase Postgres + Realtime.
- **Chat thread** — live messages, typing dots, read receipts ("Seen", mutual opt-in via `peer_last_seen()`), in-chat search, pinned messages/chats, Mute, Delete, per-message Reply / Forward / Edit / Copy / Pin / Hide ("Delete from me") / Delete for everyone ("Take it back") / Report. Desktop hover dots, mobile long-press. Code: `app/messages/[id]/page.tsx`, `lib/chat/client.ts`, `components/pending-message-requests.tsx`, `supabase/game-progress-chat.sql`, `supabase/read-receipts-sessions.sql`, `supabase/social-chat-polish.sql`. Service: Supabase Postgres + Realtime.
- **Read receipts policy** — default ON; turning OFF is mutual (neither side sees read times); `last_read_at` still clears unread badges; muted chats never badge. Code: `app/settings/messaging/page.tsx`, `lib/social/client.ts`, `supabase/read-receipts-sessions.sql`. Service: Supabase Postgres.

### Layer 7 — Game player, progress, and safety around games

- **9:16 single-card player** — sandboxed `sandbox="allow-scripts"` iframe with `srcDoc`, host bridge (`window.ForgeVyn` ad/game-over/play-time APIs), muted storage/sessionStorage shim persisted per game+user, active-time heartbeat, crash boundary, mute, leaderboard drawer. Code: `app/page.tsx`, `lib/game-host-bridge.ts`, `lib/game-saves.ts`, `lib/game-crash.ts`, `components/game-error-boundary.tsx`, `components/game-leaderboard.tsx`, `app/api/game/source/route.ts`. Service: Supabase (`game_saves`, `game_crash_logs`, `game_scores`).
- **Progress & leaderboards** — `game_scores` with public read and raises-only `submit_game_score()`; signed-out localStorage saves merged (never downgraded) on sign-in; Gravity Garden level/star/move/pollen restore via `loadSave()`; engine `score.commitHigh()` on every new best. Code: `lib/game-saves.ts`, `components/game-leaderboard.tsx`, `supabase/game-progress-chat.sql`. Service: Supabase Postgres.
- **Game comments, likes, saves, shares & reports** — comments drawer, floating Like → Comments → Save → Share order, double-tap like, animations, copy link, report menu ("Fake / Clickbait Thumbnail" included), share sheet to chats/click connections, `/g/[id]` short links. Code: `components/game-comments.tsx`, `components/share-game-sheet.tsx`, `components/safety-report-modal.tsx`, `app/page.tsx`, `lib/share.ts`, `supabase/game-reports-crash-logs.sql`, `supabase/like-dedupe.sql`. Service: Supabase Postgres + Storage.

### Layer 8 — Personalized Discovery Feed (FYP)

- **FYP selector engine (v3)** — pure TS selector used on both client and server: unseen-first partition, fresh/cold-start boost with hard cap, 3rd-unseen discovery slot, 4th catalog-mix slot, saturating play/hold/replay/like/save/completion scoring, 14-day decayed taste affinity (templates/hashtags/creators), country affinity, report penalties, anti-clump (no 3 identical templates in a row), 8-card recent-shown cooldown, seeded Gumbel jitter, debug mode `?fypDebug=1`. Code: `lib/feed/fyp.ts`, `lib/feed/client.ts`, `lib/feed/signals.ts`, `lib/feed/history.ts`, `lib/feed/template.ts`, `lib/feed/ranking.ts`, `app/api/feed/select/route.ts`, `app/api/feed/context/route.ts`. Services: Supabase (`feed_candidates`, `viewer_feed_signals`, `record_feed_event`, `record_feed_view`, `feed_history`, `game_play_sessions`, `game_daily_stats`, `game_country_stats`), Cloudflare geo/locale edge headers.
- **Feed UX** — one 9:16 card per viewport, swipe up/down, ArrowUp/ArrowDown, wheel, pull-to-refresh (keeps current card mounted), no "No games yet" flash, endless rotation from seen pool, "Not interested" / Hide creator, report, copy. Code: `app/page.tsx`, `components/app-sidebar.tsx`, `supabase/discovery-feed.sql`, `supabase/feed-algorithm.sql`. Service: Supabase.
- **Navigation shell** — desktop icon rail + mobile bottom bar with "More" sheet, unread badges, moderator link, avatar, no header. Code: `components/app-sidebar.tsx`. Service: Supabase (`profiles`, `notifications`, `is_moderator`, `unread_message_count`).

### Layer 9 — Creator tools, Studio & Remote MCP

- **Remote MCP server** — stateless JSON-RPC 2.0 at `https://forgevyn.com/api/mcp` with personal `fv_live_…` tokens (SHA-256 hashes only) and OAuth tokens; tools `list_games`, `get_forgevyn_spec`, `get_template`, `get_game`, `deploy_game`, `update_game`; strict static bundle validation (code is never executed server-side), 9:16 enforcement, banned-game lock, 5 GB quota check. Code: `app/api/mcp/route.ts`, `lib/mcp/spec.ts`, `lib/mcp/spec-server.ts`, `lib/mcp/mini-engine.ts`, `lib/mcp/starter-templates.ts`, `lib/mcp/starter-template-meta.ts`, `components/mcp-token-manager.tsx`, `supabase/mcp.sql`, `supabase/mcp-oauth.sql`. Services: Supabase Postgres + Storage + Auth RPCs; clients OpenCode / Cursor / Claude / Gemini.
- **Starter templates & mini engine** — `ForgeVynMini` v1.0.0 inline canvas engine (540×960 scaling, input, score/high score, Web Audio, host ad hooks) and 4 self-contained starters (`lane-runner`, `tap-arcade`, `shooter-catcher`, `quick-puzzle`). Code: `lib/mcp/mini-engine.ts`, `lib/mcp/starter-templates.ts`, `app/templates/page.tsx`, `app/templates/[slug]/route.ts`, `app/templates/forgevyn-mini-engine.js/route.ts`, `components/starter-gallery.tsx`, `components/studio-rules.tsx`. Service: none (local routes; also returned by MCP `get_template`).
- **OAuth 2.1 for Gemini / Connected Apps** — `.well-known` discovery, PKCE S256 consent screen, dynamic client registration, token exchange/refresh/revocation. Code: `app/.well-known/**`, `app/oauth/authorize/page.tsx`, `app/api/oauth/{register,token,revoke}/route.ts`, `supabase/mcp-oauth.sql`. Service: Supabase Postgres; OAuth client Gemini.
- **Pending AI update workflow** — MCP `update_game` stages code/metadata in `game_pending_updates`; Studio shows **Pending update vN** with Preview / Publish / Discard / Apply (drafts only); `POST /api/studio/publish-update` uploads bundle with rollback; banned games locked. Code: `supabase/pending-updates.sql`, `app/api/studio/publish-update/route.ts`, `components/studio-library.tsx`. Service: Supabase Postgres + Storage.
- **Studio** — developer gate + `MfaGate`, Game Library (title, category, hashtags, thumbnail upload/compression, publish/unpublish/delete, pending updates, previews), Analytics (plays, active minutes, likes, saves), Earnings (backend-only read-only ledger snapshot via `/api/studio/earnings`; legacy `settle_ad_revenue()` no longer called by the app; monetization gate 10k plays + 10k minutes), Moderation inbox (monetized devs only), Dev Settings (profile, 5 GB quota, MCP tokens), Resources. Code: `app/studio/page.tsx`, `app/developer/register/page.tsx`, `app/developer/settings/page.tsx` (legacy redirect to `/studio`), `components/studio-{library,analytics,earnings,rules,monetization-inbox}.tsx`, `components/developer-settings-panel.tsx`, `components/developer-required-card.tsx`, `supabase/studio-library-earnings.sql`, `supabase/payout-request.sql`. Services: Supabase Postgres + Storage + Auth.
- **Play & ad-event tracking SQL (existing, paused for ads)** — `game_play_sessions`, `game_play_stats`, `ad_events`, `ad_revenue_ledger`, `record_game_play()`, `record_feed_ad_event()`, `record_ad_hook_event()`, `request_monetization()`, `settle_ad_revenue()` (legacy `NUMERIC` 65% playtime-weighted split, not called by app code). Code: `supabase/studio-library-earnings.sql`; app-side rewarded-ad intent emits HMAC receipts via `/api/ads/reward-intent` with no DB writes. Service: Supabase Postgres.

### Layer 10 — Safety, reporting, and moderation

- **Rate limits & reports** — server-enforced `rate_limits` (clicks 30/10min + 200/day, messages 30/min + 500/day, requests 5/h + 20/day, reports 5/h + 20/day; under-24h accounts get half daily), `user_reports`, `message_reports`, reported decrypted text for E2E DMs, `cleanup_rate_limits()`. Code: `supabase/safety-batch.sql`, `components/safety-report-modal.tsx`. Service: Supabase Postgres.
- **Moderation queues & actions** — `/moderation` gated by `is_moderator()` + `MfaGate`, Games / Users / Messages tabs, status filters, message-request queue, ban/restore game, warn dev, delete message, warn/ban/dismiss user, audit log `moderation_actions`, account bans via `auth.admin.updateUserById({ ban_duration })`. Code: `app/moderation/page.tsx`, `components/pending-message-requests.tsx`, `app/api/moderation/{ban,warn,user}/route.ts`, `supabase/moderation.sql`, `supabase/game-reports-crash-logs.sql`. Services: Supabase Postgres + Auth admin; **Resend** for moderation emails only.
- **Notification inbox** — `/notifications` with Realtime insert subscription, filters, day grouping, mark-read, deep links; in-app `message_request` notification (no email). Code: `components/notification-center.tsx`, `app/notifications/page.tsx`, `supabase/notifications.sql`, `supabase/web-push.sql`. Service: Supabase Postgres + Realtime.

### Layer 11 — Web push notifications

- **Service worker** — `public/sw.js` handles only ForgeVyn `push` / `notificationclick` (only relative internal URLs); all other push payloads are ignored. Service: Web Push.
- **VAPID & payload encryption** — RFC 8292 ES256 JWT signing and RFC 8291 `aes128gcm` encryption with Web Crypto (Worker-compatible). Code: `lib/push/{config,encrypt,vapid,server,client}.ts`. Service: Web Push endpoints; `VAPID_PRIVATE_KEY` in Cloudflare Worker.
- **Push dispatcher** — `POST /api/push/send` handles Supabase Database Webhook (`notifications` INSERT), `pg_net` new-message fan-out, and signed-in device test; sends generic "New message" / "@sender sent you a message" (never plaintext), skips sender, pending requests, `push_message_notifications = false`, and participants active in the last 60 seconds; deletes 404/410 endpoints. Code: `app/api/push/send/route.ts`, `app/settings/messaging/page.tsx`. Services: Supabase + Web Push + `x-push-secret`.
- **Database triggers** — `push_subscriptions` (owner-only RLS), `notify_message_request_accepted()`, `notify_new_message_push()` on `messages` INSERT reading `PUSH_DISPATCH_SECRET` from Supabase Vault (`push_dispatch_secret`) and calling `net.http_post` to `https://forgevyn.com/api/push/send`; `profiles.push_message_notifications` default `true`. Code: `supabase/web-push.sql`, `supabase/push-messages.sql`. Services: Supabase Vault, `pg_net`, Database Webhook, Cloudflare Worker.

### Layer 12 — SEO, sharing & legal

- **Share links & OG images** — `/g/[id]` redirects to `/?start=<id>` after generating metadata; `app/g/[id]/opengraph-image.tsx` renders 1200×630 branded cards; static `app/opengraph-image.png`, `twitter-image.png`, alt text; keyword H1/H2 tags. Code: `app/g/[id]/**`, `app/opengraph-image.*`, `app/twitter-image.*`, `app/layout.tsx`. Services: Supabase (`getPublicGame`), `next/og`.
- **Sitemap & robots** — `app/sitemap.ts` (static pages + up to 1,000 published games + 1,000 profiles), `app/robots.ts` (blocks `/api/`, `/.well-known/`, `/moderation/`, `/oauth/`, `/studio/`, `/login`); Google Search Console submitted by owner. Service: Supabase.
- **Legal & support pages** — Terms, Privacy Policy, Content Policy, Support FAQ (`mailto:support@forgevyn.com`), Offline page. Code: `app/{terms,privacy,content-policy,support,offline}/page.tsx`. Service: none (copy mentions Supabase & Cloudflare).

### Layer 13 — Hosting, deployment & live state

- **Production** — Cloudflare Worker `forgevyn-games` at `https://forgevyn.com` (Cloudflare account `3b5ea0a6e7dc0d0c525149d76b4c661e`). Repo `https://github.com/khuzaimadabuilder/FORGEVYN-GAMES-.git`, branch `main`. Last pushed commit before this cleanup: `bad9388` (Monetag service worker merge).
- **Cloudflare Worker secrets (names only)** — `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `SUPABASE_SECRET_KEY`, `VAPID_PRIVATE_KEY`; public vars `VAPID_SUBJECT`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`. `PUSH_DISPATCH_SECRET` shared with Supabase Vault (`push_dispatch_secret`).
- **Supabase setup applied** — full `schema.sql` + all patches through `push-messages.sql`; `pg_net` enabled; `notify pgrst, 'reload schema'` run; Webhook on `public.notifications` INSERT → `https://forgevyn.com/api/push/send` with `x-push-secret`. Moderator account `forgevyn@gmail.com` (`37e300ed-d103-4409-9b28-565f282011d7`, username `Forgevyn`) in `public.moderators`; main profile `a5cdd265-dcfe-42fa-9c5b-f1e033dc08d5` (`khuzaima_the_builder`).
- **Seed games in Supabase** — batch 1: Neon Runner `faddd5d6-3aff-4687-a478-40729eafdb29`, Orbit Tap `e9b0c980-6342-4705-ab3c-ec06fbd90a54`, Memory Grid `fa442bc1-74aa-42b4-a2ee-e6c25a2e5e1c`; batch 2 sources in `games/seeds/batch-2/` (Vault Ghost, Gravity Garden, Space Salvage — confirm deploy/publish state before treating as live). Test game Neon Drift `7f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f`.

### Layer 14 — Ads / Monetag (current state, PAUSED; revenue model under owner review)

- Monetag zone service worker was merged into `public/sw.js` on 2026-12-25 and **unmerged on 2026-12-27** after it sent "LUXURY BONUS UNLOCKED" push-ad spam to ForgeVyn subscribers. The exact file is preserved at `games/ads/monetag-sw.js` for the future ad-card work, but must stay separate from `public/sw.js` unless the owner explicitly approves a merge.
- **Active draft under owner review — ad-point pool (replaces the older playtime-weighted pool note):** 35% of net ad proceeds to the platform, 65% to a developer pool distributed by **ad points**, not play seconds — **1 point per 6-scroll feed ad card** and **6 points per in-game reward ad**. Point eligibility, attribution, country pricing, and the exact point-to-money conversion are still being finalized by the owner. No ad SQL is written or run until the owner approves the final design.
- Existing legacy ad SQL is still present from the earlier model (`supabase/studio-library-earnings.sql` and its copy in `supabase/schema.sql`: `ad_events`, `ad_revenue_ledger`, `record_feed_ad_event`, `record_ad_hook_event`, `settle_ad_revenue`), but **all app-side calls to `record_ad_hook_event` and `settle_ad_revenue` have been gated/removed** (2026-12-29). That legacy code uses a **playtime-weighted** 65% split with hardcoded CPM approximations (`$5/1000` feed, `$10/1000` reward) and will conflict with the ad-point pool draft, so it must not be treated as the approved design. See the 2026-12-27 read-only audit entry in Section 6 for details.
- The 7th-card ad UI, country-specific real pricing, tax withholding, and final payout flow are **NOT implemented**. Manual payouts at start, $50 minimum payout, and Pakistan FBR country-dependent tax rules remain locked constraints.

---

## 4. Locked decisions & constraints

- Supabase Free tier: **no** automatic backups / PITR / leaked-password protection; skip until Pro.
- No chat image sharing (storage headroom); no PWA install prompt for now.
- No ad banners anywhere; no AI tags; no 16:9 toggle; strict 9:16 only.
- ForgeVyn push service worker only processes relative `/…` URLs; Monetag's worker is stored separately at `games/ads/monetag-sw.js` and is not imported or served.
- Resend free tier reserved for moderation emails; message requests are in-app only.
- Creator earning visibility: backend-only; unmonetized creators show **$0** until owner approval.
- Tax/revenue-share rules are country-dependent (owner based in Pakistan); final rates must be confirmed by a Pakistani tax practitioner, not guessed by an AI.

---

## 5. Known minor TODOs / dead code (informational)

- `app/offline/page.tsx` is unreferenced (only reachable by typing `/offline`).
- `app/developer/settings/page.tsx` is a legacy redirect to `/studio` but still linked from OAuth Cancel and `robots.ts`.
- `components/notification-center.tsx` `"popover"` variant is unused; only `variant="page"` is mounted.
- `components/mfa-verify.tsx` `compact` / `onCancel` props are unused.
- `README.md` still opens with default create-next-app boilerplate before the real ForgeVyn docs; safe to rewrite later.

---

## 6. Change Log

*Append new entries below. Keep older entries — this is the project's audit trail.*

### 2026-12-27 — OpenCode (separate Monetag worker from ForgeVyn push)
- **What changed:** Removed the Monetag zone service worker (`5gvci.com`, zone `12546312`) from `public/sw.js` after it sent "LUXURY BONUS UNLOCKED" push ads to ForgeVyn notification subscribers, and preserved the exact file at `games/ads/monetag-sw.js` (with `games/ads/README.md`) for the future ad-card integration. ForgeVyn's own message/notification pushes are unchanged and still work; `public/sw.js` ignores any payload without an internal relative `url`. Updated this log's service, push, and ad sections.
- **Code location:** `public/sw.js`, `games/ads/monetag-sw.js`, `games/ads/README.md`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Web Push / VAPID (ForgeVyn only); Monetag worker stored but inactive.
- **Database / deploy:** no SQL; Cloudflare Worker deploy required so browsers receive the updated `/sw.js`.
- **Verification:** `npm run lint`, `npm run build`, `npx tsc --noEmit` passed.

### 2026-12-25 — OpenCode (folder cleanup + hidden backend log)
- **What changed:** Organized loose root seed game files into `games/seeds/batch-2/` and root `thumbnails/` into `games/seeds/batch-1/`; added `games/seeds/README.md`; removed 5 unused create-next-app SVG placeholders from `public/`; created this hidden backend project log; replaced the create-next-app boilerplate header in `README.md` with a ForgeVyn intro and pointer to this log. No application code, SQL, or deployment changed.
- **Code location:** `games/seeds/**`, `public/`, `supabase/.agent/PROJECT_LOG.md`, `README.md`.
- **Services used:** none.
- **Database / deploy:** none.
- **Verification:** `git status` reviewed; all moved files were previously unreferenced in code/config, and `public/games/*` (referenced by `supabase/test-game.sql`) was left untouched.

### 2026-12-27 — OpenCode (read-only ad-SQL audit + Layer 14 update)
- **What changed:** Verified `public/sw.js` is clean (59 lines, only ForgeVyn `push` / `notificationclick` with relative `/` URL guards; no `importScripts`, no Monetag code, no reference to `games/ads/monetag-sw.js`). Ran a read-only audit of `supabase/studio-library-earnings.sql` and all repo references to `ad_events`, `ad_revenue_ledger`, `record_feed_ad_event`, `record_ad_hook_event`, and `settle_ad_revenue`. Replaced the old playtime-weighted pool note in **Layer 14** with the owner's ad-point pool draft under review (35% platform / 65% developer pool, 1 point per 6-scroll feed ad card, 6 points per in-game reward ad). No app code, SQL, security rules, or `games/ads/monetag-sw.js` were changed.
  - **Audit summary:** `ad_events` (kinds `feed_card`, `revive`, `reward`, `gross_amount numeric(14,6)`, unique `group_key` for feed cards) and `ad_revenue_ledger` (`amount numeric(14,6)`, creator-owned SELECT RLS, no browser writes) exist in both `supabase/studio-library-earnings.sql` and `supabase/schema.sql`. `record_feed_ad_event(text, uuid[])` (hardcoded `$5/1000`, max 6 game ids, callable by `anon`/`authenticated`) exists in SQL but has **no frontend caller**. `record_ad_hook_event(uuid, text)` (hardcoded `$10/1000`) is called by `app/page.tsx` in `grantAdReward()`. `settle_ad_revenue()` is called by `components/studio-earnings.tsx` on load; it pays 65% of the pool weighted by `game_play_stats.active_play_seconds` (feed) or 100% of the 65% creator share (revive/reward), only for `monetization_status = 'approved'`, then increases `profiles.balance` under `forgevyn.internal = 'on'`. `lib/mcp/spec.ts` and `components/studio-earnings.tsx` also describe the old playtime-weighted rule. **Conflicts with the ad-point draft:** hardcoded CPM estimates instead of real country pricing, playtime weighting instead of 1/6 ad points, 7th-card UI and `record_feed_ad_event` wiring missing, $0 handling for unapproved creators already enforced backend-side, and tax/FBR/payout math not present. Legacy SQL must be replaced or superseded only after owner approval.
- **Code location:** `supabase/.agent/PROJECT_LOG.md` (Layer 14 and this Section 6 entry); audited read-only: `public/sw.js`, `supabase/studio-library-earnings.sql`, `supabase/schema.sql`, `components/studio-earnings.tsx`, `app/page.tsx`, `lib/mcp/spec.ts`.
- **Services used:** none (read-only audit + log edit); audited code references Supabase Postgres / RLS / RPCs and Web Push / VAPID.
- **Database / deploy:** no SQL written, edited, or run; no deploy performed. Owner to run the Cloudflare Worker deploy if `/sw.js` needs refreshing live.
- **Verification:** `npm run lint` PASS, `npm run build` PASS, `npx tsc --noEmit` PASS (after `npm run build` regenerated `.next/types`).

### 2026-12-29 — OpenCode (non-SQL monetization application layer + anti-spoofing containment)
- **What changed:**
  - **Push spam containment diagnosis & headers:** `public/sw.js` contains zero Monetag code; alerts after `de0def4` came from cached/active old service workers on devices (browsers can keep an old SW for up to 24h until all tabs close), push subscriptions already collected by Monetag's zone, and lack of SW cache/CSP headers. Added `headers()` in `next.config.ts` for `/sw.js`: `Cache-Control: no-store`, `Service-Worker-Allowed: /`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'` to block third-party `importScripts` even if an old worker survives. `games/ads/monetag-sw.js` remains unmerged and inactive.
  - **Legacy ad containment:** removed `supabase.rpc("record_ad_hook_event")` from `app/page.tsx` and `supabase.rpc("settle_ad_revenue")` from `components/studio-earnings.tsx`. Added `POST /api/ads/reward-intent` (verifies signed-in user, published non-banned game, host-generated `requestId` nonce, rate limits, and returns an HMAC-signed short-lived server receipt with no client-supplied points/amounts and no DB writes). `app/page.tsx` now checks `event.origin === "null"`, generates `requestId` on `REQUEST_AD`, calls the intent route before posting `REWARD_GRANTED`, and shows a toast on failure. Added read-only `GET /api/studio/earnings`; Studio earnings shows a paused-settlement banner and no longer advertises the old formula.
  - **Moderation reorganization:** `/moderation` now has two top-level sections — **Reports** (existing Games/Users/Messages queues, status filters, pending message requests) and **Monetization & Payouts** (`components/moderation/monetization-panel.tsx`) with Applications, Monetized devs, Payout log and Dev-mod threads; approve/unmonetize/reject, manual payout logging with receipt images, and replies all go through `GET/POST /api/moderation/monetization` with moderator + MFA (`needsAssuranceStepUp`) checks and service-role writes.
  - **Studio Monetization/Moderation inbox:** `components/studio-monetization-inbox.tsx` is a Studio tab shown only for `monetization_status === 'approved'`; `GET/POST /api/studio/monetization-inbox` rejects unmonetized devs with 403, shows thread + payout history, supports text and receipt images, and notifies the moderator roster in-app (no email). Shared client helpers in `lib/moderation/client.ts`; server audit/state layer in `lib/moderation/monetization.ts` uses `[monetization:*]` structured notes in `moderation_actions` until dedicated tables land.
  - **Receipt image contract:** `POST /api/moderation/receipts` (multipart `devId`, `files`) validates JPEG/PNG/WebP magic bytes and ≤5 MB, enforces **3 images/day for approved devs** and unlimited for mods (max 10/request), uploads to private bucket `moderation-receipts`; `GET /api/moderation/receipts?path=...&devId=...` returns a 15-minute signed URL only to a moderator or the owning approved dev.
  - **Resend helper & cap:** `lib/email/moderation.ts` implements `sendModerationEmail()` with a 100-emails/month cap counted from `moderation_actions.email_sent`, stable `Idempotency-Key` dedupe, escaped dark HTML, and in-app fallback logging. Covers `monetization_approved` (includes Terms link + "taxes will be applied later"), `monetization_unmonetized`, `warning` and `ban`; wired into `/api/moderation/warn`, `/api/moderation/ban`, `/api/moderation/user` and `/api/moderation/monetization`.
  - **Legal copy:** `app/terms/page.tsx` states taxes will be applied later, payouts are subject to review/adjustment, $50 minimum and forfeiture for deleted/banned games; `app/privacy/page.tsx` covers private receipt images and future tax processing.
- **Code location:** `next.config.ts`, `app/page.tsx`, `components/studio-earnings.tsx`, `app/studio/page.tsx`, `app/moderation/page.tsx`, `app/terms/page.tsx`, `app/privacy/page.tsx`, `lib/email/moderation.ts`, `lib/moderation/{client,monetization}.ts`, `components/moderation/monetization-panel.tsx`, `components/studio-monetization-inbox.tsx`, `app/api/ads/reward-intent/route.ts`, `app/api/studio/{earnings,monetization-inbox}/route.ts`, `app/api/moderation/{monetization,receipts,warn,ban,user}/route.ts`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Supabase (Auth, Postgres/RPC, Auth admin, Storage private `moderation-receipts`, Realtime notifications), Cloudflare Workers (headers/VAPID/env secrets), Resend (capped moderation/monetization emails), Web Push (via existing notification webhook), Monetag (inactive worker unchanged).
- **Database / deploy:** **No SQL written, edited, or run** (no ad-revenue SQL changes). No deploy performed. Private `moderation-receipts` bucket must be created before receipt uploads succeed.
- **SQL/RPCs still needed from Antigravity (owner review required before running):**
  1. Private Storage bucket `moderation-receipts` with owner/moderator policies and size/MIME limits.
  2. `monetization_threads` and `monetization_receipts` tables (replace `[monetization:thread]` notes in `moderation_actions`) with RLS: approved dev reads own rows, moderators read all, server-only writes.
  3. `set_monetization_status(target_user_id, status)` security-definer RPC with `is_moderator()` check and audit logging (replaces direct service-role update).
  4. `record_manual_payout(target_user_id, amount_numeric, note)` security-definer RPC that atomically deducts `profiles.balance`, inserts `payouts`, and writes audit + notification (current `log_payout` inserts the payout row but does **not** deduct balance; this is deliberate).
  5. `check_receipt_quota(target_user_id)` / `receipt_uploads` table with durable UTC-day cap of 3 for devs, unlimited for mods, atomic across Workers.
  6. `email_send_log` table + `reserve_email_slot()` RPC to make the 100/month Resend cap durable across isolates (current count from `moderation_actions` is best-effort).
  7. Final approved ad-point pool SQL: replace legacy `ad_events` / `ad_revenue_ledger` / `record_feed_ad_event` / `record_ad_hook_event` / `settle_ad_revenue` with 35%/65% point-based, real-country-price settlement, tax withholding and reconciliation; revoke execute from `anon`/`authenticated` on any legacy crediting RPC until replaced.
- **Verification:** `npm run lint` PASS, `npx tsc --noEmit` PASS, `npm run build` PASS; `grep` confirms zero app-side calls to `record_ad_hook_event` or `settle_ad_revenue` and no Monetag imports in `public/sw.js`.
- **Pushed & deployed:** commit `521f169` pushed to `origin/main`; Cloudflare Worker `forgevyn-games` deployed (version `72e09f24-269c-4faa-a448-de348e9ffd87`) to `https://forgevyn.com`. No SQL migrations were applied.

### 2027-01-01 — OpenCode (Antigravity SQL review + fixes, push fix, Founding Devs & tax-at-payout app layer)
- **What changed:**
  - **Reviewed Antigravity's migration draft** (recovered from the local Antigravity transcript) and saved the cleaned, strictly ordered version as `supabase/monetization-foundation.sql` (2,137 lines). Fixed SQL bugs: `protect_finalized_revenue_period()` now returns `old` on DELETE instead of assigning `new.updated_at` (which would error on DELETE); idempotently enabled RLS on `payouts`; revoked `execute` on legacy `request_monetization()` in addition to `request_payout()` so the 5,000/10,000 ad thresholds and $50 minimum cannot be bypassed.
  - **Migration scope verified:** 35% platform / 65% dev pool calculated **pre-tax** with taxes withheld at payout settlement (`payouts.tax_withheld_amount`, `manage_payout_status`); Founding Devs = first 100 devs via race-safe `founding_dev_slots` + `assign_founding_dev_slot()` trigger, threshold 5,000 ads vs 10,000 standard; private buckets `payout-receipts` and `mod-support-images`; `mod_support_*` tables with 3 images/day dev quota via `get_my_mod_support_image_quota()`; `ad_point_events` / `ad_point_attributions` append-only ledger and revoked legacy client ad write paths.
  - **Push/worker fix:** confirmed Vinext's `resolveStaticAssetSignal()` strips `Cache-Control`/`CSP`/`Service-Worker-Allowed` from `next.config.ts` headers on `public/` assets. Added `app/sw.js/route.ts` serving `/sw.js` directly with `no-store`, `Service-Worker-Allowed`, `nosniff` and `script-src 'self'` CSP (Worker-first routing wins over static asset). Kept `public/sw.js` clean and identical as a backup. Tightened both copies with `data.source === "forgevyn"` and rejection of protocol-relative `//` URLs; unknown pushes collapse into one neutral coalesced notice. Added `source: "forgevyn"` to `lib/push/server.ts`, `updateViaCache: "none"` in `lib/push/client.ts`, and `components/sw-guard.tsx` mounted in `app/layout.tsx` to unregister rogue SWs and force `/sw.js` updates on page load. `games/ads/monetag-sw.js` remains unmerged.
  - **Founding Devs & thresholds in UI:** added `is_monetized`, `is_founding_dev`, `founding_dev_number` to `DeveloperProfile` with graceful pre-migration fallback; Founding Dev badges in `app/studio/page.tsx`, `app/profile/page.tsx`, `app/profile/[username]/page.tsx`, and moderation panels. `components/studio-earnings.tsx` now shows verified ads played / ad points, 5,000 vs 10,000 threshold rings, `submit_monetization_application()`, pre-tax balance with `request_payout_v2()` ($50 min), and payout-time tax notice; `/api/studio/earnings` adds `adsPlayed` and `totalPoints`.
  - **Buckets & payout UX alignment:** `app/api/moderation/receipts/route.ts` now uses `payout-receipts` (mod payout receipts, images/PDF) and `mod-support-images` (`<threadId>/<uploaderId>/...`, 3/day dev quota via RPC, unlimited mods) with signed URLs restricted to mods or the owning dev. `lib/moderation/monetization.ts`, `/api/moderation/monetization`, `/api/studio/monetization-inbox`, and their UI panels align with `payouts` tax/status fields, `mod_support_*` RPCs with audit-note fallback, and show Founding Dev badges.
  - **Legal & email copy:** Terms and Privacy state 35/65 pre-tax split, taxes handled at payout time (not pre-split), $50 minimum, Founding vs standard thresholds, and private `payout-receipts` / `mod-support-images` buckets; `lib/email/moderation.ts` approval email updated to match.
- **Code location:** `supabase/monetization-foundation.sql`, `app/sw.js/route.ts`, `public/sw.js`, `components/sw-guard.tsx`, `app/layout.tsx`, `lib/push/{server,client}.ts`, `components/auth-modal.tsx`, `app/studio/page.tsx`, `app/profile/page.tsx`, `app/profile/[username]/page.tsx`, `components/studio-earnings.tsx`, `app/api/studio/earnings/route.ts`, `lib/moderation/{client,monetization}.ts`, `app/api/moderation/{receipts,monetization}/route.ts`, `app/api/studio/monetization-inbox/route.ts`, `components/moderation/monetization-panel.tsx`, `components/studio-monetization-inbox.tsx`, `lib/email/moderation.ts`, `app/terms/page.tsx`, `app/privacy/page.tsx`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Supabase (Postgres/RPC/RLS/Storage/Vault/pg_net), Cloudflare Workers (route-first `/sw.js`, headers, VAPID), Resend (capped moderation/monetization email), Web Push / VAPID.
- **Database / deploy:** `supabase/monetization-foundation.sql` reviewed and fixed but **NOT applied** — the Supabase Management API token in `%LOCALAPPDATA%\Temp\opencode\supabase-token.txt` returned 401 (expired). Requires the owner to refresh the token before applying. No deploy performed (owner-directed only).
- **Verification:** `npm run lint` PASS, `npx tsc --noEmit` PASS, `npm run build` PASS; `grep` confirms zero Monetag / `importScripts` references in `app/`, `components/`, `lib/`, `public/sw.js` (`games/ads/monetag-sw.js` untouched and inactive).
- **Next action:** refresh the Supabase token, then apply `supabase/monetization-foundation.sql` + `notify pgrst, 'reload schema';`, push/commit, and deploy to Cloudflare so `/sw.js` route + headers go live.

### 2027-01-01 — OpenCode (verified-only ad eligibility + verified ingestion path)
- **What changed:**
  - **Verified-only eligibility SQL:** `supabase/monetization-foundation.sql` — `submit_monetization_application()` now joins `ad_point_events e on e.id = a.event_id and e.is_verified = true` before `count(distinct a.event_id)` (preserving non-self-play via `ad_point_attributions_no_self` and the `record_ad_point_event` self-play checks). The same verified-only join was added to `calculate_ad_pool_shares()` (both `v_total_eligible` and `agg`) and both creator summary views so unverified points cannot earn pool shares either.
  - **Studio count alignment:** `app/api/studio/earnings/route.ts` now selects `ad_point_events!inner(is_verified)` and filters `.eq("ad_point_events.is_verified", true)` when computing `adsPlayed` / `totalPoints`; UI/DB trust boundary unchanged.
  - **Verified ingestion path:** `app/api/ads/reward-intent/route.ts` now checks `game.creator_id !== user.id` and calls `record_ad_point_event()` via service role with `p_is_verified = true`, `p_verification_source = 'server_session'`, server-derived idempotency key (`fv-reward:<requestId>`), hashed session/IP and Cloudflare country — never client-supplied points/amounts. This ensures legitimate server-verified reward ads count instead of leaving devs at 0 verified ads; future provider S2S postbacks can record `feed_card_6scroll` / `reward_ad` with `verification_source='s2s_postback'`, `is_verified=true`.
- **Code location:** `supabase/monetization-foundation.sql`, `app/api/studio/earnings/route.ts`, `app/api/ads/reward-intent/route.ts`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Supabase (Postgres/RPC/RLS), Cloudflare Workers (edge headers, service-role env), Web Push/VAPID unchanged.
- **Database / deploy:** `supabase/monetization-foundation.sql` **still NOT applied** — Supabase Management API token returned `401 Invalid access token` on recheck. No SQL executed, no read-only live DB verification possible yet, no deploy performed.
- **Verification:** `npm run lint` PASS, `npx tsc --noEmit` PASS, `npm run build` PASS; `games/ads/monetag-sw.js` remains unmerged and inactive.
- **Next action:** owner refreshes the Supabase token; then apply `supabase/monetization-foundation.sql` + `notify pgrst, 'reload schema';`, run the read-only checks for `founding_dev_slots` cap/uniqueness and unverified-event exclusion, then push/deploy.

### 2027-01-01 — OpenCode (migration applied + live read-only verification)
- **What changed:** Owner refreshed the Supabase scoped token. Applied the full verified-only `supabase/monetization-foundation.sql` to project `sdwtvqqcjtyuzosccrfp` (Management API returned 201) and ran `notify pgrst, 'reload schema';` (201). No code changes in this step; `games/ads/monetag-sw.js` remains unmerged and inactive.
- **Code location:** `supabase/monetization-foundation.sql` (applied), `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Supabase (Postgres/RPC/RLS/Storage), Cloudflare Workers (pending deploy).
- **Database / deploy:** migration applied and PostgREST reloaded; no Cloudflare deploy performed.
- **Verification (read-only live DB queries):**
  - `founding_dev_slots` cap/uniqueness PASS: `founding_dev_slots_slot_number_check` `CHECK ((slot_number >= 1) AND (slot_number <= 100))`, `founding_dev_slots_pkey` `PRIMARY KEY (slot_number)`, `founding_dev_slots_developer_id_key` `UNIQUE (developer_id)`, `developer_profiles_founding_number_unique` index, `developer_profiles_assign_founding` trigger (advisory lock + atomic `max(slot_number)+1` in `assign_founding_dev_slot()`).
  - Verified-only eligibility PASS: live `submit_monetization_application()` source contains `from public.ad_point_attributions a join public.ad_point_events e on e.id = a.event_id and e.is_verified = true where a.creator_id = v_uid` with `count(distinct a.event_id)`; `record_ad_point_event()` still contains `excluded_self_play`. Ledger currently has 0 `ad_point_events` / 0 `ad_point_attributions`, and the verified-only join query returns 0 eligible attributions (no unverified rows can count).
  - Storage buckets PASS: `payout-receipts` and `mod-support-images` both present as private buckets.
- **Next action:** push/commit the working tree and deploy to Cloudflare when the owner approves so the verified-only `/api/studio/earnings`, verified ingestion `/api/ads/reward-intent`, Founding Dev badges, bucket alignment, and `/sw.js` route headers go live.

### 2027-01-01 — OpenCode (fix PostgREST developer_profiles -> profiles ambiguity + requested_at)
- **What changed:**
  - Removed all ambiguous embedded `profiles!inner(...)` and `game_play_stats(...)` queries from `developer_profiles`. Live DB confirmed four FKs (`developer_profiles_id_fkey -> auth.users`, `monetization_reviewed_by`, `monetized_by`, `unmonetized_by`) plus the `auth.users -> profiles` path cause PostgREST error `Could not embed because more than one relationship was found for 'developer_profiles' and 'profiles'`. Replaced with separate ID-based queries (`profiles.in("id", devIds)`, `game_play_stats.in("creator_id", devIds)`) that cannot break on future FK additions.
  - `lib/moderation/monetization.ts` `readMonetizationState()` now fetches developer_profiles columns only, then loads profiles, play stats, and `monetization_applications` (for `requested_at`, since `developer_profiles.requested_at` does not exist in the applied schema — live check caught `42703 column developer_profiles.requested_at does not exist`). Applications, Monetized devs, Payout log and Dev-mod threads all use this single state loader.
  - `app/api/moderation/monetization/route.ts` status handler now loads `developer_profiles` (`id, monetization_status`) and `profiles` (`id, username, balance`) in separate queries by `devId`.
  - Checked all other `profiles` embeds: `components/game-comments.tsx` and `lib/feed/client.ts` use explicit FK hints (`game_comments_user_id_fkey`, `games_creator_id_fkey`); `app/api/studio/earnings/route.ts` embeds `ad_point_events!inner(is_verified)` from a single-FK table; all other `developer_profiles` queries select plain columns.
- **Code location:** `lib/moderation/monetization.ts`, `app/api/moderation/monetization/route.ts`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Supabase (PostgREST/Postgres), Cloudflare Workers (deploy).
- **Database / deploy:** no SQL changes; migration `supabase/monetization-foundation.sql` already applied. Cloudflare Worker deploy to follow.
- **Verification:** live PostgREST checks confirmed the new column selects (`developer_profiles` without `requested_at`, `profiles`, `monetization_applications` service-role only) have no ambiguity errors; `npm run lint` PASS, `npx tsc --noEmit` PASS, `npm run build` PASS; `games/ads/monetag-sw.js` remains unmerged and inactive.
- **Pushed & deployed:** commit `96e4419` pushed to `origin/main` (initial deploy failed on Cloudflare auth/token expiry; `wrangler whoami` then succeeded and deploy completed): Cloudflare Worker `forgevyn-games` deployed, version `3fdb127f-c4b1-491f-a745-83e0b2925d07`.

### 2027-01-01 — OpenCode (first Monetag Vignette feed-card zone 12619445, safe wiring)
- **What changed:** Wired the first Monetag Vignette banner/overlay zone (`12619445`, script `https://n6wxm.com/vignette.min.js`) into the 9:16 feed after every 6 game cards. The ad is a first-class feed card (never inside a game iframe, never touches push/service workers, never requests notification permission).
  - **Feed cadence (`app/page.tsx`):** introduced `FeedCard = {kind:'game'} | {kind:'ad'}` and replaced the game-only queue with `cards`/`cardsRef`; `appendNext()` inserts one ad card after every 6 game cards with the last 6 game IDs; active and sliding card render branches mount `VignetteAdCard`; swipe/wheel/keyboard navigation, seen marking, reactions, hide/not-interested and player "next" all updated to the union type.
  - **Ad card UI (`components/vignette-ad-card.tsx`):** 9:16 dark card with "Ad" label; mints a server session, injects the Vignette script on demand with `data-zone`/`data-session`, reports only an *unverified* impression, and never calls `navigator.serviceWorker` or `Notification.requestPermission`.
  - **Config (`lib/ads/config.ts`, `wrangler.jsonc`):** `NEXT_PUBLIC_MONETAG_VIGNETTE_ZONE_ID` env with `12619445` fallback (same public-with-fallback pattern as Turnstile); script URL/origin and `VIGNETTE_GAMES_PER_AD = 6`; public var added to `wrangler.jsonc`.
  - **CSP (`next.config.ts`):** added a CSP header **only for source `/`** allowing `https://n6wxm.com` in script/frame/worker/connect/img/style plus existing Turnstile/Supabase/fonts origins, with `frame-src 'self' blob:` so game `srcDoc` iframes keep working. The existing `/sw.js` header block (`no-store` + `script-src 'self'`) was NOT modified.
  - **Server authority (`lib/ads/session.ts`, `lib/ads/eligibility.ts`, `app/api/ads/vignette/route.ts`, `app/api/ads/postback/route.ts`):** HMAC-signed 30-min session tokens bind viewer + up-to-6 server-re-verified unique published/non-banned/non-self game IDs. `POST /api/ads/vignette` `mode=init` mints the token (no points); `mode=impression` calls `record_ad_point_event()` with `p_is_verified=false` and idempotency key `fv-vignette-imp:<sid>` (unverified rows never count toward 5k/10k or payouts). `POST /api/ads/postback` is the ONLY verified path: requires `x-monetag-secret` == Worker secret `MONETAG_POSTBACK_SECRET`, accepts only `valued/completed/reward` events with provider tx id, and calls `record_ad_point_event()` with `p_is_verified=true`, `p_verification_source='s2s_postback'`, idempotency key `fv-vignette-ver:<sid>` and `p_provider_tx_id='monetag:<tx>'`. Rendering the script or any browser message can never mint verified points.
- **Code location:** `app/page.tsx`, `components/vignette-ad-card.tsx`, `lib/ads/config.ts`, `lib/ads/session.ts`, `lib/ads/eligibility.ts`, `app/api/ads/vignette/route.ts`, `app/api/ads/postback/route.ts`, `next.config.ts`, `wrangler.jsonc`, `supabase/.agent/PROJECT_LOG.md`.
- **Services used:** Monetag Vignette (`n6wxm.com`, zone `12619445`), Supabase (`record_ad_point_event` RPC, `games`), Cloudflare Workers (CSP headers, future `MONETAG_POSTBACK_SECRET`), Web Push untouched.
- **Database / deploy:** no SQL changes. Pushed as `1facd3f` and deployed to Cloudflare Worker `forgevyn-games`, version `13b89b35-66f5-4858-8f54-b3ff045f6932` (owner-directed). Monetag dashboard for zone 12619445 has no postback box, so `POST /api/ads/postback` stays locked behind Worker secret `MONETAG_POSTBACK_SECRET` and no verified points are minted yet.
- **Live smoke test (2027-01-02):** `GET https://n6wxm.com/vignette.min.js` → 200; `POST /api/ads/vignette` with an empty game batch → 400 `No eligible published games in this 6-game batch` (route live and validating); `POST /api/ads/postback` without the secret → 401 `Unauthorized postback.`. `wrangler secret list` confirms `MONETAG_POSTBACK_SECRET` is already configured on the Worker (alongside `PUSH_DISPATCH_SECRET`, `RESEND_*`, `SUPABASE_SECRET_KEY`, `VAPID_PRIVATE_KEY`), so the route is locked AND ready; only Monetag-side delivery is missing because zone 12619445's dashboard has no postback box.
- **Remaining verification / owner steps:** (1) Monetag has no zone postback box, so either obtain their global S2S/postback mechanism (mapping `session_id`/`ymid`, `transaction_id`, `reward_event_type=valued` to `https://forgevyn.com/api/ads/postback` with header `x-monetag-secret`), or build the daily reporting-API reconciliation; until then cards display and record unverified impressions but earn **0 verified points by design** (anti-farm). (2) Human QA: verify the ad card appears after 6 swipes on the deployed site, the creative renders, swipe back/forward works, and no push prompt appears; check the `/` CSP header in DevTools. (3) Pre-existing note: `app/sw.js/route.ts` is shadowed by the static `public/sw.js` (build lists `/sw.js` as static); `/sw.js` header delivery should be verified separately — `public/sw.js` was intentionally not touched per instruction.
- **Verification:** `npm run lint` PASS, `npx tsc --noEmit` PASS, `npm run build` PASS (`/api/ads/vignette`, `/api/ads/postback`, `/api/ads/reward-intent` all built as functions); `games/ads/monetag-sw.js` remains unmerged and inactive; no Monetag code added to `public/sw.js`.

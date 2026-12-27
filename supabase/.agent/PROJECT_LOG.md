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
- **Studio** — developer gate + `MfaGate`, Game Library (title, category, hashtags, thumbnail upload/compression, publish/unpublish/delete, pending updates, previews), Analytics (plays, active minutes, likes, saves), Earnings (backend-only ledger, monetization gate 10k plays + 10k minutes, `settle_ad_revenue`), Dev Settings (profile, 5 GB quota, MCP tokens), Resources. Code: `app/studio/page.tsx`, `app/developer/register/page.tsx`, `app/developer/settings/page.tsx` (legacy redirect to `/studio`), `components/studio-{library,analytics,earnings,rules}.tsx`, `components/developer-settings-panel.tsx`, `components/developer-required-card.tsx`, `supabase/studio-library-earnings.sql`, `supabase/payout-request.sql`. Services: Supabase Postgres + Storage + Auth.
- **Play & ad-event tracking SQL (existing, paused for ads)** — `game_play_sessions`, `game_play_stats`, `ad_events`, `ad_revenue_ledger`, `record_game_play()`, `record_feed_ad_event()`, `record_ad_hook_event()`, `request_monetization()`, `settle_ad_revenue()` (exact `NUMERIC` 65% split). Code: `supabase/studio-library-earnings.sql`, `app/page.tsx` rewarded-ad host bridge. Service: Supabase Postgres.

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

### Layer 14 — Ads / Monetag (current state, PAUSED)

- Monetag zone service worker was merged into `public/sw.js` on 2026-12-25 and **unmerged on 2026-12-27** after it sent "LUXURY BONUS UNLOCKED" push-ad spam to ForgeVyn subscribers. The exact file is preserved at `games/ads/monetag-sw.js` for the future ad-card work, but must stay separate from `public/sw.js` unless the owner explicitly approves a merge.
- Rewarded-ad host bridge and `record_ad_hook_event()` exist in `app/page.tsx` / `supabase/studio-library-earnings.sql`, but **the 7th-card ad slot, country pricing, revenue split, and tax/payout system are NOT implemented**.
- Owner paused this work to assemble a multi-AI team and requested **no ad SQL be written or run** until a higher model drafts it and the owner reviews it. See README and owner's notes for the agreed strategy (35% platform / 65% playtime-weighted creator pool, 10s minimum active play, no payout for zero total playtime, manual payouts at start, $50 minimum, Pakistan FBR rules with per-country tax overrides).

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

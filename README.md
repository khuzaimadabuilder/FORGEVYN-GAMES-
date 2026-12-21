This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Notifications

ForgeVyn has a logged-in notification inbox at `/notifications` and a bell in the site header.

- Moderation warnings always create an in-app notification for the game developer and also email the account email when Resend is configured.
- Game bans go through `/api/moderation/ban`; the developer receives the same in-app notification plus an account email when Resend is configured.
- Likes and comments create web notifications only — never email.
- The notification tables are write-locked; clients can only read and mark their own notifications read.
- Like/comment notifications are created by database triggers, and future features can use the same notification table.

SQL: `supabase/notifications.sql` (already included in `supabase/schema.sql`).

Email warnings need these Cloudflare Worker secrets:

```bash
wrangler secret put RESEND_API_KEY --name forgevyn-games
wrangler secret put RESEND_FROM_EMAIL --name forgevyn-games
```

The email recipient is the address the developer used to create their Supabase account, read through the moderator-only `get_moderator_target_email()` RPC.

## Thumbnail storage

Thumbnails are stored in the `game-thumbnails` Supabase Storage bucket. New uploads are compressed in the browser to WebP (max 1280×720) before upload, and the compressed byte count is recorded in `games.asset_bytes` so it counts toward the developer’s 5 GB game storage quota.

Existing thumbnails can be migrated with:

```bash
$env:SUPABASE_SECRET_KEY = "<Supabase secret key>"
node scripts/compress-existing-thumbnails.mjs
```

## Brand assets

The ForgeVyn mark is ForgeVyn green (`#22c55e`) on the dark app background (`#060913`). All web, PWA, Apple, Android, desktop, social-preview and future native-app icons come from `public/brand/`. See `public/brand/README.md` for the exact asset to use on each platform. Regenerate them with `node scripts/generate-brand.mjs`.

## Remote MCP server

ForgeVyn exposes a stateless JSON-RPC 2.0 MCP endpoint at:

```text
https://forgevyn.com/api/mcp
```

Developers generate personal tokens from **Studio → Dev Settings → Remote MCP access**. Only a SHA-256 hash of each token is stored in `public.mcp_tokens`.

The endpoint accepts:

```http
POST /api/mcp
Authorization: Bearer fv_live_...
Content-Type: application/json
```

Tools:

- `list_games` — lists the developer’s own games with `id`, `title`, `status`, `version`, `storageBytes`, `updatedAt`, `hasPendingUpdate` and `pendingVersion`; use it to find a `gameId` before `update_game`.
- `get_forgevyn_spec` — 9:16 rules, starter templates, the inline `ForgeVynMini` engine API/code, host ad hooks, remaining storage quota.
- `get_template` — returns one complete self-contained 9:16 starter HTML document with the engine inlined. Slugs: `lane-runner`, `tap-arcade`, `shooter-catcher`, `quick-puzzle`.
- `deploy_game` — validates a self-contained 9:16 HTML bundle, uploads it to Supabase Storage (`game-bundles`), inserts a **draft** row into `public.games`, returns `{ gameId, feedUrl, remainingBytes }`.
- `get_game` — returns a game’s live HTML plus `pendingCode` and pending metadata when an AI update is waiting.
- `update_game` — saves code/metadata changes as a **pending update** (one per game, newest replaces), validates the bundle, ownership, banned state and the 5 GB quota, and does not upload to Storage until the update is published. Thumbnails still apply immediately. Banned games are locked.

### Pending updates

AI changes from `update_game` are staged in `public.game_pending_updates` instead of overwriting the live game. Apply `supabase/pending-updates.sql` in the Supabase SQL editor to create the table, RLS and RPCs.

- The game’s creator can read their own pending row; only security-definer RPCs (and the MCP server with the service-role key) write it.
- Studio → Game Library shows a **Pending update vN** badge with **Preview update**, **Publish update** and **Discard** actions; drafts also get **Apply update**.
- `library_publish_update(game_id)` copies the pending code and metadata live, bumps the version, reconciles storage and deletes the pending row. Publishing from Studio first uploads the bundle to `game-bundles` and restores the old bundle if the RPC fails.
- `library_apply_draft_update(game_id)` only works on drafts and keeps the game unpublished.
- `library_discard_update(game_id)` deletes the pending row without touching the live game.

### Starter templates

The shared engine and four playable starters are defined in `lib/mcp/mini-engine.ts` and `lib/mcp/starter-templates.ts`. The same code is served at:

```text
/templates                       # gallery with live 9:16 previews
/templates/lane-runner           # one-touch lane dodger
/templates/tap-arcade            # tap-to-flap arcade
/templates/shooter-catcher       # vertical auto-fire shooter/catcher
/templates/quick-puzzle          # quick tap-grid reaction challenge
/templates/forgevyn-mini-engine.js
```

Every starter is a single self-contained HTML file with no external scripts. `get_template` returns the identical HTML, already containing the inlined `ForgeVynMini` engine, so deployed games stay within the existing self-contained bundle validation.

Studio has three main tabs plus a Resources menu:

- **Game Library** — rename titles, upload/remove thumbnails, publish/unpublish, delete; pending AI updates show a **Pending update vN** badge with preview, publish, discard and (for drafts) apply actions; banned games are locked.
- **Earnings** — plays, active play time, the 10,000-plays + 10,000-minutes monetization gate, and the backend-only revenue ledger.
- **Dev Settings** — developer profile, 5 GB storage quota and MCP tokens.
- **Resources** → **Starters** and **Rules** — the four playable 9:16 templates, the inlined mini engine, and the full rulebook returned by MCP `get_forgevyn_spec`.

Game reports include **Fake / Clickbait Thumbnail**. Feed ads appear every six games and reward hooks are attributed to the game that requested them. Revenue is calculated only in Supabase SQL/RPC with `NUMERIC` math; clients cannot write balances or payouts.

### Personalized Discovery Feed (FYP)

The selector lives in `lib/feed/fyp.ts` and runs both in the browser and server-side via `POST /api/feed/select`. The old static "rank once and render an array" approach is gone.

- **Unseen-first with controlled catalog mix**: on every load, refresh, swipe, scroll or ArrowDown the eligible games are partitioned into UNSEEN (not in persistent `feed_history` / localStorage AND not in this session's seen set) and SEEN/REPEAT. New uploads get ~75% of slots while both pools exist; every 4th slot is reserved for a high-hold/replay/taste-matched older game (one final mix slot is allowed when a small fresh batch drains). Once unseen is empty the feed rotates the seen pool continuously by least-recently-seen + quality/taste + jitter. A sliding 8-card `recentShownIds` cooldown skips recently shown games whenever alternatives exist.
- **Eligibility**: published, non-banned, strict 9:16, and filtered out at severe clickbait/spam/report thresholds. No title is ever special-cased or pinned.
- **New games surface immediately, without an anti-bubble lock**: freshness + cold-start boosts are hard-capped (freshness+cold-start ≤ 3.0) and a discovery slot fires every 3rd unseen pick, so new creators get a launch boost but established high-hold games still appear in the stream.
- **Scoring**: saturating (`1 - e^-x`) plays/hold time, replay and smoothed like/save/completion rates, 14-day-decayed taste affinity for templates/hashtags/creators, country affinity, report penalties, anti-clump (no 3 identical templates in a row) and seeded Gumbel jitter for varied-but-deterministic refresh orders.
- **Signals collected** via `record_feed_event()`: dwell impressions, short-view skips, opens, play time, completions, likes/saves/comments/shares, reports, "Not interested" and "Hide creator" (with country/locale/device/session/seed). Logged-out viewers get local personalization in `forgevyn:feed-signals:v1`.
- **Server checkpoint**: on load/refresh the page sends the viewer identity plus persistent and session seen ids to `/api/feed/select`, which returns the chosen slot, its `poolSource` (`unseen_fresh`, `unseen_ranked`, `catalog_mix_older`, `seen_fallback`) and debug counts. Between checkpoints the same selector runs locally per scroll.
- **Debug**: append `?fypDebug=1` to show live `published / eligible / unseen / seen`, mix cadence, `cooldownSkipped` and the last pick's `poolSource`; decisions are also logged with `console.debug("[FYP]", …)` in development.
- **Single active card**: the feed mounts exactly one 9:16 stage card at a time (no overlapping duplicates, icons or titles). Swipe up/down, `ArrowDown`/`ArrowUp` or wheel move one card at a time; pull down from the very top of the first card (or wheel overscroll on desktop) refreshes. Refresh keeps the current card mounted until the new pick is ready, so there is no "No games yet" flash. Once all games are seen, the feed keeps producing cards from the seen pool (never a dead end).

Apply `supabase/discovery-feed.sql` **and** `supabase/feed-algorithm.sql` in the Supabase SQL editor before deploying so `feed_candidates(p_country, p_locale)`, `viewer_feed_signals()`, `record_feed_event()` and `record_feed_view()` exist. The client degrades gracefully to the old RPCs, a published-games query and local-only signals if the migration is not applied.

### Profiles, Clicks and encrypted chat

- `/profile` edits `display_name`, `username`, `bio` and the avatar. Profile pictures are center-cropped, resized to 512×512 and encoded as WebP/JPEG **in the browser** before upload to the public `avatars` bucket.
- `/profile/[username]` is the public profile. The button reads **Click**, **Clicked** or **Click Back** from `social_state()`; counts come from the same RPC. A compact version appears on feed cards.
- `/settings` manages Public/Private account privacy and blocked users. A private account only accepts clicks from people it clicked first; blocking removes existing clicks and prevents chat.
- Direct chat: players who clicked each other can message immediately. Otherwise message requests apply according to the target's privacy and **Message requests** setting (private accounts always require a request from people they haven't clicked). `/messages` lists chats and requests, and `/messages/[id]` shows the thread with live messages and typing indicators.
- Messages are encrypted with AES-GCM in the browser using a shared ECDH key. Keys are created automatically in the background on first use: the public key lives in a public table for key exchange, while the private key is stored owner-only and imported on every session. There is no passphrase or setup screen.
- Game hashtags power discovery. Developers can set them in Studio → Game Library or with the `hashtags` argument on MCP `deploy_game` / `update_game`.
- Navigation is an icon rail on desktop (Feed, Search, Messages, Studio, Profile, Settings) and an icon bar on mobile. The feed shows one 9:16 game at a time with swipe scrolling and ArrowUp/ArrowDown navigation; `/search` has All / Accounts / Games tabs.

Apply `supabase/social-profile-chat.sql`, `supabase/chat-instant-keys.sql`, `supabase/privacy-blocks.sql`, `supabase/chat-auto-conversations.sql`, `supabase/social-chat-polish.sql`, `supabase/chat-requests.sql` and `supabase/chat-polish.sql` in the Supabase SQL editor to add these tables, RPCs and storage policies.

Server environment required for deploy/update and user bans (never commit secrets):

```text
SUPABASE_SERVICE_ROLE_KEY=...   # or SUPABASE_SECRET_KEY
RESEND_API_KEY=...              # optional: best-effort warning emails
RESEND_FROM_EMAIL=...           # optional
```

For Cloudflare Workers:

```bash
wrangler secret put SUPABASE_SERVICE_ROLE_KEY --name forgevyn-games
```

### Safety, rate limits and reports

Run `supabase/safety-batch.sql` in the Supabase SQL editor (it is also appended to `supabase/schema.sql`). It adds server-enforced rate limits and report tables; the client UI is only a front end for these database rules.

- Limits: clicks 30/10min + 200/day, messages 30/min + 500/day, message requests 5/hour + 20/day, reports 5/hour + 20/day. Accounts under 24 hours old get half the daily allowance. Old rows can be cleared with `select public.cleanup_rate_limits();`.
- `user_reports` and `message_reports` let players report accounts or a single chat message. Moderators see them in `/moderation` under the Users and Messages tabs alongside the existing Games queue; all warn/ban/delete/status actions are server-authoritative and audited in `moderation_actions`.
- Message reports include the decrypted text the reporter saw, because chat is end-to-end encrypted. Only the normalized SHA-256 hash of first-request text is stored server-side for spam detection.
- Account bans call `auth.admin.updateUserById` in a server route with a long `ban_duration`; the service key never reaches the browser.

### Game progress and leaderboards

Run `supabase/game-progress-chat.sql` (also appended to `supabase/schema.sql`). It adds `game_scores` with a public read policy and the raises-only `submit_game_score()` RPC, plus the chat settings/message-action tables below.

- The host injects a localStorage shim into every game (including URL-hosted games, fetched through `/api/game/source` and rendered inline). Every `STORAGE_SET`/`REMOVE`/`CLEAR` is persisted per game and user, debounced, and flushed on unmount; signed-out progress lives in device localStorage and is merged (never downgraded) on sign-in.
- Games must call the engine's `score.commitHigh()` on every new best and send `{score, highScore}` with `GAME_OVER`. Gravity Garden restores `loadSave()` so unlocked levels, stars, moves and pollen survive reloads.
- `/game` shows a **Scores** drawer with the top ten rows, refreshed after each submitted score.

### Chat settings and message actions

The same migration adds `conversation_participants.pinned_at/muted_at`, `messages.edited_at/reply_to_id`, `message_hides`, `message_pins`, and security-definer RPCs for pin/mute/hide/unhide/delete-for-me. Muted chats never badge; pinned chats and messages sort to the top. Desktop menus appear on hover, mobile opens the same menu via long-press (no permanent dots, no native context menu or text selection).

Reply quotes are stored as `reply_to_id`; Edit, Forward and Copy decrypt in the browser and re-encrypt for the destination using ECDH. Only ciphertext reaches Supabase. "Delete from me" hides a bubble locally for one user; "Take it back" deletes it for everyone. Pending message requests create an in-app `message_request` notification (no email) via a deferred trigger, linked to `/messages/<conversationId>`.

### Read receipts and active sessions

Run `supabase/read-receipts-sessions.sql` (also appended to `supabase/schema.sql`).

- Read receipts are on by default. Turning them off is mutual: `peer_last_seen()` returns null unless both participants have receipts enabled, so neither side ever sees a read time. `last_read_at` still powers unread counts; `last_seen_at` is the receipt timestamp and is only written when receipts are on. The thread refreshes the peer's seen time on new messages and every 15 seconds while visible.
- Active sessions come from `/api/account/sessions`, which verifies the caller's token and reads only that user's rows via the security-definer `my_active_sessions()` RPC (`auth.sessions` is never exposed). Settings lists device/browser, last active, and marks the current device; "Sign out other devices" uses `signOut({ scope: 'others' })`. The admin SDK in this repo has no session-revoke API, so per-row revoke is not offered.

### Two-factor authentication and sign-in lockout

Run `supabase/mfa-lockout.sql` (also appended to `supabase/schema.sql`) for the lockout table. MFA itself uses Supabase's built-in TOTP support (already enabled in the dashboard).

- Settings → Security manages TOTP enrollment (QR + secret + 6-digit verification), lists verified factors and removes them behind a custom confirm dialog.
- Sign-in goes through `POST /api/auth/sign-in`, which hashes the email (SHA-256), counts failures in the last 15 minutes (10 max), and returns a generic error that never reveals whether an email exists. Passwords are only forwarded to Supabase and never stored. `login_attempts` has RLS with no client policies (service role only).
- When a session has a verified factor but is only aal1, a blocking code step appears before the app can be used. Moderators and developers must have MFA: `/moderation` and `/studio` show a "Protect your account" card without a factor, and server moderation routes reject aal1 tokens.

### Categories, email preferences and developer analytics

Run `supabase/categories-email-analytics.sql` (also appended to `supabase/schema.sql`).

- **Categories**: `games.category` (arcade, action, puzzle, runner, shooter, casual, strategy, other). Editable in Studio → Game Library, accepted by MCP `deploy_game`/`update_game` (updates apply immediately like thumbnails), shown as Search filter chips, and weighted as a taste signal in the discovery ranking. The shared list lives in `lib/games/categories.ts`.
- **Email preferences**: `profiles.email_moderation_notices` and `profiles.email_ban_notices` (both default on) are toggled in Settings → Messaging. Every Resend email path (moderation warn, ban and user-report actions) checks the recipient's preference first; in-app notifications are always sent.
- **Analytics**: Studio → Analytics shows per-game plays, active minutes, likes and saves from `game_play_stats` and `games`, with totals, loading/empty/error states.

### Web push notifications

Run `supabase/web-push.sql` (also appended to `supabase/schema.sql`).

- `push_subscriptions` stores each device (owner-only RLS). Settings → Messaging has the enable/disable toggle (`Notification.requestPermission` + `pushManager.subscribe` with the VAPID public key) and a local test notification.
- `public/sw.js` handles `push` and `notificationclick` (opens the relevant chat, game or notification page).
- `POST /api/push/send` encrypts and delivers pushes (VAPID ES256 JWT + RFC 8291 aes128gcm, all with Web Crypto) for `message_request`, `message_accepted`, `game_like` and `moderation_warning` notifications, deleting endpoints that return 404/410. A signed-in user can call it to test their own device.
- Server env: `VAPID_PRIVATE_KEY` (Cloudflare secret), `PUSH_DISPATCH_SECRET` (header shared with the database webhook). Public key/subject live in `lib/push/config.ts`.
- To deliver while the app is closed, configure a Supabase Database Webhook: table `public.notifications`, event INSERT, URL `https://forgevyn.com/api/push/send`, header `x-push-secret: <PUSH_DISPATCH_SECRET>`.
- **New direct messages** (`supabase/push-messages.sql`): a pg_net trigger on `messages` INSERT posts `{kind:'new_message', conversationId, senderId, recipientIds, preview}` (preview is only `@username`, never message text). The route sends "New message" / "@sender sent you a message" to each recipient's devices, skipping the sender, pending requests, anyone with `profiles.push_message_notifications` off, and anyone active in the last 60 seconds. Expired endpoints are deleted.
- One-time setup for the message trigger: `select vault.create_secret('<PUSH_DISPATCH_SECRET>', 'push_dispatch_secret');` and ensure the `pg_net` extension is enabled. The trigger silently does nothing if either is missing, and a push failure never blocks sending a message.

Database setup is idempotent:

```bash
supabase db query --file supabase/mcp.sql --remote=sdwtvqqcjtyuzosccrfp --yes
```

Incoming game code is validated statically and is **never executed on the server**. In the feed it renders inside a strict `sandbox="allow-scripts"` 9:16 iframe and can only signal the host with `REQUEST_AD`, `GAME_OVER` and `PLAY_TIME_PING` `postMessage` events.

### Gemini / Connected Apps

Gemini does not accept pasted bearer tokens. It requires standard OAuth, so the server also exposes:

```text
https://forgevyn.com/.well-known/oauth-authorization-server
https://forgevyn.com/.well-known/oauth-protected-resource
https://forgevyn.com/oauth/authorize
https://forgevyn.com/api/oauth/register
https://forgevyn.com/api/oauth/token
https://forgevyn.com/api/oauth/revoke
```

For Gemini Developer Mode:

1. Open **Developer Mode → Connected apps → Connect to an MCP server**.
2. Enter only the MCP server URL:

   ```text
   https://forgevyn.com/api/mcp
   ```

3. Leave **Client ID** and **Client secret** empty — Gemini uses dynamic client registration.
4. Continue. Gemini discovers the OAuth metadata, opens the ForgeVyn sign-in page, asks for consent, then returns to Gemini.

The OAuth flow uses PKCE `S256`, supports refresh tokens and issues tokens scoped to `mcp.read` and `mcp.deploy`. Personal MCP tokens still work for OpenCode, Cursor, Claude and other MCP clients.

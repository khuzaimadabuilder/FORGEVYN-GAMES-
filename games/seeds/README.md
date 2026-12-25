# Local seed game sources

These files are local copies of games created through the ForgeVyn MCP server (`deploy_game`). They are **source copies only** — Next.js does not serve this folder. The live playable bundles are stored in the Supabase Storage bucket `game-bundles` and referenced by rows in `public.games`.

- `batch-1/` — Neon Runner, Orbit Tap, Memory Grid: SVG thumbnails and compressed WebP versions produced by `scripts/compress-existing-thumbnails.mjs`.
- `batch-2/` — Gravity Garden, Vault Ghost, Space Salvage: self-contained 9:16 HTML games (with inlined `ForgeVynMini`) and their SVG thumbnails.

The one test game (`Neon Drift`) that is served as a site asset lives in `public/games/` because `supabase/test-game.sql` points at `https://forgevyn.com/games/neon-drift.html`.

To upload or revise a seed game, use MCP `deploy_game` / `update_game` on `https://forgevyn.com/api/mcp`, then publish pending updates in **Studio → Game Library**.

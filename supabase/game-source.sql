-- ============================================================================
-- Readable source snapshot for URL-hosted games
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- game_code can be a URL. source_code keeps the actual HTML so MCP clients
-- (ChatGPT, Gemini, etc.) can read and upgrade the game through get_game.
-- ============================================================================

alter table public.games
  add column if not exists source_code text;

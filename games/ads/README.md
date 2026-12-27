# Monetag ad assets (not active yet)

`monetag-sw.js` is the exact service worker supplied by Monetag (`domain: 5gvci.com`, `zoneId: 12546312`). It is stored here as a reference asset for the future 7th-card ad integration and is **not loaded by the site**.

ForgeVyn's live service worker is `public/sw.js` and handles only ForgeVyn push notifications. Do not copy or `importScripts` this file into `public/sw.js` unless the owner explicitly approves it: in the past, merging it caused Monetag to send "LUXURY BONUS UNLOCKED" push ads to everyone who allowed ForgeVyn notifications.

When ad cards are implemented, decide deliberately how this worker should be served (for example its own path/scope) and how it coexists with ForgeVyn push.

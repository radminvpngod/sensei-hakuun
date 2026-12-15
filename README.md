# Sensei Hakuun 白雲

A ghost-koi sensei for your Windows desktop, plus a walkable zen garden.

- `web/` — the UI the app downloads on start (overlay, launcher, pairing, phone remote). Bump `web/manifest.json` → `version` to push an update to every install.
- `app/` — the small Electron shell (windows, tray, hotkeys, game scanning, phone-remote server, mouse control).

Hotkeys: `Ctrl+Shift+Space` launcher · `Ctrl+Alt+Space` talk · `Ctrl+Alt+K` the Scroll · `Ctrl+Shift+H` hide/show Sensei · `Ctrl+Shift+G` garden.

Sensei's mind (v79): `web/agent.js` plans tool calls through claude.ai, `web/mind.js` runs them (windows, volume, timers, memory, screen, stats, wake word, the Scroll), `web/wake.js` is the "Hey Sensei" listener. The shell only restarts when `core.js` changes, so ship any `mind.js` change with a `core.js` change (bump `MIND_REV`).

---
"acture-e2e-playwright": minor
---

The Playwright fixture now starts browsers muted: headless removes the window, not the sound, so an app with media (a player, an instrument, speech) used to play out loud during every run. Chromium gets `--mute-audio`, Firefox a volume preference, and every engine (WebKit has no launch-level mute) a page-level init script that mutes `<audio>`/`<video>`, live Web Audio output and speech synthesis while the page still reads and writes its own `muted` value and still gets `volumechange`. Offline audio rendering is untouched. Set `use: { quiet: false }` to hear a run. The pieces are exported as `quietMediaInitScript` and `quietLaunchOptions` for scripts that call `browserType.launch()` directly.

---
"acture-hotkeys": minor
---

`bindHotkeys` gains `characterKeyShortcuts` (a boolean, or a function read at every key press): the WCAG 2.1.4 one-switch to turn off single-character shortcuts (`"g i"`, `"?"`) while shortcuts with Ctrl/Alt/Meta/`$mod` and keys like `Escape` keep working. Default is on, so nothing changes for existing callers. `isCharacterKeyBinding(token)` is exported to tell which bindings the switch covers.

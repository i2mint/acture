---
"acture": minor
---

`acture/selection`: actions declare a `scope` (`each`, `set` or `one`). `actionsFor(actions, items, params)` derives the row menu and the selection bar from one list (a `one` action is left out for two or more items; counts "12 of 15"; disabled with the reason at 0), the command of a `one` action answers `only_one` for several items, and `missingBatchForms(actions)` returns the actions with no scope, so a test can fail on a single-item action nobody decided a batch form for.

---
"acture": minor
---

`acture/selection`: actions declare a `scope` (`each`, `set` or `one`). `actionsFor(actions, items, paramsById?)` derives the row menu and the selection bar from one list (a `one` action is left out for two or more items; counts "12 of 15"; disabled with the reason at 0), a `one` action given several items acts on none of them (`planSelection` refuses them all; its command answers `only_one`), and `missingBatchForms(actions)` returns the actions with no scope, so a test can fail on a single-item action nobody decided a batch form for.

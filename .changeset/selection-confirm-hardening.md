---
"acture": minor
---

`acture/selection`: a `confirm` dialog no longer races a second selection action. The lock is held from the plan through the answer (a second dispatch answers `busy`, and `afterRun` still runs after the lock is released). `confirm` now receives `targets`, the items that will be acted on, so a dialog can list them. The default policy sets `typeToConfirm` for what cannot be undone (`reversal: 'none'`) on more than 10 items, and `createConfirmPolicy({ typeToConfirmAbove })` makes the number an option; `defaultConfirmPolicy` is `createConfirmPolicy()`.

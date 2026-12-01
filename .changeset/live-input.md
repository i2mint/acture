---
"acture-live": minor
"acture-live-keywords": minor
---

New: live input streams to commands. `acture-live` routes detections from any live stream (`{ source, label, score, t, values? }`) to registry commands through JSON bindings, a sparse user override map with per-word tuning, and a stabilising gate (threshold, hysteresis, dwell, cooldown, grace, cross-source dedup). `acture-live-keywords` is the first source: spoken keywords with a swappable engine (default: the browser's Web Speech recogniser, on-device where available) and ready-made play / pause / next / previous bindings.

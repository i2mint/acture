---
name: acture-live
description: Build a live-input consumer surface in a target project — spoken keywords, hand/body/face gestures, or musical (MIDI) events that trigger registry commands — or work ON the `acture-live` / `acture-live-keywords` packages. Covers the stream-agnostic pipeline (source → detector → event {source, label, score, t, values} → gate → binding → dispatch), the JSON binding record, the stabilising gate (threshold, hysteresis, dwell, cooldown, grace, cross-source dedup), the end-user override map and per-word tuning, the clutch via when-clauses, the keyword engine seam (Web Speech default, low-energy KWS model as a replacement), and the agent-written vs package paths. Triggers on "voice commands", "voice navigation", "say next to skip", "hands-free", "keyword spotting", "wake word", "gesture to command", "gesture control", "MIDI learn", "map detections to commands", "live input", "acture-live".
---

# acture live — live input streams as a consumer surface

A spoken word, a gesture or a played note is **another trigger for a registry command**, exactly like a key press. This surface is a projection of the registry, not a parallel system.

> **Load `acture-consumer-integration` first** (the dev-tool-first rule and the hand-write vs install choice). This skill covers the live-input specifics.

## The pipeline, and who owns what

```
source ──► detector ──► LiveEvent { source, label, score, t, values? } ──► gate ──► binding ──► registry.dispatch
```

| Stage | Owner | Notes |
|---|---|---|
| source + detector | a plugin (`acture-live-keywords`), the app's own detector via `pushSource`, or hand-written | modality-specific; emits the one event shape |
| gate | `acture-live` (`createLiveMapper`) | one gate for all modalities, state per (binding, label, source); event time only (one `performance.now()` clock), so traces replay |
| bindings | the app (data), the user (sparse `UserLiveMap`) | `{ on, source?, command, params?, paramsFrom?, minScore?, releaseScore?, holdMs?, cooldownMs?, graceMs? }` |
| dispatch | `acture-live` (`bindLive`) → `registry.dispatch(id, params, ctx)` | the command's `when`, schema and tier (`tiers`, default stable) still apply |

Sources are named: `bindLive(registry, { sources: { voice: keywordSource(), hand: hand.source } })`; each is told only the labels it can trigger. `session.setUserMap(map)` applies a user edit and restarts sources whose vocabulary changed.

## Decisions to surface

1. **Agent-written vs package** (per `acture-consumer-integration`). Hand-written path: `docs/hand-written-live.md` (the gate is about 40 lines). Package path: `acture-live` (+ `acture-live-keywords` for voice).
2. **The keyword engine** (the tool choice is the user's). Default `webSpeechEngine()`: no dependency, browser recogniser, on-device where `processLocally` is available (`local: 'prefer' | 'require' | 'any'`). Lowest energy: a small streaming KWS model in WASM behind a VAD gate, passed as `engine:`. Research: `docs/research/live/research-1-browser-kws.md`.
3. **False-trigger policy.** Without a wake word every word of ordinary speech (and of the app's own audio) can trigger. Choose: uncommon trigger words, per-word `minScore` via `userMap.tuning`, or a clutch (a wake-word command that sets `armed` in state; risky commands get `when: 'armed'`).

## Rules

- **Bindings are data.** No conditions in a binding (hard-don't #1); availability is the command's `when`.
- **Thresholds live in the gate, not in detectors.** A detector reports scores; the gate decides.
- **Stamp events with capture time**, in one clock (`performance.now()`), and never read the wall clock in the gate. A frame-wise classifier needs `graceMs` of at least twice its frame interval.
- **The user map is untrusted input** (it comes from storage): `bindLive` sanitizes it; keep it that way.
- **Feedback is part of the surface.** Use `onEvent` for a "heard: next" indicator and `onStatus` (keywords) for listening state; users repeat commands they cannot see were heard.
- **Keep a non-live path** to every command (palette, hotkeys, buttons).
- **Privacy.** Only events leave a detector; never persist raw audio or frames by default.
- **Foreground only on mobile.** Pause on hidden, resume on visible; keep the screen awake during a session.

## Working ON the packages

- `acture-live` stays modality-free: no DOM, no audio, no models. New stabiliser settings go into `GateOptions` with a default that keeps current behaviour.
- New modalities are new plugin packages (or `pushSource` in the app) emitting `LiveEvent`s; a plugin earns a package when a second app needs the same detector.
- First addition candidates, by evidence: a sequence operator ("A then B within T", for wake word then command), value mapping for continuous params (deadzone, curve, one-euro smoothing, rate limit), a low-energy KWS engine, an enrollment flow for user-defined words. Research: `docs/research/live/`.

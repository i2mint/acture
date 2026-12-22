# acture-live

> **acture is a development tool first.** This package is an *optional accelerator*: an agent can hand-write this integration into your project instead, with no `acture-*` dependency. See [`docs/positioning.md`](../../docs/positioning.md). The agent-written equivalent is [`docs/hand-written-live.md`](../../docs/hand-written-live.md).

Say "next" and the player skips; hold up an open palm and it pauses; play a chord and the loop starts. `acture-live` routes detections from any live stream (spoken keywords, hand, body or face gestures, MIDI or musical events) to your [acture](https://npm.im/acture) commands, through a plain-JSON mapping that a developer writes and an end user can later edit.

```
source ──► detector ──► { source, label, score, t, values? } ──► gate ──► binding ──► registry.dispatch
```

The package owns only what every modality shares: the event shape, the mapping, the stabilising gate and the dispatch. Detectors live elsewhere: [`acture-live-keywords`](../live-keywords) for spoken keywords, or your own code through `pushSource`.

## Install

```sh
pnpm add acture-live          # plus a source, e.g. acture-live-keywords
```

## Use

```ts
import { bindLive } from 'acture-live';
import { keywordSource, transportBindings } from 'acture-live-keywords';

const session = bindLive(registry, {
  sources: { voice: keywordSource() },
  bindings: transportBindings({
    play: 'player.play', pause: 'player.pause',
    next: 'player.next', previous: 'player.previous',
  }),
});
await session.ready;   // microphone granted, recogniser listening
// later
session.stop();
```

Bindings are data:

```ts
const bindings = [
  { on: ['next', 'skip'], command: 'player.next' },
  { on: 'open_palm', source: 'hand', command: 'player.pause', minScore: 0.8, releaseScore: 0.6, holdMs: 300, graceMs: 500 },
  { on: 'clap', source: 'onsets', command: 'player.volumeUp', paramsFrom: { level: 'loudness' } },  // your onset detector pushes values.loudness
];
```

Detectors that report the same occurrence twice (an interim, then a more confident final result) give both the same `id`; the gate fires at most once per id. Sources are named by their key in `sources`; a binding with `source` listens to that source only, and each source is told only the labels it can trigger. `paramsFrom` reads `event.values` (or `$score`, `$t`, `$label`, `$source`) once, when the binding fires.

## Any detector you already have: `pushSource`

```ts
import { bindLive, pushSource } from 'acture-live';

const hand = pushSource();
bindLive(registry, { sources: { hand: hand.source }, bindings });
myGestureClassifier.onFrame((g) => hand.push({ label: g.name, score: g.confidence, t: g.capturedAt }));
```

## The gate (stabilisation)

Per binding, label and source, edge-triggered, using event time only (so a recorded trace replays to the same decisions). All sources stamp `t` in one clock, `performance.now()`:

| Setting | Default | Meaning |
|---|---|---|
| `minScore` | 0.5 | score at which the label counts as present |
| `releaseScore` | = `minScore` | score below which it is released; lower it for hysteresis (Schmitt trigger) |
| `holdMs` | 0 | dwell: presence needed before firing (gestures: try 200 to 300) |
| `cooldownMs` | 1000 | refractory period after firing |
| `graceMs` | 300 | no supporting event for this long releases the label (tracking loss; one-shot detectors). A frame-wise classifier needs at least twice its frame interval |

A binding fires once per presence. Live input dispatches only `stable` commands unless you pass `tiers`. Across bindings and sources, the same command cannot fire twice within `dedupMs` (default 500), so "next" said while swiping dispatches once. Set defaults for all bindings with `bindLive(registry, { gate: { minScore: 0.7 } })`.

## End-user editing and tuning: `userMap`

A sparse, JSON-serialisable layer over your bindings, with the same verbs as `acture-hotkeys`' keymap:

```ts
bindLive(registry, {
  sources, bindings,
  userMap: {
    version: 1,
    overrides: {
      'player.next': { kind: 'add', triggers: [{ on: 'onward' }] },
      'player.previous': { kind: 'remove' },
    },
    tuning: [{ label: 'pause', minScore: 0.85 }],   // "pause" fires too easily for this user
  },
});
// a settings panel saved a new map:
await session.setUserMap(newMap);   // sources whose words changed restart with the new vocabulary
```

A user trigger inherits the developer binding's `source`, `params` and gate settings unless it restates them. The map usually comes from storage, so `bindLive` checks it (`sanitizeUserMap`): bad entries are skipped and reported to `onError`, never thrown.

`detectConflicts(resolveBindings(bindings, userMap))` lists words bound to two commands, for the editor to warn about. Sources are told the resulting vocabulary, so a word the user adds is listened for.

## Feedback, telemetry, the clutch

- `onEvent(event, decisions)` sees every detection and what it fired: drive a "heard: next" indicator, collect a trace, calibrate thresholds.
- `calibrate(trace, { bindings, targetFaPerHour, durationMs })` turns such a trace (or a list of them), recorded while nobody gave a command, into `tuning` entries that raise the thresholds of words that fire too often. It replays the trace through the same gate, and says when the recording is too short to mean the target.
- `onDispatched(cmd, result, decision)` sees each dispatch result (errors as data).
- Commands keep their `when` clauses, evaluated against `contextProvider()`. That is the clutch: bind a wake word to a command that sets `armed` in your state, and give risky commands `when: 'armed'`.

## Not in this package

Detectors and models, a microphone or camera capture graph, a binding editor UI, a pattern language. One event at a time, matched by label: the sequence operator ("A then B within T") is the first candidate addition if a consumer needs it.

## Licence

Apache-2.0.

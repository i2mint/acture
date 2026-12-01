# Hand-written live input to commands (voice keywords, gestures, MIDI)

The agent-written equivalent of `acture-live` and `acture-live-keywords`: what to write into a target project that wants spoken keywords, gestures or musical events to trigger its commands, with no `acture-*` dependency. The packages are a tested version of the same thing; read their source (`packages/live/src/mapping.ts`, `packages/live-keywords/src/engine.ts`) as a worked example to adapt, not to import.

Research behind the defaults: [`docs/research/live/`](research/live/) (browser keyword spotting, user keywords and tuning, event grammars and fusion).

## The shape (keep it, whatever you write)

```
source ──► detector ──► event { source, label, score, t, values? } ──► gate ──► binding ──► dispatch(id, params, ctx)
```

1. **One event shape for every modality.** A keyword spotter, a gesture classifier and a MIDI handler all emit `{ source, label, score, t, values? }`. `t` is the capture time in one clock (`performance.now()`); `values` carries numbers such as speed or loudness. Everything downstream is modality-free.
2. **Bindings are data**, not code: `{ on: label | label[], source?, command, params?, paramsFrom?, minScore?, holdMs?, cooldownMs? }`. No conditions inside a binding (acture hard-don't #1); availability is the command's own `when` clause.
3. **One gate, shared by all detectors.** Do not put thresholds and debouncing inside each detector: behaviour drifts between modalities.
4. **Dispatch through the registry**, never by calling handlers: `registry.dispatch(id, params, contextProvider())`. A spoken word is just another trigger and gets the same validation and `when` checks.

## The gate in about 40 lines

Per binding, label and source (so synonyms and modalities never interfere), keep `{ present, since, lastSeen, fired, lastFire }` and, per event that matches:

```ts
const gap = e.t - s.lastSeen;
if (s.present && (gap < 0 || gap > graceMs)) s.present = false;          // lapsed, or the clock went back
if (s.present) {
  if (e.score < releaseScore) { s.present = false; return; }              // released (hysteresis)
  s.lastSeen = e.t;
} else {
  if (e.score < minScore) return;
  Object.assign(s, { present: true, since: e.t, lastSeen: e.t, fired: false });
}
if (s.fired || e.t - s.since < holdMs || e.t - s.lastFire < cooldownMs) return;
s.fired = true; s.lastFire = e.t;
dispatch(binding.command, params(binding, e));
```

Defaults that suit a keyword spotter: `minScore 0.5`, `releaseScore = minScore`, `holdMs 0`, `cooldownMs 1000`, `graceMs 300`. For a frame-wise gesture classifier: `minScore 0.8`, `releaseScore 0.6`, `holdMs 300`, and `graceMs` at least twice the frame interval. Use event time only, never `Date.now()` in the gate, so a recorded trace replays exactly. Add a per-command dedup window (500 ms) if two modalities can trigger the same command.

## User-editable words and tuning

Keep the developer bindings as the default and store only the user's changes, keyed by command id, with three verbs (`replace`, `add`, `remove`; a user trigger inherits the developer binding's source, params and gate settings) and a list of per-label (optionally per-source) gate `tuning`. Validate the stored map before use: it is untrusted input. This is the same sparse-override model as the keymap layer in [`hand-written-keymap-override.md`](hand-written-keymap-override.md). Resolve at start, warn on a word bound to two commands, and give the detector the resolved vocabulary.

## Spoken keywords without a model: the Web Speech API

```ts
const Rec = window.SpeechRecognition ?? window.webkitSpeechRecognition;
const rec = new Rec();
Object.assign(rec, { lang: 'en-US', continuous: true, interimResults: true, maxAlternatives: 3 });
if (await Rec.available?.({ langs: ['en-US'], processLocally: true }) === 'available') rec.processLocally = true;
const seen = new Map<number, Map<string, number>>();   // result index → keyword → occurrences reported
rec.onresult = (ev) => {
  for (let i = ev.resultIndex; i < ev.results.length; i++) {
    const words = matchKeywords(ev.results[i][0].transcript, vocabulary);   // token-boundary match
    const done = seen.get(i) ?? new Map(); seen.set(i, done);
    const count = new Map<string, number>();
    for (const w of words) {
      const k = (count.get(w) ?? 0) + 1; count.set(w, k);
      if (k > (done.get(w) ?? 0)) { done.set(w, k); emit({ source: 'voice', label: w, score: ev.results[i].isFinal ? 0.9 : 0.7, t: performance.now() }); }
    }
  }
};
rec.onend = () => { seen.clear(); if (running) setTimeout(() => rec.start(), backoff()); };   // browsers end continuous sessions
rec.start();
```

Count occurrences per keyword, not by position: interim results are revised ("next" becomes "stop next"), and only what is new should fire. Report on the interim result so the response is fast. Restart on `end`, with a growing delay after errors (an offline recogniser otherwise restarts in a tight loop). Treat `not-allowed` and `audio-capture` as fatal. Stop on `visibilitychange` to hidden and restart when visible, guarding against a start still in flight.

**Energy.** The Web Speech API runs a full recogniser. For the lowest energy, run a small streaming keyword-spotting model (for example sherpa-onnx's open-vocabulary KWS compiled to WebAssembly) in a Worker fed by an AudioWorklet at 16 kHz, behind a voice-activity gate (Silero VAD), and emit the same events. Measure false accepts per hour with the app's own music playing: the page hears what it plays.

## When to install the packages instead

When the project would otherwise copy the gate, the user-map resolution and the recogniser restart logic, and accepts two small dependencies (`acture-live`, `acture-live-keywords`) in exchange for their tests.

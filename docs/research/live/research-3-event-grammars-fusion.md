# From live detections to commands: event-to-command grammars, stabilisation and multi-stream fusion

Date: 2026-12-01. Scope: a public, stream-agnostic TypeScript package (Apache-2.0) that sits in front of acture's `registry.dispatch(id, params)`.

Conventions: claims carry a reference number. "[estimate]" marks my own judgement or estimate. "[unverified]" marks something I could not confirm from a primary source in this session. Several fetches returned thin pages (the RxJS and XState docs, Talon wiki), so those claims rest on secondary sources and are labelled.

## 0. Summary

1. **Closest prior art is game input systems, not CEP.** Unity's Input System and Unreal's Enhanced Input already separate (a) a named *action* (the thing the app wants), (b) *bindings/mappings* from raw controls to actions, (c) *processors/modifiers* that clean up values (deadzone, scale, smoothing), and (d) *interactions/triggers* that turn a raw signal into a phase machine (Hold, Tap, MultiTap, Chorded) [1][2]. That is exactly the shape needed here, with "detector event" replacing "device control".
2. **CEP engines (Esper, Flink CEP, SASE) are the right vocabulary for "sequence within a window" but the wrong thing to embed.** Their pattern languages (followed-by, `within`, negation, quantifiers, skip strategies) are large [3][4][5]. A v1 needs one operator from them: "A then B within T".
3. **The most important stabiliser is not a smoothing filter but a gate on intent**: hysteresis, dwell, cooldown, and an engagement signal (wake word / clutch), because false triggers in an always-listening or always-watching system are the dominant failure (the "Midas touch" problem [6]).
4. **Fusion should be late (decision-level) in v1**: each detector emits events with a shared clock, the core aligns and arbitrates them. Early (feature-level) fusion belongs inside a detector, not in the core.
5. **Recommendation** is in section 7: six core concepts, one stabiliser pipeline with safe defaults, a JSON-serialisable binding record, and an explicit not-in-v1 list.

## 1. Standard terms and models

### 1.1 Complex event processing and event pattern languages

- CEP detects patterns over streams of primitive events. SASE (Wu, Diao, Rizvi, SIGMOD 2006) is a canonical academic language: an `EVENT` clause for the pattern (with sequence and negation), a `WHERE` clause for value predicates, and `WITHIN` for a sliding window [3]. [3] is a search summary of the paper, not the paper text; the clause names are consistent with the paper's abstract as summarised there.
- Esper's EPL pattern language uses `->` (followed-by), `every`, and guards such as `timer:within`, e.g. `every a=ServiceOrder -> b=ProductOrder(custId = a.custId) where timer:within(1 min)` [4]. Details of guard syntax were not read from the primary page in this session [unverified beyond the search snippet].
- Flink CEP's Pattern API [5] (read directly): `begin`, `next` (strict contiguity), `followedBy` (relaxed contiguity), `followedByAny`, `notNext`/`notFollowedBy` (negation), quantifiers `times`, `oneOrMore`, `optional`, `greedy`, `consecutive`, `until`; `within(Duration)` bounds a match and partial matches beyond it are discarded; after-match skip strategies (`NO_SKIP`, `SKIP_TO_NEXT`, `SKIP_PAST_LAST_EVENT`, `SKIP_TO_FIRST`/`LAST`) decide how overlapping matches share events; with event time, events are buffered and ordered by watermark and late events can go to a side output.
- Vocabulary worth borrowing, and nothing more: **sequence**, **within**, **contiguity (strict vs relaxed)**, **skip-after-match**. The skip strategy is the CEP name for what a gesture UI calls "consume the events so one gesture fires one command".
- Event time vs processing time and watermarks come from the Dataflow Model: event time is when the event happened, processing time is when the pipeline sees it, and a watermark is a completeness assertion over event time [7]. [7] is a secondary summary of the paper.

### 1.2 Reactive-stream operators

- RxJS offers the time operators most stabilisers need. From secondary sources [8]: `debounceTime` emits only after the source has been quiet for the duration; `throttleTime` emits the first value then silences the source for the duration; `auditTime` is trailing throttle (emits the last value of the silenced window). `bufferTime` collects values into arrays per window; `combineLatest` combines the latest value of each source. The official rxjs.dev pages returned no content to my fetcher, so these descriptions are [unverified against primary docs], although they match common knowledge.
- Implication [estimate]: do not depend on RxJS in the core. The needed operators are small state machines over a clock; a hand-written clock-injected implementation is testable with a fake clock, and users who want RxJS can feed it as a source (an `AsyncIterable` or callback adapter).

### 1.3 Statecharts

- XState combines event-driven programming, state machines, statecharts and the actor model; actors are started with `createActor(machine).start()`, receive events via `send()`, and can be observed via `subscribe()` [9]. The page read did not cover delayed transitions or guards [unverified from this page], though XState does document `after` delays and guards elsewhere.
- Use: statecharts are the natural *implementation* of "engaged / not engaged", "pending confirmation", and gesture phases. Keep XState as an optional plugin or user choice; the core's stabiliser should be a few small hand-written machines (section 7).

### 1.4 Gesture grammars and recognisers

- **Proton** (Kin, Hartmann, DeRose, Agrawala, CHI 2012): a multitouch gesture is a regular expression over touch events, authored in a graphical "tablature" that compiles to the regular expression; **Proton++** (UIST 2012) adds custom attributes to the events [10]. Lesson: a gesture grammar can be a *regular language over discrete, attributed events*. That is enough for taps, holds, and short sequences, and is serialisable.
- **Gesture Coder** (Lü, Li, CHI 2012): learns multi-touch gestures from demonstration and emits code that recognises them, tracks state changes, and triggers actions; keywords include state machines and decision trees [11].
- **$1 recognizer** (Wobbrock, Wilson, Li, UIST 2007): template matching in roughly 100 lines, over 97% accuracy with one template and 99% with three or more in the authors' tests; the $-family includes $N (multistroke) and $P (point cloud) [12]. These recognise *shapes*, not command semantics; they would be a detector plugin, not core.
- **MediaPipe Gesture Recognizer** [13] (read directly): seven canned gestures plus None (Closed_Fist, Open_Palm, Pointing_Up, Thumb_Down, Thumb_Up, Victory, ILoveYou); options `numHands` (default 1), `minHandDetectionConfidence`/`minHandPresenceConfidence`/`minTrackingConfidence` (all 0.5), classifier `scoreThreshold` (default 0), category allow/deny lists; running modes IMAGE, VIDEO, LIVE_STREAM, where the web build supports only IMAGE and VIDEO. Only benchmark listed: full pipeline on a Pixel 6, 16.76 ms CPU, 20.87 ms GPU. Note that the default `scoreThreshold` of 0 means the stabiliser, not the model, must provide gating.

### 1.5 Voice-control grammars

- **Talon**: `.talon` files hold a context header (when the file is active) and a body of `spoken phrase: action` rules; phrases use a word-level regex style (optional `[]`, repeat `*`) [14]. I did not read the primary Talon pages; the summary comes from search results [unverified]. Lesson: *contexts* (per-app activation) are first-class, and the spoken rule is a flat phrase-to-action table, which is easy to edit.
- **iOS Voice Control**: users can create custom commands whose action is inserting text, running a custom gesture, running a Shortcut, or playing back recorded commands, scoped to any app or specific apps [15]. Lesson: the same "phrase to action, scoped by context" table, and a recorded sequence as an action.
- Not examined: Dragon, Serenade (no sources fetched).
- Web Speech API [16] (search results): `continuous` defaults to false, `interimResults` controls partial results, each alternative has a `confidence`; on Chrome recognition uses a server (not offline); Firefox support was reported not supported or disabled by default and Safari behaviour reported as inconsistent (a single forum report). The API is therefore a poor sole foundation for a public library [estimate]; a keyword-spotting detector (section 5) is the stream-agnostic alternative.

### 1.6 MIDI learn and mapping

- Web MIDI: secure-context only, behind a `midi` permission (and optional `sysex`), and MDN labels it "Limited availability" (not Baseline) [17]. caniuse [18] reports: Chrome 43+, Edge 79+, Firefox 108+, Opera 30+; no native Safari on macOS or iOS; no Firefox for Android. (The caniuse page's Chrome-Android figure looked odd, "158", and I did not verify it.)
- "MIDI learn" is the standard UX of mapping: arm a binding slot, move a control, the system captures the next message's (channel, type, number) as the binding source. It is not a standard I found a primary source for [unverified]; treat it as an idiom. For a stream-agnostic package, "learn" generalises to "arm a binding, wait for the next event matching a filter, copy its identity fields into the binding".
- OSC was not researched in this session.

### 1.7 Game input systems: vocabulary (closest prior art)

**Unity Input System** [1]: *Actions* (the semantic thing), *Bindings* (control paths to actions), *Interactions* attached to a binding or action, *Processors* applied to values. Interaction phases: **Waiting, Started, Performed, Canceled**. Built-in interactions and their parameters (read directly): **Press** (`pressPoint`, `behavior`: PressOnly/ReleaseOnly/PressAndRelease), **Hold** (`duration`, `pressPoint`; performs after held for the duration, cancels if released earlier), **Tap** (`duration`; performs on release within the duration, cancels if held longer), **SlowTap** (performs on release after at least `duration`), **MultiTap** (`tapTime`, `tapDelay` default 2x tapTime, `tapCount` default 2). Processors [19] include Invert, Normalize, Scale, Axis Deadzone, Stick Deadzone (applied to vector magnitude, not per axis); a processor on a binding runs before one on the action, and chain order matters.

**Unreal Enhanced Input** [2]: *Input Actions* with value types (bool, Axis1D, Axis2D, Axis3D) and trigger states **Started, Ongoing, Triggered, Completed, Canceled**; *Input Mapping Contexts* (sets of mappings tied to a player state, added/removed/prioritised at runtime, highest priority wins on conflict); *Modifiers* (preprocess raw values: dead zone, swizzle, negate, sensitivity, smoothing) and *Triggers* (explicit, implicit, blocker; return None/Ongoing/Triggered; examples Hold with `bIsOneShot`, Press and Release, Double Tap, Chorded Action). The page did not define Tap or Pulse [unverified from this page].

**Mapping to this package:**

| Game input term | Equivalent here |
|---|---|
| Action (named, typed value) | acture command id plus param schema (already exists) |
| Binding | a mapping entry: event matcher to command |
| Interaction / Trigger | the stabiliser/pattern stage (hold, tap, multi-tap, chord) |
| Processor / Modifier | a value transform on a numeric feature (deadzone, curve, smoothing) |
| Action map / Mapping Context | a named, activatable group of bindings with a priority (e.g. "workout-player") |
| Phase (Started/Performed/Canceled) | optional lifecycle: only "performed" dispatches in v1 |

Terms to use in the public API [estimate]: **binding** (event matcher to command), **context** (activatable group with priority), **gate** (stabiliser), **feature** (numeric field on an event). Avoid "intent" and "slot" (NLU vocabulary from Alexa/Dialogflow-style assistants, which I did not source here and which imply a language-understanding layer this package should not own).

## 2. Stabilisation

Each technique with its role:

1. **Confidence threshold.** A single cut on detector score. Necessary, not sufficient; MediaPipe's own defaults (0.5 for detection/presence/tracking; classifier `scoreThreshold` 0) show the model layer leaves gating to the app [13]. Wake-word engines publish the trade-off as false-accept rate (per hour) versus false-reject rate (percent); openWakeWord states targets of under 0.5 false accepts per hour and under 5% false rejects, with a default threshold of 0.5, and Picovoice advises comparing at a fixed false-accept rate such as one per hour and notes vendors may pick whichever metric flatters them [20]. Both figures are vendor or mirror claims [unverified independently]. Take away: choose the operating point in false-triggers per hour, not accuracy.
2. **Posterior smoothing.** Average or exponentially smooth the per-frame scores before thresholding. Cheap, and removes single-frame spikes [estimate; standard practice, no primary source fetched].
3. **Hysteresis (Schmitt trigger).** Two thresholds: switch on above the high one, off below the low one; the gap is the hysteresis width and gives the element memory [21]. For classification streams: enter state at score >= on-threshold, leave at score < off-threshold. This prevents flicker around a single threshold.
4. **Hold / dwell time.** Require the condition to persist for a duration before firing. In gaze interfaces dwell is the standard countermeasure to Midas touch, at the cost of speed and comfort when it is long [6] (secondary sources; Jacob's paper text not retrieved). Unity's Hold interaction is the same idea with a `duration` parameter [1].
5. **k-of-n voting.** Fire when at least k of the last n frames agree on a label. A discrete approximation of smoothing plus dwell, robust to dropouts [estimate; no source].
6. **Refractory period / cooldown.** After firing, ignore the same binding for T. Distinct from debounce: debounce waits for quiet *before* emitting; throttle emits first then silences; audit emits last [8]. For commands the usual right choice is **leading-edge with cooldown** (throttle-like): fire immediately on first confirmation, then refractory. Debounce adds latency to every command and is right for continuous values (e.g. a slider), not for discrete commands.
7. **Clutch / engagement / wake word.** Midas touch: a system that always interprets input cannot tell intended commands from ordinary behaviour [6]. Remedies: a wake word, an engagement gesture, a push-to-talk or on-screen toggle, or a mode (the workout "active" state). The bundle of "armed" state plus timeout is the main defence for always-on microphones and cameras in a workout (people talk to each other and gesture naturally).
8. **Confirmation for destructive commands.** Never in the gate; this belongs at the dispatch boundary: acture commands should declare a tier or confirmation requirement, and the mapping layer should route "needs confirmation" commands through a second event (e.g. repeat the phrase, or "yes"). The acture hard-don't "no assuming the model's chosen function is authorization" applies analogously to an uncertain detector.
9. **False-trigger costs.** Asymmetry drives defaults [estimate]: pause/play/next have low cost and are reversible (a wrong "next" costs a swipe back); "end workout", "delete", "reset" are costly. So thresholds and cooldowns should be per binding, with conservative defaults for non-reversible commands, and the default stabiliser conservative overall.

## 3. Multi-stream fusion

- **Early vs late fusion.** Early fuses raw features across modalities before classification; late fuses per-modality decisions. For a stream-agnostic core, late fusion is the only tractable choice: detectors are independent plugins and emit the common event shape. Early fusion remains available *inside* a plugin that owns multiple streams (e.g. an audio-visual detector). I did not obtain a primary source for this taxonomy; it is standard terminology in multimodal research [unverified in this session].
- **Time alignment and clocks.** Events need one monotonic timebase. `performance.now()` is a high-resolution monotonic page clock; `AudioContext.currentTime` advances with audio rendering; `getOutputTimestamp()` returns a pair (`contextTime`, `performanceTime`) for mapping between them. The MDN AudioWorklet page I fetched did *not* cover these [22]; the descriptions above are general Web Audio knowledge and should be verified against the Web Audio specification before the design is fixed [unverified]. MIDI messages carry a `timeStamp` in DOMHighResTimeStamp, on the same origin as `performance.now()` per the Web MIDI spec [unverified here]. Design rule: every detector stamps events with `t` in the `performance.now()` domain, plus optionally `tSource` for the raw clock, and the core never reads wall time itself (clock is injected, so tests are deterministic).
- **Event time vs processing time.** Use event time for pattern windows (`within`), and processing time only for timeouts that must fire when no events arrive (cooldown expiry, engagement timeout). Dataflow-model terminology [7]; Flink's watermark machinery [5] is overkill here because latency tolerances are tens to hundreds of milliseconds and sources are local; a small fixed reorder tolerance (for example a few hundred ms) is enough [estimate].
- **Combining modalities.** Bolt's "Put-that-there" (SIGGRAPH 1980) showed that voice plus pointing lets users use pronouns, and that gesture gains precision when voice accompanies it [23]. Oviatt's "Ten Myths" (CACM 1999) cautions that speak-and-point was only 14% of spontaneous multimodal utterances in the pen/voice studies, and that the assumption that signals co-occur in time is a myth [24] (from search summaries; the myth text was not read directly). Practical consequence: do not build deictic-reference resolution or assume simultaneity; use an explicit *window* in which a second event can complete a first.
- **Conflict resolution and arbitration.** Options, in order of simplicity [estimate]: (a) priority per context (Unreal's highest-priority mapping context wins [2]); (b) first-wins with a global cooldown across modalities (the same command from voice and gesture within T collapses to one dispatch); (c) the later, higher-confidence event wins within a window. v1 should ship (a) and (b) only.
- **Redundancy as a feature.** Requiring two modalities to agree ("chord": voice plus gesture) is the cheapest way to cut false triggers for costly commands; this is Unreal's "Chorded Action" idea [2] across sources.

## 4. Mapping continuous features to command parameters

- **Value mapping pipeline** (order borrowed from Unity processors on a binding, applied in listed order [19]): clamp, deadzone, normalise to 0..1, curve, scale to the param range, smooth, rate-limit.
- **Deadzone**: ignore small values near the neutral point. Unity's stick deadzone works on magnitude for vectors [19]; for scalars use `lo`/`hi` on the input range.
- **Curves**: linear, ease (power or log), stepwise/quantised (e.g. snap to playback rates 0.75, 1, 1.25, 1.5). Quantising is the most forgiving option for a workout user.
- **Smoothing**: the **One Euro filter** (Casiez, Roussel, Vogel, CHI 2012) is a speed-adaptive low-pass: a minimum cutoff `mincutoff` (default suggestion around 1 Hz) reduces jitter at low speeds and a speed coefficient `beta` raises the cutoff to reduce lag at high speeds; tune by setting beta to 0, adjusting mincutoff for slow jitter, then raising beta for fast lag [25]. `dcutoff` was not described on the page [unverified]. It is a good default for landmark-derived signals (hand position) and a plain EMA is a good default for loudness.
- **Rate limiting**: cap how often a continuous param dispatches (e.g. at most every 100 ms and only if the change exceeds a minimum step), otherwise each dispatch pollutes undo history and telemetry. Relevant to acture: continuous values should go through a "coalescing" dispatch or a transient command, not one undo entry per tick [estimate]; check acture's undo package before deciding.
- Set-and-hold vs follow: decide per binding whether a feature *drives* the param continuously (while engaged) or *sets it once* on a trigger; most workout cases ("louder") are better as discrete step commands than continuous control [estimate].

## 5. Browser APIs for the sources

- **Microphone**: `getUserMedia` for the stream; `AudioWorklet` runs processing on a separate Web Audio thread with low latency, secure context only, Baseline widely available since April 2021 [22]. Communicate with the main thread via the node's `port` (a `MessagePort`) [22].
- **Camera / MediaPipe Tasks Vision**: `@mediapipe/tasks-vision` for web, models as `.task` files, loaded via `FilesetResolver` [26]. Gesture Recognizer on the web supports only IMAGE and VIDEO running modes, not LIVE_STREAM; the only published latency is Pixel 6 native, 16.76 ms CPU / 20.87 ms GPU [13]. No web phone benchmark was found; budget frame rate empirically [estimate]. Licence: Wikipedia lists MediaPipe as Apache-licensed [27]; I did not read the repo LICENSE or the model-card terms for the `.task` models, so confirm both before shipping a bundled model [unverified]. Plugin boundary: keep MediaPipe out of the core entirely.
- **Web MIDI**: see 1.6; no Safari or iOS support, so MIDI is a desktop-Chromium/Firefox feature, matching its "experimental" status [17][18].
- **Speech**: see 1.5; browser SpeechRecognition is server-backed in Chrome and unevenly supported [16]. An on-device keyword spotter in an AudioWorklet or Web Worker is the portable route, but I did not research candidate browser keyword-spotting libraries or their licences in this session [gap].
- **Page Visibility and screen wake lock** for a workout app: the Screen Wake Lock API is Baseline since March 2025, secure-context only, released automatically when the document becomes hidden or inactive (and the sentinel is then unusable; you must request a new one, MDN's pattern re-requests on `visibilitychange`), and a request can be rejected for power-saving or low battery [28]. Consequence: when the page is hidden, camera and microphone detection may be suspended by the browser too [unverified here], so the package should expose a `pause()`/`resume()` seam and re-acquire on visibility change. For lock-screen play/pause the Media Session API is the standard route; not researched here [gap].

## 6. Things you did not ask about

1. **Detectors vs gates are separate seams.** A detector emits raw events; the gate is generic. Putting thresholds in each detector (as many wrappers do) duplicates stabiliser logic and makes behaviour inconsistent across modalities.
2. **Latency budget.** Confirmation techniques (dwell, k-of-n, debounce) add latency; workout commands tolerate a few hundred ms. Show a latency budget in the default config [estimate].
3. **Feedback.** Users need to *see/hear* that a command was recognised and which engagement state they are in; otherwise they repeat commands and defeat cooldowns. Provide events for UI (`engaged`, `armed`, `fired`, `rejected(reason)`), not just dispatch.
4. **Observability and replay.** Log events plus decisions (with the reason a gate rejected) so thresholds can be tuned offline; record/replay of an event trace is the highest-value test tool. acture already has telemetry and sequence replay surfaces (per its AGENTS.md), so route through them rather than inventing a log.
5. **Accessibility.** Voice and gesture are accessibility channels for some users and a barrier for others; every binding must have a non-gesture path (the registry already provides one via palette and hotkeys).
6. **Privacy.** Camera and microphone data: process locally, never persist raw frames or audio by default, and state it in the README. Only events cross the detector boundary.
7. **Multiple people / ambient audio** (gym music, other speakers): raises false accepts; engagement gating and a "who is speaking" limit are plugin concerns.
8. **Language and accents** for speech: confidences are not comparable across engines; keep the confidence in the event but normalise per-detector via a calibration field in the detector's config, not in the core [estimate].
9. **Gap**: I did not research Dragon, Serenade, OSC, Media Session, on-device keyword-spotting libraries, or any user studies of false-trigger tolerance in workout contexts.

## 7. Recommendation for the v1 core

### 7.1 Closed set of core concepts (six)

1. **Event**: `{ source, label, confidence?, t, features? }` (see 7.3). The only input type. Immutable, JSON-serialisable.
2. **Source adapter**: anything that pushes events (callback or async iterable) plus `start()/stop()` and a clock reference. The core defines the interface only; microphone, MediaPipe and MIDI adapters are separate packages.
3. **Gate**: one fixed, ordered pipeline of stabilisers per binding (7.2). Not user-composable in v1.
4. **Binding**: a data record that matches events and names a command (7.3). Bindings live in **contexts** (named, activatable, with a priority).
5. **Arbiter**: resolves conflicts across bindings/modalities: context priority, then a cross-source dedup window for the same command (7.2).
6. **Dispatcher bridge**: calls `registry.dispatch(id, params)`, nothing else; feedback events emitted for UI; respects the command's confirmation/tier requirements. Params come from static values or from a mapped feature.

Everything else (statechart authoring, learning/MIDI-learn UI, a pattern DSL, graph editors, ML recognisers) is a plugin or later.

### 7.2 Default stabiliser behaviour (per binding, overridable, conservative)

In this fixed order [estimate; each parameter is a starting point to tune, none is sourced]:

1. **Confidence gate with hysteresis**: `on` 0.8, `off` 0.6 on a smoothed score; for sources with no confidence, treat as 1.
2. **Hold/dwell**: `holdMs` default 0 for speech (the phrase itself is the commitment), 300 ms for gestures; `kOfN` 3 of 5 frames for frame-based sources.
3. **Cooldown**: `cooldownMs` 1000 ms per binding, plus a global `dedupMs` 500 ms across sources for the same command id.
4. **Engagement**: optional `requires: "engaged"` context; engagement via a wake phrase or gesture with a timeout (e.g. 5 s) after which the context disarms. Default for always-on camera and mic sources: engagement required unless the binding opts out.
5. **Leading-edge firing** (fire when conditions first hold, then refractory), not trailing debounce, for discrete commands. Continuous features use smoothing and a rate limit instead (section 4).
6. **Confirmation**: binding flag `confirm: true` (or inherited from the command's tier) requires a second matching event within `confirmWithinMs`.

Deterministic, clock-injected, no hidden randomness, so every decision replays from a recorded event trace.

### 7.3 JSON-serialisable binding record (sketch)

```json
{
  "id": "bind-next-voice",
  "context": "workout-player",
  "when": { "source": "speech", "label": ["next", "skip"], "minConfidence": 0.8 },
  "then": "player.next",
  "params": {},
  "gate": { "hold_ms": 0, "cooldown_ms": 1000, "confirm": false, "requires": "engaged" }
}
```

A continuous example:

```json
{
  "id": "bind-speed-rate",
  "context": "workout-player",
  "when": { "source": "motion", "feature": "speed" },
  "then": "player.setRate",
  "params": { "rate": { "$feature": "speed",
    "map": { "in": [0, 3], "out": [0.8, 1.4], "curve": "linear", "deadzone": 0.1,
             "smooth": { "kind": "oneEuro", "mincutoff": 1, "beta": 0.01 },
             "step": 0.05, "max_hz": 5 } } }
}
```

Notes: `when` is a flat matcher (equality or list on `source` and `label`, thresholds on `confidence` and features), not an expression language, which keeps it editable by end users and mirrors acture's hard-don't "no conditional logic in command metadata" [29, repo guidance]. Sequences are allowed in exactly one form: `"when": { "seq": [matcher, matcher], "within_ms": 1500 }`, the single CEP operator borrowed (SASE/Flink `within`, followed-by [3][5]). `params` values are literals or a `$feature` mapping object; the mapping object is validated against the command's param schema through acture's schema bridge at load time, so a bad binding fails fast with an informative error. Field names use snake_case suffix `_ms` for units; pick one style and keep it in the published JSON Schema (a Zod schema in code, projected to JSON Schema, consistent with acture's schema bridge).

### 7.4 What belongs in plugins

Source adapters (microphone, keyword spotter, MediaPipe hands/pose/face, Web MIDI, Web Audio onsets); optional recognisers ($-family [12], learned gestures [11]); statechart-backed gates (XState [9]); a binding editor UI and "learn" flow (borrowing the MIDI-learn idiom); additional arbitration strategies; RxJS interop; telemetry sinks.

### 7.5 What NOT to build in v1 (anti inner-platform list)

- No general CEP engine: no negation, quantifiers, `followedByAny`, skip strategies, windows over aggregates, or watermarks [5]. One `seq` with `within_ms` only.
- No expression language or scripting in bindings ("no conditional logic in command metadata"; acture hard-don'ts).
- No early/feature-level fusion, no ML training, no deictic/reference resolution ("put that there" [23]), no NLU "intent/slot" layer.
- No user-composable stabiliser graphs (a fixed ordered pipeline with parameters is enough; Unity/Unreal expose composable processors, but they serve designers, not end users editing a JSON file [1][2]).
- No bundled detectors or models in the core; no UI kit; no dependency on React, RxJS, XState or MediaPipe.
- No new storage or logging system: use acture's telemetry and sequence replay.
- Do not promise cross-browser parity: Web MIDI lacks Safari/iOS [17][18]; Web Speech is uneven [16].

### 7.6 Suggested first slice

Speech keyword events (via any adapter), one `engaged` context with a wake phrase, four bindings (play, pause, next, previous), the default gate, a recorded-trace test harness with a fake clock, and a published JSON Schema for the binding record. Gestures then reuse the identical pipeline by adding a source adapter, which is the test of whether the seams are right.

## REFERENCES

[1] Unity Technologies. Input System manual: Interactions (Hold, Tap, SlowTap, MultiTap, Press; action phases). [Unity Input System 1.8, Interactions](https://docs.unity3d.com/Packages/com.unity.inputsystem@1.8/manual/Interactions.html)
[2] Epic Games. Enhanced Input in Unreal Engine (Input Actions, Mapping Contexts, Modifiers, Triggers). [Enhanced Input](https://dev.epicgames.com/documentation/en-us/unreal-engine/enhanced-input-in-unreal-engine)
[3] Wu E, Diao Y, Rizvi S. High-performance complex event processing over streams. SIGMOD 2006 (summarised via search; see also the arXiv demonstration report). [SASE paper PDF](https://www.lix.polytechnique.fr/Labo/Yanlei.Diao/publications/sase-sigmod2006.pdf) ; [SASE: Complex Event Processing over Streams (arXiv)](https://arxiv.org/abs/cs/0612128)
[4] Esper reference, Event Pattern Reference (followed-by, guards; snippet-level only). [Esper 8.2.0 event patterns](https://esper.espertech.com/release-8.2.0/reference-esper/html/event_patterns.html)
[5] Apache Flink. FlinkCEP: Complex event processing. [Flink CEP docs](https://nightlies.apache.org/flink/flink-docs-stable/docs/libs/cep/)
[6] Jacob RJK. What you look at is what you get: eye movement-based interaction techniques. CHI 1990 (Midas touch and dwell, via secondary sources: [EyeTAP, arXiv](https://arxiv.org/pdf/2002.08455) ; [Jacob 1990 text cache](https://git.paehr.dedyn.io/johannes/DissLiteratur/src/branch/master/storage/KWMFJEKE/.zotero-ft-cache)). Primary paper text not retrieved.
[7] Akidau T et al. The Dataflow Model. PVLDB 8 (2015) 1792-1803. [Google Research page](https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/) ; [summary](https://blog.acolyer.org/2015/08/18/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/)
[8] RxJS time-based operators (secondary descriptions; official pages not retrievable). [learnrxjs time-based comparison](https://www.learnrxjs.io/learn-rxjs/concepts/time-based-operators-comparison) ; [debounce vs throttle vs audit vs sample](https://dev.to/kosich/debounce-vs-throttle-vs-audit-vs-sample-difference-you-should-know-1f21)
[9] Stately. XState documentation. [XState docs](https://stately.ai/docs/xstate)
[10] Kin K, Hartmann B, DeRose T, Agrawala M. Proton: Multitouch gestures as regular expressions. CHI 2012; and Proton++ (UIST 2012). [Proton paper](https://graphics.pixar.com/library/ProtonChi/paper.pdf) ; [Proton++ paper](https://people.eecs.berkeley.edu/~bjoern/papers/kin-protonplusplus-uist2012.pdf)
[11] Lü H, Li Y. Gesture Coder: a tool for programming multi-touch gestures by demonstration. CHI 2012. [Google Research page](https://research.google/pubs/gesture-coder-a-tool-for-programming-multi-touch-gestures-by-demonstration/)
[12] Wobbrock JO, Wilson AD, Li Y. Gestures without libraries, toolkits or training: a $1 recognizer for user interface prototypes. UIST 2007. [$-family recognizers](https://depts.washington.edu/acelab/proj/dollar/index.html)
[13] Google. MediaPipe Gesture Recognizer task guide. [Gesture Recognizer](https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer)
[14] Talon documentation, .talon files (search-result level only). [Talon .talon files](https://talon-wiki-refactor.netlify.app/customization/talon-files) ; [Talon docs](https://talonvoice.com/docs/)
[15] Apple. How to customize Voice Control commands. [Apple Support](https://support.apple.com/HT210418)
[16] Web Speech API: MDN and spec (search-result level; support claims unverified in detail). [MDN SpeechRecognition](https://developer.mozilla.org/docs/Web/API/SpeechRecognition) ; [Web Speech API spec](https://webaudio.github.io/web-speech-api)
[17] MDN. Web MIDI API. [Web MIDI API](https://developer.mozilla.org/en-US/docs/Web/API/Web_MIDI_API)
[18] caniuse. Web MIDI API support. [caniuse MIDI](https://caniuse.com/midi)
[19] Unity Technologies. Input System: Processors. [Processors 1.8](https://docs.unity3d.com/Packages/com.unity.inputsystem@1.8/manual/Processors.html) (search-result level)
[20] Picovoice. Wake word benchmarks and accuracy guidance; openWakeWord README (via mirror). [Picovoice benchmarks](https://picovoice.ai/blog/wake-word-benchmarks/) ; [openWakeWord](https://raw.githubusercontent.com/dscripka/openWakeWord/HEAD/README.md) (vendor claims)
[21] Schmitt trigger. [Wikipedia](https://en.wikipedia.org/wiki/Schmitt_trigger)
[22] MDN. AudioWorklet. [AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)
[23] Bolt RA. "Put-that-there": voice and gesture at the graphics interface. SIGGRAPH 1980. [paper PDF](https://www.media.mit.edu/speech/papers/1980/bolt_SIGGRAPH80_put-that-there.pdf)
[24] Oviatt S. Ten myths of multimodal interaction. CACM 42(11), 1999. [CACM](https://cacm.acm.org/research/ten-myths-of-multimodal-interaction) (search-result level)
[25] Casiez G, Roussel N, Vogel D. 1 euro filter. CHI 2012. [1 euro filter page](https://gery.casiez.net/1euro/)
[26] Google. MediaPipe Hand Landmarker (web). [Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker?tab=Web)
[27] MediaPipe (licence listing, secondary). [Wikipedia: MediaPipe](https://en.wikipedia.org/wiki/MediaPipe)
[28] MDN. Screen Wake Lock API. [Screen Wake Lock API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API)
[29] acture project guidance: hard don'ts (no conditional logic in command metadata; no authorization by model choice). Repository AGENTS.md and docs/redesign_takeaways.md section 3 (local; not a public URL).

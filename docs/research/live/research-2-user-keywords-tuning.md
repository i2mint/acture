# Research 2: user-defined keywords and per-user / per-environment tuning

Scope: a public TypeScript package (Apache-2.0) in the acture command-dispatch library that maps live detections (spoken keywords first, later gestures and musical events) to app commands. Date: 2026-12-01.

Method note: this report rests on one round of web searches and two page fetches, mostly search-result summaries rather than full reads of primary papers. Every claim carries a reference. Where I could not verify something it is marked **UNVERIFIED**. Estimates are marked **ESTIMATE**. Licence statements about models and datasets must be re-checked on the primary page before shipping.

## 1. Summary

- The field splits cleanly in two. **Enrollment-based** methods (query-by-example, few-shot embeddings, transfer learning) learn from the user's own recordings and need a calibration story for thresholds. **Text-based open-vocabulary** methods (sherpa-onnx) accept any phrase as text with no recording, but carry a per-keyword boost and threshold that the developer or user must tune [1][2].
- The consistent finding across the QbyE literature is that **thresholds are the hard part, not matching**: with only a few enrollment examples there are too few negatives to calibrate, so systems either synthesise negatives from the enrollment audio [3] or measure false accepts on separate background audio [4][5].
- Every serious product combines a generic detector with a per-user layer and uses **explicit enrollment first, then implicit enrollment from real use** [6].
- For a sparse user override map, VS Code's keybindings model (user rules appended over defaults, a leading `-` removes a default) is the closest well-documented prior art [7].
- Recommendation (section 7): v1 ships a developer phrase-to-command map behind a `Detector` seam, a versioned JSON user-override layer, a per-keyword `{threshold}` field, and a template store interface that is empty in v1. Everything else is additive.

## 2. Standard terminology

| Term | Meaning | Source |
|---|---|---|
| KWS, keyword spotting | detecting a small set of words in a stream | [8] |
| Wake word / hotword / trigger phrase | a keyword that activates a system | [6][9] |
| QbyE, query-by-example | keyword defined by one or more audio examples, matched by distance | [3] |
| Few-shot KWS | a new keyword learned from about 1 to 10 examples, usually via a pretrained embedding | [8][10] |
| Open-vocabulary / text-enrolled KWS | keyword given as text, mapped to tokens or phonemes | [1] |
| Enrollment (explicit, implicit) | explicit = user speaks the phrase on request; implicit = profile grows from everyday use | [6] |
| Template / prototype | stored embedding or feature sequence for a keyword; prototype = mean of example embeddings | [11] |
| DTW | dynamic time warping, an alignment distance between sequences | [3][12] |
| FAR / FA per hour, FRR | false accept rate (often per hour of negative audio) and false reject rate | [9][13] |
| Sensitivity / threshold | the knob trading misses against false alarms (Picovoice calls it sensitivity, 0 to 1) | [14] |
| Boosting score, trigger threshold | sherpa-onnx per-keyword parameters | [1] |
| Confusability | phonetic closeness of a candidate keyword to other words | [15] |
| Hotwords / contextual biasing | ASR feature that raises the odds of listed words; distinct from KWS | [1][16] |
| Verifier model | second-stage classifier that confirms a first-stage detection per user | [9][17] |
| Keybinding override / `when` clause | VS Code sparse user rules over defaults, with context conditions | [7] |
| Context header | Talon's file-level condition for when its commands are active | [18] |

## 3. Methods for user-defined keywords

### 3.1 Query-by-example with DTW or cosine distance

- Early QbyE used DTW between the enrolled sample and the incoming audio. A Google/JHU paper replaced it with a learned LSTM embedding because DTW against all training segments is slow [12][19].
- A Qualcomm on-device system builds enrollment features from the phonetic posteriors of a small CTC ASR model. It states that score-based on-device systems struggle with the threshold because negatives are missing, and it generates query-specific negatives by rearranging each enrollment waveform [3].
- A Google patent describes fixed-length representation of the test utterance compared with enrollment templates by Euclidean or cosine distance against a confidence threshold [12]. (Patent text is evidence of the method, not of current product behaviour.)
- Browser fit: DTW and cosine distance are trivially portable to TypeScript. The cost is the feature extractor in front (MFCC or a neural embedding). Examples needed: about 1 to 5 [3][11]. Licence: the algorithms are free; any specific pretrained front end needs its own check.

### 3.2 Few-shot KWS on a pretrained embedding

- Mazumder et al. (Interspeech 2021) train an embedding on Common Voice (760 frequent words, nine languages) and fine-tune a classifier with **five examples** of a new keyword. They report 87.4 percent streaming accuracy at 4.3 percent false acceptance averaged over 440 keywords in 22 languages, and an average F1 of 0.65 for 5-shot models on 13 languages unseen by the embedding [8].
- That the Multilingual Spoken Words Corpus (MSWC) is the companion dataset (Mazumder et al. 2021b) is likely but I could not confirm it from the pages read **(UNVERIFIED)**; its licence is also **UNVERIFIED** here [8].
- Google's KeySEM is a speech embedding pre-trained on many keywords and reported effective for learning new keywords from few examples [11]. Its availability as a downloadable browser model and its licence are **UNVERIFIED**.
- Recent work (2025 to 2026) computes class prototypes as the mean of enrollment embeddings and notes that existing systems often have subpar accuracy at desirable false-acceptance rates on constrained edge devices; EdgeSpot outputs a 64-dimensional embedding [20][21].
- Browser fit: good in principle (small embedding model via ONNX Runtime Web or TF.js), but each candidate model needs a size, latency and licence check. Examples: about 1 to 5 [8][20].

### 3.3 Transfer learning on a frozen model in the browser (TF.js speech-commands)

- The `@tensorflow-models/speech-commands` package supports transfer learning: it removes the top dense layer of the pretrained model, keeps the base as feature extractor, and trains a new dense layer. The base was trained on about 50k examples from 20 classes [22].
- The documented flow is `createTransfer(name)`, `collectExample(word)`, `countExamples()`, `train({epochs, callback})`, and a background-noise class (`_background_noise_`) so the model can recognise silence [22][23]. The sample uses `epochs: 25` [22].
- The README and codelab do **not** state a recommended number of examples or a training duration; the sample collects only two per word, which is illustrative [22][23]. I found no authoritative figure. **ESTIMATE**: community practice is a few dozen examples per word, but treat that as unsourced and measure it.
- Limits: the base vocabulary is English-centric (20 classes, short fixed-length windows), and the package is in maintenance rather than active development **(UNVERIFIED; check the repo)**. Licence: not stated in the pages I read; the tfjs-models repo is generally Apache-2.0 **(UNVERIFIED for this package)**.

### 3.4 Open-vocabulary KWS from text (sherpa-onnx)

- sherpa-onnx's keyword spotter takes a keywords file, one keyword per line, as encoded tokens, with an optional `:` boosting score and `#` trigger threshold and no space between the symbol and the number. Plain phrases must first be converted with `sherpa-onnx-cli text2token` (a Python tool). The docs state any keywords can be specified without retraining the model [1].
- Boosting score helps the keyword's path survive beam search (larger = easier to trigger). Trigger threshold is the minimum acoustic probability, 0 to 1 (lower = easier) [1]. Docs example: boost 1.5, threshold 0.35 [1].
- Seam consequence: the text-to-token step is a separate tool today. A browser app that lets users type a new word needs that conversion available client-side. Whether sherpa-onnx's WASM build exposes this I did not verify **(UNVERIFIED)**.
- Examples needed: zero (text only). Quality for unusual words, names and accents is lower than enrolled templates in general, but I have no cited measurement; **ESTIMATE**.
- Licence: sherpa-onnx is Apache-2.0 to my knowledge **(UNVERIFIED in this session)**; each model has its own licence.

### 3.5 Personalised wake words (Picovoice, openWakeWord)

- **Picovoice Porcupine**: custom phrase typed into the Console and trained in seconds; sensitivity 0 to 1, default 0.5 [14][24]. Their benchmark claims 97.1 percent accuracy at one false alarm per 10 hours at 10 dB SNR (vendor claim, not independently checked) [24]. A community-reported notice says free-tier AccessKeys stopped working after 2026-06-30; this is second-hand and **UNVERIFIED** [25]. Custom `.ppn` files carry restrictions including commercial use, per the Node binding docs [25]. Conclusion: proprietary, account-gated, not suitable as a default for an Apache-2.0 package; only as an optional adapter.
- **openWakeWord**: Apache-2.0 code; trains custom words from synthetic speech; targets under 5 percent false-reject and under 0.5 false accepts per hour with threshold tuning; supports per-user **custom verifier models** with a threshold (example 0.3) [9][17]. Warnings: pipelines using the ACAV100M data inherit a CC-BY-NC-SA-4.0 non-commercial restriction, and synthetic-only training can leave high false-trigger rates until real audio is added [9]. Training is Python and offline, so it is a developer-side tool, not an end-user browser feature. Browser inference: ONNX models exist, but a ready WASM package was not verified **(UNVERIFIED)**.

### 3.6 Comparison

| Method | Examples | Compute (train / run) | Browser | Licence caution |
|---|---|---|---|---|
| QbyE + DTW/cosine | 1 to 5 [3] | none / light | yes (pure TS maths) | front-end model dependent |
| Few-shot embedding | about 5 [8] | none or tiny head / small model | plausible, model-dependent | check model and corpus licences |
| TF.js transfer | unspecified [22] | seconds to minutes in browser (**ESTIMATE**) / light | yes | package licence unverified |
| sherpa-onnx text | 0 [1] | none / streaming ASR-size model | WASM exists (**UNVERIFIED** for KWS) | per-model |
| Picovoice custom | 0 (typed) [24] | cloud training / light | yes (WASM) | commercial restrictions [25] |
| openWakeWord custom | 0 real, synthetic [9] | offline Python training / light | ONNX (**UNVERIFIED** package) | data-set licences [9] |

## 4. Tuning to voice and environment

### 4.1 Thresholds and false accepts per hour

- Express the threshold as a **target false-accept rate**, not a raw score. openWakeWord defines the metric as unwanted activations divided by hours of negative audio and notes each keyword needs its own evaluation [9]. Its aim of under 0.5 false accepts per hour is "often reasonable in practice" per a community source, not a standard [9].
- Procedure that follows from the sources: record or collect N minutes of the user's own room audio with no keyword, run the detector at several thresholds, count triggers, pick the lowest threshold whose projected rate is at or below target. The Qualcomm system's idea of generating query-specific negatives from the enrollment audio itself covers the case where no background recording exists [3]. Statistical caveat (**ESTIMATE**): zero false triggers in 10 minutes does not support a claim of under 0.5 per hour; a rate estimate needs on the order of the target hours of audio. Report an upper confidence bound, not a point estimate.
- Picovoice exposes one global sensitivity value per detector rather than a settable false-alarm target for custom phrases (as far as I found) [14].

### 4.2 Speaker adaptation and enrollment-plus-use

- Apple's Hey Siri design runs a speaker-independent detector first, then speaker recognition against a profile: **explicit enrollment** (user speaks the phrase several times; the profile holds five vectors) is clean and low-variability, so **implicit enrollment** from everyday utterances is added to cover real conditions [6]. This is the strongest primary evidence for the two-stage "detector then personal verifier" shape, which openWakeWord's verifier models also follow [17].

### 4.3 Noise suppression

- RNNoise has WebAssembly builds (Jitsi, plus AudioWorklet wrappers) [26][27]. RNNoise dates from 2018 and may lag newer methods but has low CPU use [27]. Its licence I believe is BSD-3-Clause **(UNVERIFIED)**.
- The browser's built-in `noiseSuppression` constraint on `getUserMedia` is real but basic; WebRTC's built-in processing (echo cancellation, AGC, noise suppression) can fall short of dedicated models [27]. I could not confirm exact MDN constraint syntax or defaults **(UNVERIFIED; read MDN `MediaTrackConstraints`)**.
- Design consequence (**ESTIMATE-based reasoning**): the processing chain at enrollment must equal the chain at detection, otherwise templates are matched against differently processed audio. Record the chain settings (constraints used, whether RNNoise ran) inside each template.

### 4.4 Feedback loops

- I found no primary source on user-correction-driven threshold updates for KWS. The mechanism that follows from the above is: a "that was a false trigger" tap stores the triggering audio features as a **negative example** (usable by a verifier model [17] and by the threshold sweep in 4.1), and a "you missed it" tap stores a **positive** (an implicit enrollment, as in [6]). Treat this as a design proposal, not a sourced practice.
- Confirmation UX: for destructive or costly commands, require a spoken or tapped confirmation; this is a design principle I did not find a dedicated source for **(UNVERIFIED as best practice)**.

### 4.5 Gestures

- MediaPipe Model Maker customises the gesture recognizer: dataset in folders `<label>/<image>`, one label must be `none`, landmarks extracted with the bundled hand model, guidance of roughly 100 samples per class, hyperparameters learning rate (default 0.001) and epochs (default 10) [28]. Retraining replaces the original classes, but the Tasks runtime can still prefer a custom gesture over a canned one [28]. Model Maker runs in Python offline, so end-user gesture training in the browser is not supported by that path.
- Per-user calibration of pose thresholds is not covered by a source I found **(UNVERIFIED)**. Natural approach (**ESTIMATE**): because landmarks are low-dimensional, the same template-plus-distance scheme as 3.1 applies to a short landmark sequence, with a per-gesture threshold calibrated from enrollment variance and a "none" recording.

## 5. Enrollment UX

Sourced facts:
- Apple's Vocal Shortcuts: the user defines a phrase and speaks it **three times**; processing is on-device (third-party description) [29]. Apple's explicit enrollment holds five vectors [6].
- Few-shot literature uses five examples [8][20]; Google-style custom wake word selection checks uniqueness, false-accept and true-accept targets, and rejects a candidate whose predicted false-detection rate is too high, including candidates that are proper subsets of other words or too short in phonemes [15][30].
- Explicit enrollment recordings are clean, so supplement with in-use samples [6].

Proposed checks (design proposals from the above, not individually sourced): minimum 3 repetitions, 5 preferred; reject clips that are too quiet, clipped, truncated, or contain two speakers; reject if repetitions disagree strongly with each other (high intra-class distance) or if any template lies closer to another keyword's template than to its siblings (confusability at the acoustic level); reject candidates under a phoneme-count floor or that are a prefix or subset of another phrase [30]. Store only features or embeddings, not raw audio, by default.

Privacy: store templates on-device (IndexedDB); keep raw audio ephemeral; Apple describes on-device processing for Vocal Shortcuts [29]. A voice template is biometric-adjacent data in some jurisdictions; legal analysis is out of scope and not verified here.

## 6. Mapping UX and data model: prior art

- **VS Code**: user rules are appended after defaults so they override; a rule with `-command` removes a default binding; `when` clauses condition on context; the file is watched and applies live [7]. Open question flagged in results: behaviour of `-` when a command has several default bindings is **UNVERIFIED**, and a GitHub issue notes reset quirks in that case [7].
- **Talon**: `.talon` files have a context header (when active) and a body of `RULE: BODY` commands; rules use optional `[foo]` and repetition syntax; a file with no header is always active [18]. How precedence among overlapping contexts resolves was not covered by what I read **(UNVERIFIED)**.
- **iOS Voice Control**: Settings > Accessibility > Voice Control > Customize Commands > Create New Command: enter a phrase, choose an action (e.g. run custom gesture, run a Shortcut), scope to specific apps or any app; custom commands can be deleted [31]. On Mac, custom commands can be imported and exported [31][32] (Mac claim from search summary).
- **Android Voice Access**: I found no user-defined command feature in Google's help page; developer App Actions exist instead [33]. Treat as "not a model to copy".
- **Dragon custom commands** and **MIDI learn in DAWs**: I did not obtain a source for either **(UNVERIFIED)**. The MIDI-learn pattern (arm a control, then perform the input once to bind it) is well known and maps naturally onto "arm a command, then say the word three times"; this is analogy, not a citation.

What a JSON-serialisable user map should contain (design proposal drawing on [7][18][31]):

```json
{
  "version": 1,
  "rules": [
    { "op": "add",     "id": "u1", "phrase": "send it", "command": "mail.send", "args": {}, "when": "composeFocused", "threshold": 0.62, "templateRef": "tpl_abc" },
    { "op": "replace", "phrase": "next",  "command": "nav.next" },
    { "op": "remove",  "phrase": "undo that" },
    { "op": "tune",    "phrase": "stop", "threshold": 0.7 }
  ]
}
```

Key properties: sparse (only deltas over developer defaults, so default upgrades flow through); each rule targets a command id from the registry and is validated against the registry's schema (acture's rule that the dispatcher validates regardless of caller applies here); the `when` field reuses the existing when-clause DSL rather than new logic; templates are referenced by id, not inlined, so the map stays small and shareable and the biometric-like data stays separate.

Conflict detection: acoustically, use the template distance check above; textually, use phoneme-sequence distance between phrases from a pronouncing dictionary (a published study did exactly this to build confusable sets [15]), reject exact duplicates, prefix/subset relations [30], and phrases whose confusability score exceeds a limit. Hard problems I could not source: phoneme conversion for arbitrary user words in the browser (needs a grapheme-to-phoneme model) **(UNVERIFIED availability)**.

## 7. Recommendation for v1: seams, so user words are an ADD

Build in v1 (developer-only map, spoken keywords):
1. **`Detector` seam**: input = audio frames or a stream, output = events `{ keywordId, score, tStart, tEnd, source }`. v1 default is one implementation (the strongest no-new-dependency option available, e.g. sherpa-onnx with a text keywords file). Later implementations (QbyE, few-shot, TF.js transfer, gesture, music) emit the same event, so nothing downstream changes.
2. **Keyword as an id, not as a string, in the map**: the map is `phrase -> keywordId -> commandId`, with `keywordId` stable across detector implementations. This is what makes enrolled templates and typed text both resolvable to the same slot.
3. **Per-keyword params object** `{ threshold, boost?, cooldownMs }` with detector-specific fields allowed under a namespaced key. Thresholds live in data, never in code (this also satisfies "no magic numbers").
4. **Versioned sparse override layer** (section 6 shape) merged over developer defaults by a pure function `resolveMap(defaults, overrides) -> effective`. In v1 the override layer exists and is loaded from settings, but no UI writes it. This is the single most valuable v1 seam [7].
5. **`TemplateStore` interface** (`get/put/list/delete` by id) with an in-memory default; the v1 detector ignores it. Template record shape: `{ id, keywordId, kind: "embedding"|"features"|"landmarks", model: { name, version }, audioChain: { noiseSuppression, rnnoise, sampleRate }, vectors: number[][], createdAt, quality: {...} }`. The `model` and `audioChain` fields are what prevent silent breakage when the front end changes.
6. **Calibration record** per detector instance: `{ negativeSeconds, thresholdsTried, targetFaPerHour, chosenThreshold }`, written to the same settings object, so a later calibration wizard has a place to store results.
7. **Event log hook** (opt-in, local): emit detection and dispatch events with the feature vector and score, so later feedback buttons can label them. Without this, "false trigger" corrections have nothing to attach to.
8. **Confirmation and cooldown in the dispatcher path**, per command (already natural in acture's metadata): `confirm: boolean` as data.

Defer (additive later): enrollment UI and quality checks (section 5), confusability checker, feedback-driven tuning, verifier-model stage, noise-suppression stage (but define it as an optional audio-pipeline node now), gestures via the same event shape, and any proprietary adapter such as Picovoice.

Why not start with TF.js transfer or QbyE as the v1 detector: the user explicitly wants the developer map first, and a text-keyword detector gives that with zero enrollment while the seams above leave room for enrolled templates. I do not know that sherpa-onnx runs well enough in-browser for this package; that must be tested before committing **(UNVERIFIED)**.

## 8. Things you did not ask about

- **Licence of training data matters more than code licence**: a permissive library can still yield non-commercial models if trained on CC-BY-NC data [9]. Record model and data licence in each shipped model's metadata.
- **Cross-detector threshold meaning differs** (Picovoice sensitivity vs sherpa threshold vs openWakeWord score) [1][14][9]; expose a normalised "strictness" in the UI and map per detector, or users will not transfer settings between detectors.
- **Always-on microphone consent and indicator**; browser permission prompts recur and mobile Safari restrictions on background audio are real but I did not source them.
- **Accidental activation from media playback** (TV, music): a study of accidental smart-speaker triggers used phonetic distance to build confusable candidates [15]; synthetic-only training left false wakes until real audio was added [9]. This argues for the false-accept calibration in 4.1 being run in the user's real room.
- **Accessibility**: iOS Voice Control and Vocal Shortcuts are accessibility features [29][31]; users with atypical speech are a primary audience for per-user templates, which favours enrollment-based detectors over fixed-phrase models. (Inference, not sourced.)
- **Sharing and export**: iOS Mac import/export of custom commands [31] suggests exporting the user map without templates, and templates only on explicit request.

## REFERENCES

1. [k2-fsa sherpa-onnx: Keyword spotting](https://k2-fsa.github.io/sherpa/onnx/kws)
2. [k2-fsa sherpa: Hotwords (contextual biasing)](https://csukuangfj.github.io/sherpa/onnx/hotwords/index.html)
3. [Query-by-example on-device keyword spotting (arXiv 1910.05171)](https://arxiv.org/pdf/1910.05171)
4. [openWakeWord README (dscripka)](https://raw.githubusercontent.com/dscripka/openWakeWord/HEAD/README.md)
5. [How to get a wake word model in 2026 (DEV Community)](https://dev.to/buguatec/how-to-get-a-wake-word-model-in-2026-3amo)
6. [Apple Machine Learning Research: Personalized Hey Siri](https://machinelearning.apple.com/research/personalized-hey-siri)
7. [Keyboard shortcuts for Visual Studio Code](https://code.visualstudio.com/docs/configure/keybindings)
8. [Mazumder et al., Few-Shot Keyword Spotting in Any Language (arXiv 2104.01454)](https://arxiv.org/abs/2104.01454v4)
9. [openWakeWord and related pages as surfaced by search (livekit-wakeword, Hugging Face model card, custom verifier docs)](https://github.com/dscripka/openWakeWord/blob/main/docs/custom_verifier_models.md)
10. [Plug-and-Play Multilingual Few-shot Spoken Words Recognition (arXiv 2305.03058)](https://ar5iv.labs.arxiv.org/html/2305.03058)
11. [Google, speech embedding for few-shot keywords (arXiv 2106.02443)](https://export.arxiv.org/pdf/2106.02443)
12. [Google patent US 9508340, user-specified keyword spotting using LSTM feature extractor](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/9508340)
13. [Picovoice wake word benchmark](https://picovoice.ai/docs/benchmark/wake-word/)
14. [Picovoice Porcupine Web API](https://picovoice.ai/docs/api/porcupine-web/)
15. [Wake word evaluation patent US 9275637 (phonetic distance scoring)](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/9275637)
16. [sherpa hotwords docs (GitHub)](https://github.com/k2-fsa/sherpa/blob/master/docs/source/onnx/hotwords/index.rst)
17. [openWakeWord custom verifier models](https://github.com/dscripka/openWakeWord/blob/main/docs/custom_verifier_models.md)
18. [Talon wiki: .talon Files](https://talon-wiki-refactor.netlify.app/customization/talon-files) (mirror; official docs at [talonvoice.com/docs](https://talonvoice.com/docs/))
19. [Google/JHU, My Hotword (ICASSP 2015)](https://www.clsp.jhu.edu/wp-content/uploads/2015/11/icassp2015_myhotword.pdf)
20. [Enhancing Few-shot KWS through pre-trained self-supervised models (arXiv 2506.17686)](https://arxiv.org/html/2506.17686v2)
21. [EdgeSpot: few-shot model for keyword spotting (arXiv 2601.16316)](https://arxiv.org/html/2601.16316)
22. [tfjs-models speech-commands README](https://github.com/tensorflow/tfjs-models/blob/master/speech-commands/README.md)
23. [TensorFlow.js audio recognition using transfer learning (codelab)](https://codelabs.developers.google.com/codelabs/tensorflowjs-audio-codelab/index.html?index=..%2F..index)
24. [Picovoice Porcupine wake word product page](https://picovoice.ai/products/voice/wake-word/)
25. [Home Assistant forum: Picovoice free-tier AccessKeys after June 30, 2026 (second-hand)](https://community.home-assistant.io/t/fyi-picovoice-confirmed-free-tier-accesskeys-will-stop-working-after-june-30-2026/1012744) and [Porcupine Node binding](https://npmjs.com/package/@picovoice/porcupine-node)
26. [@jitsi/rnnoise-wasm](https://www.npmjs.com/package/@jitsi/rnnoise-wasm)
27. [Noise reduction in WebRTC (Gcore)](https://gcore.com/blog/noise-reduction-webrtc) and [simple-rnnoise-wasm](https://app.unpkg.com/simple-rnnoise-wasm@1.1.0/files/README.md)
28. [MediaPipe: Hand gesture recognition model customization guide](https://developers.google.com/edge/mediapipe/solutions/customization/gesture_recognizer)
29. [Tom's Guide: iOS 18 custom voice trigger phrases (Vocal Shortcuts)](https://www.tomsguide.com/computing/browsers/with-ios-18-you-can-set-up-custom-voice-trigger-phrases-for-iphone-heres-how)
30. [Wake word selection assistance patent US 11222622](https://uspto.report/patent/grant/11222622)
31. [Apple Support: Customize Voice Control commands](https://support.apple.com/HT210418)
32. [Apple Support: Voice Control custom commands on Mac](https://support.apple.com/bn-in/guide/mac-help/mchl0b5965e5/12.0/mac)
33. [Google: Voice Access spoken commands](https://support.google.com/accessibility/android/answer/6151848)

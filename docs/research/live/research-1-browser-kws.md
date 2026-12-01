# Low-energy, on-device keyword spotting in the browser: engines, energy, terms, recommendation

Date: 2026-12-01. Scope: a public Apache-2.0 TypeScript plugin that turns spoken "play / pause / next / previous" into app commands, listening continuously in a phone browser during a workout, with no audio leaving the device.

Method note: repository facts (licence, last push, latest release, file sizes) were read from the GitHub and npm APIs on 2026-12-01 and are cited as such. Where a claim could not be verified in this session it is marked UNVERIFIED. Estimates are marked ESTIMATE. No battery or energy measurement for any of these engines in a phone browser was found; every energy statement below is therefore either a per-call latency figure from a primary source or an estimate.

## 1. Summary

Recommended v1 default: sherpa-onnx streaming Zipformer keyword spotter (Apache-2.0 code, open vocabulary through a keywords file, a 3 M-parameter model) compiled to WebAssembly, behind a Silero VAD gate, behind an engine interface so that it is one keyword argument [1][2][3][4][5].

Main caveat: the sherpa-onnx KWS WebAssembly build exists in the repo (a `wasm/kws` directory and a `build-wasm-simd-kws.sh` script) but I found no hosted demo, no documented browser npm package for KWS, and the build sets a 512 MB initial memory flag; it is not turnkey, and its phone energy cost is unmeasured [1][6][7]. The honest fallback with the least risk is a per-user transfer-learned TensorFlow.js speech-commands model (four custom words, collected in-browser), which is Apache-2.0 but last published in 2023 [8][9].

Two findings that change the design more than the engine choice does: (a) on iOS an installed home-screen web app loses the microphone when backgrounded or when the screen locks, and bug reports suggest even a Safari tab loses the track after backgrounding, so "continuous listening in a pocket" is not achievable in a web page on iPhone [10][11]; (b) the app that plays the music also hears it, so self-triggering ("next" sung in a song) and echo are the dominant false-accept source, not the engine.

## 2. Candidate engines

Verdict key: depend (use as a dependency), wrap (use behind our adapter, maybe vendoring), study (read for ideas), avoid.

### 2.1 TensorFlow.js speech-commands (and transfer learning)

- What: JavaScript module recognising short isolated English commands with the Web Audio API on TensorFlow.js. Default vocabulary "18w": digits zero to nine plus up, down, left, right, go, stop, yes, no, with background-noise and unknown classes (20 labels in all); a "directional4w" variant exists [8].
- Transfer learning API: `createTransfer(name)`, `collectExample(word)`, `countExamples()`, `train({epochs, callback})`, `listen(callback, options)`, `serializeExamples()` / `loadExamples()` [8]. So the vocabulary is fixed in the base model but retrainable per user, in the browser, from a few recorded examples per word.
- Licence: repo Apache-2.0 (GitHub API, package.json "Apache-2.0") [9][12]. Weights licence not stated on the README page; UNVERIFIED (the dataset it was trained on, Speech Commands, is CC BY 4.0 per its paper's release, UNVERIFIED here) [8][13].
- Maturity: npm `@tensorflow-models/speech-commands` 0.5.4, last modified 2023-10-17; the monorepo was pushed 2026-06-23 but this package has no release since 2023 [9][12]. The README has no deprecation notice [8].
- Size: npm unpacked size 954,533 bytes for the wrapper alone [12]; it needs `@tensorflow/tfjs` (large; size not measured here). Base model file size not stated on the README (UNVERIFIED).
- Vocabulary: fixed base, retrainable. Languages: English base; transfer learning is language-agnostic in principle (UNVERIFIED in practice).
- Streaming: yes, `listen()` runs the model on overlapping spectrogram windows computed by the library [8].
- Verdict: wrap as the second engine ("train your four words yourself"). Study the transfer UX. Do not make it the default because of the heavy TF.js runtime and the stale package.

### 2.2 sherpa-onnx keyword spotting (open-vocabulary Zipformer)

- What: streaming Zipformer transducer keyword spotter. Keywords are given at run time in a text file, one per line, as tokens followed by `:boost` and `#threshold`; a beam search restricted to the keywords decodes; `text2token` converts phrases to tokens (cjkchar, bpe, pinyin and phoneme variants) [2]. Open vocabulary without retraining.
- Models listed: Chinese+English 3 M (2025-12-20), Chinese WenetSpeech 3.3 M, English GigaSpeech 3.3 M [2]. The Zipformer encoder is described in [14].
- Licence: sherpa-onnx code Apache-2.0 (GitHub API) [1]. A Hugging Face card for the zh-en 3 M model declares apache-2.0 [15]. The licence of weights trained on GigaSpeech/WenetSpeech is not stated on the pages I read, and the datasets have their own terms: UNVERIFIED, must be checked before bundling any weights.
- Maturity: very active; v2.0.3 released 2026-11-22, last push 2026-12-01 (GitHub API); npm `sherpa-onnx` 2.0.3 [1][16].
- Browser: the repo has `wasm/kws` with `sherpa-onnx-wasm-main-kws.cc`, `app.js`, `index.html`, and a CMake file requiring `build-wasm-simd-kws.sh` and a decoder/encoder/joiner asset set; the CMake file sets `INITIAL_MEMORY=512MB`, `ALLOW_MEMORY_GROWTH=1` and preloads assets into the module [6][7]. The documented hosted WASM demos are ASR (English, zh-en, Paraformer), not KWS [17]. The README states WebAssembly is supported and lists KWS as a function [1].
- Size: model about 3 M parameters; exact ONNX file sizes not verified. WASM binary size not verified.
- Vocabulary: open (any words, via tokenisation). Languages: English, Chinese [2].
- Verdict: depend/wrap as the v1 default, behind a spike that measures memory, load time and CPU on a mid-range phone (ESTIMATE: the 512 MB initial-memory flag is the first thing to try to lower). If the spike fails, fall back to 2.1.

### 2.3 Vosk / vosk-browser with a restricted grammar

- What: Kaldi-based recogniser compiled to WebAssembly; vosk-browser packages it for a Web Worker [18]. Vosk supports a JSON grammar list at recogniser creation (general Vosk feature; I did not find grammar documented in the vosk-browser README, UNVERIFIED for this package).
- Licence: vosk-api Apache-2.0, vosk-browser Apache-2.0 (GitHub API); small English model vosk-model-small-en-us-0.15 listed as Apache 2.0, 40 M [19][20][21].
- Maturity: vosk-browser npm 0.0.8, last modified 2022-12-25; vosk-api v0.3.50 released 2024-04-22 [20][21][22]. The README example uses the deprecated ScriptProcessor with 4096-sample buffers [18].
- Size: 40 M model download (the listing says 40M) [21].
- Verdict: avoid as default (stale browser build, full ASR cost for a four-word task, large model); study the grammar-restricted decoding idea.

### 2.4 openWakeWord

- What: wake-word framework: ONNX melspectrogram model, Google speech-embedding backbone, small per-word classifier heads; custom words trained from synthetic speech [23].
- Licence: code Apache-2.0; the pretrained models are CC BY-NC-SA 4.0 (non-commercial, share-alike) because of training-data licences [23]. This is a hard flag: the models cannot ship in a permissively licensed public package for commercial use.
- Browser: the README says ONNX Runtime has JavaScript support but "much of the other functionality ... would need to be ported" and a browser port is not on the roadmap; the web example streams audio over websockets to a Python backend, which violates no-audio-leaves-device [23].
- Maturity: v0.6.0 released 2024-02-11 (GitHub API) [23].
- Size (release assets, GitHub API): melspectrogram.onnx 1.09 MB, embedding_model.onnx 1.33 MB, each word head 0.2 to 1.7 MB [23].
- Claims: target below 5 % false reject and below 0.5 false accepts per hour with threshold tuning, measured on about 5.5 h of the Dinner Party Corpus; the authors say sample sizes are small [23].
- Vocabulary: fixed per trained head; retrainable by the user with the synthetic pipeline (Python, offline).
- Verdict: study (the three-stage pipeline is a good template and the models are tiny); avoid the weights; a clean-room TS port with our own trained heads is a possible later engine.

### 2.5 Picovoice Porcupine / Rhino web SDKs

- What: commercial wake-word (Porcupine) and speech-to-intent (Rhino) engines; the web SDK runs WebAssembly in a Web Worker with `@picovoice/web-voice-processor`; custom wake words trained in a console; English, Mandarin, French, German, Italian, Japanese, Korean, Portuguese, Spanish [24].
- Licence: repo Apache-2.0 (GitHub API) but every SDK example needs an AccessKey from the Picovoice Console [24][25]. Whether the AccessKey requires periodic internet contact: UNVERIFIED. Pricing terms conflict across sources: the pricing page and FAQ say commercial use is allowed within the free-plan limits, older material says non-commercial, a Home Assistant thread reports free-tier AccessKeys ending after 2026-06-30, and a third-party blog lists paid tiers of USD 6,000 and 30,000 per year with eligibility rules [26][27]. Treat as UNVERIFIED and licence-gated.
- Maturity: Porcupine v4.0 (2025-12-11), Rhino v4.1 (2026-09-09), npm `@picovoice/porcupine-web` 4.0.1 (GitHub and npm APIs) [24][25].
- Verdict: avoid as a dependency of a public Apache-2.0 package (account and key required, terms in flux). Offer it as an optional, user-supplied-key adapter later if wanted.

### 2.6 Whisper tiny/base (transformers.js, whisper.cpp WASM)

- What: general ASR. transformers.js runs `automatic-speech-recognition` pipelines on WASM by default and WebGPU with `device: 'webgpu'`, which the docs call experimental [28]. whisper.cpp has a `whisper.wasm` example [29].
- Licence: transformers.js Apache-2.0 (4.3.2, 2026-10-28), whisper.cpp MIT (v1.9.6, 2026-11-23) (GitHub API) [29][30]. Original Whisper weights licence: MIT per OpenAI's repo, UNVERIFIED in this session.
- Size: whisper.cpp README lists tiny at 75 MiB on disk and about 273 MB memory; base 142 MiB / about 388 MB [29].
- Fit: Whisper is an utterance-level model with 30-second windows; it is not a streaming keyword spotter, and it is known to hallucinate on non-speech (UNVERIFIED here). Running it continuously is the opposite of low-energy.
- Verdict: avoid for the always-on path. Plausible only as a verification stage after a KWS hit or for a "dictate a command" mode.

### 2.7 Web Speech API (SpeechRecognition)

- Chrome and others: `processLocally` is a boolean; true requires on-device recognition, false (default) lets the user agent choose local or remote [31]. Static `available()` and `install()` methods exist for language packs; one Chrome developer note says desktop packs are about 60 MB and appear as SODA models in chrome://components; caniuse lists Edge 139 and later as supporting `processLocally` and Firefox not [32]. Whether Android Chrome supports on-device mode and what the default routing is: UNVERIFIED here. Historically Chrome's recognition goes to a cloud service; I did not verify this in this session.
- Safari/iOS: exposed as `webkitSpeechRecognition`; developers report that continuous mode is unreliable on iOS (events stop with no error) and I found no official Apple statement of limits or of when audio goes to Apple's servers (UNVERIFIED) [33].
- Verdict: do not make it the default (privacy requirement cannot be guaranteed, and it is a full recogniser). Offer it as an opt-in engine that sets `processLocally = true` and refuses to start if `available()` says no local pack, so the "no audio leaves the device" claim remains enforceable [31].

### 2.8 Silero VAD and @ricky0123/vad-web

- What: Silero VAD is a small voice-activity detector; the README claims one 30 ms-plus chunk is processed in under 1 ms on a single CPU thread, 8 and 16 kHz, MIT, no keys or telemetry [34]. Model files (GitHub API): silero_vad_v5/v6.onnx 2.33 MB, silero_vad_16k_op15.onnx 1.25 MB, v6 released v6.3 on 2026-11-23 [34][35].
- `@ricky0123/vad-web` 0.0.31 (published 2026-09-12, npm unpacked 6.76 MB); runs the model with onnxruntime-web; options include `onSpeechStart`, `onSpeechEnd`, `onnxWASMBasePath`, `baseAssetPath` [36]. Its LICENSE file is ISC (GitHub contents API; the GitHub licence detector returned NOASSERTION) [36]. Note: the Silero README's first badge text reads "CC BY-NC 4.0" while its image and body say MIT and GitHub reports MIT; this is a stale-badge inconsistency to confirm before bundling [34][35].
- Verdict: depend (stage 2 of the cascade). It is a VAD, not a KWS: it cannot tell "pause" from any other speech.

### 2.9 WebRTC VAD ports

- Classic energy/GMM VAD from WebRTC compiled to WASM exists in several npm ports; I did not evaluate a specific package. UNVERIFIED. Value: lower cost than Silero (ESTIMATE), lower accuracy in music and breathing noise. Verdict: study; keep as a cheaper stage-1 option only if Silero's per-frame cost proves material.

### 2.10 MediaPipe Audio Classifier (YAMNet)

- What: `@mediapipe/tasks-audio`, YAMNet trained on AudioSet, input 15,600 samples float32, 16 kHz mono; classes are fixed at training time; an `AUDIO_STREAM` mode with an AudioWorklet is documented; the page's benchmark is 12.29 ms CPU latency on a Pixel 6 [37]. Code Apache-2.0, v1.2.3 2026-11-11 (GitHub API) [38].
- Fit: it recognises sound events (speech, music), not the words "play" or "pause". Custom keywords are not described [37].
- Verdict: avoid as a keyword engine; could serve as an optional "is this music or speech" gate (stage 1.5) to cut self-trigger from the playing track (ESTIMATE of usefulness, untested).

### 2.11 Edge Impulse exports

- Edge Impulse can train a keyword model and export WebAssembly or TFLite; I did not verify the browser export, its licence terms for exported models, or free-tier limits in this session: UNVERIFIED. The CLI repo is BSD-3-Clause-Clear (GitHub API) but that is the CLI, not the platform or models [39]. Verdict: study; do not depend on an account-gated platform.

### 2.12 microWakeWord and Snowboy

- microWakeWord: Apache-2.0 training framework for TensorFlow Lite for Microcontrollers; 40 spectrogram features every 10 ms, streaming MixConv model inferring every 30 ms; "early release", training is difficult; repo pushed 2026-07-09 [40]. Output is TFLite-micro, so a browser needs a converter or TFLite WASM; no browser port found. Verdict: study (its false-accepts-per-hour-first model selection and two-stage design are good practice).
- Snowboy: the vendor announced shutdown of products by 2020-12-31 and the repo's last release is 2018; licence NOASSERTION [41]. Verdict: avoid. Mycroft Precise: Apache-2.0 but last release 2019 [42]: avoid.

### 2.13 Comparison table

| Engine | Code licence | Weights licence | Vocabulary | Browser today | Last release | Verdict |
|---|---|---|---|---|---|---|
| tfjs speech-commands | Apache-2.0 | not stated | fixed base, retrainable in browser | yes (TF.js) | 0.5.4, 2023-10 | wrap (second engine) |
| sherpa-onnx KWS | Apache-2.0 | card says Apache-2.0; dataset terms UNVERIFIED | open (keywords file) | WASM build in repo, not turnkey | 2.0.3, 2026-11 | depend (default, after spike) |
| vosk-browser | Apache-2.0 | Apache-2.0 (small en) | grammar (UNVERIFIED for browser pkg) | yes | 0.0.8, 2022-12 | avoid |
| openWakeWord | Apache-2.0 | CC BY-NC-SA 4.0 | fixed heads | no (python backend) | 0.6.0, 2024-02 | study / avoid weights |
| Porcupine / Rhino | Apache-2.0 repo, AccessKey needed | proprietary, terms in flux | custom via console | yes (WASM) | 4.0 / 4.1, 2025-26 | avoid as dependency |
| Whisper tiny/base | Apache-2.0 / MIT | MIT (UNVERIFIED) | open, utterance ASR | yes | active | avoid for always-on |
| Web Speech API | n/a (browser) | n/a | open | partial | n/a | opt-in engine only |
| Silero VAD / vad-web | MIT / ISC | MIT | none (VAD) | yes | v6.3 / 0.0.31 | depend (gate) |
| MediaPipe YAMNet | Apache-2.0 | UNVERIFIED | fixed sound classes | yes | 1.2.3, 2026-11 | avoid for words |
| microWakeWord | Apache-2.0 | trainer, no shipped web model | custom (trained) | no | 2026-07 | study |
| Snowboy / Precise | NOASSERTION / Apache-2.0 | n/a | n/a | no | 2018 / 2019 | avoid |

## 3. Energy and compute

### 3.1 The cascade

The standard always-on pattern is a cascade where each stage is cheaper than the next and wakes it only when needed: energy gate, then VAD, then KWS, then optional verification [43][40]. microWakeWord is a worked example of two stages: a feature front-end then a small streaming model with a smoothing rule over consecutive frames [40]. Silero's claim of under 1 ms per 30 ms chunk on one CPU thread means a VAD runs at roughly 3 percent or less of one core on that reference CPU (ESTIMATE derived from [34]; phone numbers not published). MediaPipe quotes 12.29 ms per YAMNet inference on a Pixel 6 CPU for a 15,600-sample (about 0.975 s) window, so about 1.3 percent duty at one inference per window (ESTIMATE derived from [37]). I found no published phone-browser battery measurement for any engine here: UNVERIFIED, and it is the first thing the spike must measure (use Chrome's `chrome://` tracing is not battery-accurate; use device battery-percent deltas over a fixed 30-minute run with screen on, as a coarse method).

### 3.2 Duty cycling

Duty cycling means running the expensive stage only on a trigger. Pure time-slicing (listen 1 s in 2 s) is bad for commands: a spoken word of about 0.5 s can fall in the gap. Cascade gating is better. A workout also gives a free signal: the app knows when media is playing, paused or in a rest period, so arming windows (for example only listen while a set is active) is an application-level duty cycle (design idea, not sourced). The microphone itself is a fixed cost; its share of total energy versus inference is UNVERIFIED.

### 3.3 AudioWorklet vs ScriptProcessor

AudioWorklet runs custom processing in `AudioWorkletGlobalScope` on a separate Web Audio thread, is Baseline widely available since April 2021, and requires a secure context [44]. The vosk-browser example still uses ScriptProcessor (4096-sample buffer), which runs on the main thread and is the legacy path [18]. The 128-frame render quantum is from the Web Audio spec, not from the MDN page I read [44]. Recommendation: AudioWorklet that posts Float32 blocks (or writes into a ring buffer) to a Worker that owns the model; keep the main thread free. MediaPipe's own web docs also feed an AudioWorklet's PCM into the classifier [37].

### 3.4 Sample rate, frames, features

- 16 kHz mono is the common input to every engine above (sherpa KWS app uses 16000 expected sample rate; MediaPipe needs 16 kHz mono; Silero supports 8 and 16 kHz; microWakeWord uses 16 kHz) [6][34][37][40].
- Hop sizes: microWakeWord computes 40 features per 10 ms with a 30 ms window and infers every 30 ms [40]. A 10 ms hop for features and 30 to 40 ms between inferences is the typical regime; the Hello Edge and Streaming KWS papers describe the model families (DS-CNN, streaming CNN/RNN) that fit this [45][46].
- Feature extraction (log-mel or MFCC) cost in JS vs WASM: not measured by any source I found. ESTIMATE: a 40-bin log-mel at 100 frames per second is small next to a neural network, and a typed-array JS FFT is adequate, but WASM or the engine's own front-end (openWakeWord ships it as an ONNX model [23]; tflite-micro's preprocessor in microWakeWord [40]) avoids writing one. Prefer the engine's bundled front-end.
- If the AudioContext cannot be created at 16 kHz, the page must resample; the sherpa demo records at the device rate and resamples to 16 kHz [6].

### 3.5 WASM SIMD, threads, cross-origin isolation

- onnxruntime-web uses multi-threading only if the browser supports it and `crossOriginIsolated` is true; `env.wasm.numThreads` defaults to 0 (auto: half of hardwareConcurrency or 4, whichever is smaller); setting 1 disables threads; `env.wasm.proxy` moves compute to a Worker [47].
- Cross-origin isolation requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on the top-level document; cross-origin subresources then need CORP or CORS, iframes need `allow="cross-origin-isolated"`, and popups lose `postMessage` links (OAuth and payments risk) [48].
- Implication: for a four-word KWS, single-threaded SIMD WASM in a Worker is enough (ESTIMATE) and avoids imposing COOP/COEP on every host app. The plugin must work with `numThreads = 1` and treat isolation as an optional speed-up. The sherpa KWS build script is named "simd" [1][7]; thread usage in that build is UNVERIFIED.

### 3.6 WebGPU vs WASM

transformers.js runs on WASM/CPU by default and on GPU with `device: 'webgpu'`, which its docs call still experimental in many browsers [28]. For models of about 1 to 3 M parameters called every 30 ms, GPU dispatch and readback overhead likely outweigh the gain and a GPU wake-up costs power (ESTIMATE, no source). Default to WASM.

### 3.7 Background tabs, screen lock, and iOS

- iOS: reports on WebKit Bugzilla and Apple forums say installed home-screen web apps lose the microphone when backgrounded, when the screen locks, when Control Center opens or when the app is minimised, while the same page in a Safari tab can keep it; a 2019 report found a capture track's `readyState` becoming "ended" after the page is backgrounded for more than 30 seconds, with re-calling `getUserMedia` on `visibilitychange` as the workaround [10][11]. A forum post says the Screen Wake Lock API is supported everywhere except iOS Safari (secondary claim; verify on caniuse) [10]. I found no Apple-confirmed fix.
- Android Chrome: background and screen-lock behaviour of `getUserMedia` capture was not verified in this session: UNVERIFIED. Design for it to stop and recover.
- Consequence for the product: the phone screen must stay on, or the user must accept that listening happens only while the page is foreground. State this in the plugin docs and surface a visible "listening / not listening" status so the user is never surprised. On iOS, a native wrapper is the real route for locked-screen use (out of scope).

## 4. Standard terms

- Keyword spotting (KWS): detecting a small set of target words or phrases in a continuous audio stream; the task of the Speech Commands dataset (limited-vocabulary recognition) and of the on-device papers [13][45][46].
- Wake word / hotword: a KWS where the keyword arms a later action or a full assistant; "wake word" is used by openWakeWord, microWakeWord and Porcupine [23][40][24]. Our commands are "command words", used without a preceding wake word, which is harder: the false-accept budget applies to every word of ordinary speech.
- Voice activity detection (VAD): classifying frames as speech vs non-speech, as in Silero [34].
- False accept (FA) rate per hour and false reject rate (FRR): the two operating metrics for streaming KWS; openWakeWord states targets as below 5 % false reject and below 0.5 false accepts per hour [23]; microWakeWord selects models by minimising false accepts per hour on ambient audio first, then maximising accuracy [40]. Streaming KWS literature reports accuracy and false-alarm rates on streaming audio rather than clipped test sets [46].
- DET curve: detection error tradeoff plot of false-reject against false-accept rates on normal-deviate axes, from NIST speaker/ detection evaluations (the standard definition is from Martin et al., 1997; UNVERIFIED here, not fetched). An ROC with FA per hour on the x axis is the common KWS substitute.
- Query-by-example (QbE): the keyword is given as one or more audio examples rather than text; the transfer-learning flow of speech-commands is example-based [8]. Not found as a ready browser engine.
- Open-vocabulary KWS: arbitrary keywords specified at run time (text, phonemes, or audio) without retraining; sherpa-onnx does this by constraining the beam search to the supplied token sequences with per-keyword boost and threshold [2].
- Streaming vs non-streaming: a streaming model consumes frames incrementally with state and emits decisions with bounded latency; a non-streaming model needs a whole clip. microWakeWord trains non-streaming then converts to a streaming model [40]; the Streaming KWS paper treats this explicitly [46].
- Posterior smoothing: averaging or requiring several consecutive high posteriors over a window before firing, to suppress isolated spikes; microWakeWord triggers only if the model "consistently predicts" the word over multiple windows [40]; the earlier DNN KWS work (Chen et al., 2014) introduced posterior-handling over a sliding window (UNVERIFIED here, not fetched).
- SpecAugment: time/frequency masking augmentation used in training such models [49].

## 5. Things you did not ask about but should plan for

1. Self-trigger and echo: the page plays the audio it is listening through. Use `echoCancellation: true` and `noiseSuppression: true` constraints (as in the vosk-browser example) [18], duck or pause detection during loud playback, and consider an arming gesture or a two-word pattern. Whether browser AEC suppresses media played from the same page well enough on phones is UNVERIFIED.
2. Confusable words: "next" and "previous" are common in speech and song lyrics; "play" and "pause" are acoustically close. Expect a per-word threshold (sherpa supports it) [2] and a user-visible sensitivity control. Command words without a wake word have a much harsher false-accept budget than wake words.
3. Workout acoustics: breathing, wind, gym music, bluetooth headset mics; a Bluetooth headset switching to a hands-free profile is known to change audio quality (general knowledge, UNVERIFIED here). Test with the real earphones.
4. Privacy as a testable property: enforce no network egress after model load (for example, serve models from the same origin and add a CSP `connect-src 'self'`) and make a Web Speech engine refuse non-local mode [31]. Never write captured audio to storage by default.
5. Permission UX: `getUserMedia` needs a secure context and a user gesture on iOS; a persistent mic indicator is shown by the OS; installed PWAs on iOS may not persist the grant [10].
6. Model licensing hygiene: ship no weights in the package; fetch from a configurable URL and record each model's licence in a manifest. The only weights whose licence is clear and permissive in my sources are Silero (MIT) [35]; openWakeWord weights are non-commercial [23]; sherpa weights need a check [15].
7. Accessibility and fallback: always keep a button/hotkey path; voice is an additional surface, consistent with acture's command-dispatch model where the engine only emits an intent to the dispatcher.
8. Testing: the Speech Commands dataset (CC BY 4.0, UNVERIFIED) and a recorded own-voice workout set give regression audio; measure FA/hour on several hours of gym audio, not clips [13][23].

## 6. Recommendation and plugin shape

Default engine for v1: sherpa-onnx streaming Zipformer KWS in WASM (open vocabulary, four keywords, per-keyword threshold), preceded by Silero VAD from `@ricky0123/vad-web` so the KWS runs only on speech segments. No paid licence; new runtime dependencies are two (onnxruntime-web via vad-web, and the sherpa WASM module). Gate the decision on a half-day spike answering: (1) does the KWS WASM module load and run on a mid-range phone with memory below a set budget; (2) false accepts per hour on two hours of workout audio with music; (3) battery percent over 30 minutes screen-on versus idle (all UNVERIFIED today). If the spike fails, the default flips to the tfjs speech-commands transfer engine with user-recorded examples, which costs a heavier runtime but has a browser-proven path [8].

Engine interface (the plugin depends only on this; engines are a keyword argument such as `engine: KeywordEngine`):

```ts
interface KeywordDetection { label: string; score: number; t: number } // t: ms on the audio clock
interface KeywordEngine {
  readonly id: string
  readonly capabilities: { vocabulary: 'fixed' | 'open' | 'trainable'; streaming: boolean; local: boolean }
  setVocabulary(words: readonly string[]): Promise<void>      // throws if a word is unsupported
  start(source: MediaStream | AudioNode, opts?: { signal?: AbortSignal }): Promise<void>
  stop(): Promise<void>
  detections(): AsyncIterable<KeywordDetection>                // or on(listener) -> unsubscribe
  dispose(): Promise<void>
}
```

Around it, engine-independent pieces owned by the plugin: the capture graph (AudioWorklet, 16 kHz, echo cancellation constraints), the cascade stages as small composable gates (`energyGate`, `vadGate`) that engines can opt into, posterior smoothing and per-label thresholds and refractory period in one shared post-processor (so every engine gets the same debounce), a mapping from `label` to an acture command id (data, not code), a `status` stream (idle, listening, suspended-by-visibility, error) for the UI, and a `privacy` policy object (`allowNetwork: false` by default; the Web Speech engine must verify `processLocally`). Engines register through a factory map so adding sherpa, tfjs, Web Speech or a future in-house model is one entry, and nothing in core imports an engine.

## REFERENCES

[1] [k2-fsa/sherpa-onnx (README, GitHub API: licence, releases, pushes)](https://github.com/k2-fsa/sherpa-onnx)
[2] [sherpa-onnx documentation: Keyword spotting](https://k2-fsa.github.io/sherpa/onnx/kws/index.html)
[3] [snakers4/silero-vad](https://github.com/snakers4/silero-vad)
[4] [ricky0123/vad](https://github.com/ricky0123/vad)
[5] [onnxruntime-web (npm 1.31.1)](https://www.npmjs.com/package/onnxruntime-web)
[6] [sherpa-onnx wasm/kws app.js](https://github.com/k2-fsa/sherpa-onnx/blob/master/wasm/kws/app.js)
[7] [sherpa-onnx wasm/kws CMakeLists.txt](https://github.com/k2-fsa/sherpa-onnx/blob/master/wasm/kws/CMakeLists.txt)
[8] [tfjs-models speech-commands README](https://github.com/tensorflow/tfjs-models/tree/master/speech-commands)
[9] [tensorflow/tfjs-models (GitHub API)](https://github.com/tensorflow/tfjs-models)
[10] [WebKit Bugzilla 226620, Microphone stopped/paused when application goes to background](https://bugs.webkit.org/show_bug.cgi?id=226620)
[11] [WebKit Bugzilla 236509, Mic gets disabled when we minimize the PWA](https://bugs.webkit.org/show_bug.cgi?id=236509)
[12] [@tensorflow-models/speech-commands (npm)](https://www.npmjs.com/package/@tensorflow-models/speech-commands)
[13] Warden P. [Speech Commands: A Dataset for Limited-Vocabulary Speech Recognition, arXiv:1804.03209](https://arxiv.org/abs/1804.03209)
[14] Yao Z, et al. [Zipformer: A faster and better encoder for automatic speech recognition, arXiv:2310.11230](https://arxiv.org/abs/2310.11230)
[15] [Model card: Sherpa-ONNX KWS Zipformer zh-en 3M (Hugging Face)](https://huggingface.co/openEuler/sherpa-kws)
[16] [sherpa-onnx (npm)](https://www.npmjs.com/package/sherpa-onnx)
[17] [sherpa-onnx WebAssembly documentation](https://k2-fsa.github.io/sherpa/onnx/wasm/index.html)
[18] [ccoreilly/vosk-browser README](https://github.com/ccoreilly/vosk-browser)
[19] [alphacep/vosk-api](https://github.com/alphacep/vosk-api)
[20] [vosk-browser (npm)](https://www.npmjs.com/package/vosk-browser)
[21] [Vosk models list](https://alphacephei.com/vosk/models)
[22] [vosk-api releases](https://github.com/alphacep/vosk-api/releases)
[23] [dscripka/openWakeWord](https://github.com/dscripka/openWakeWord)
[24] [Picovoice/porcupine](https://github.com/Picovoice/porcupine)
[25] [Picovoice/rhino](https://github.com/Picovoice/rhino)
[26] [Picovoice pricing](https://picovoice.ai/pricing)
[27] [Home Assistant community: Picovoice free-tier AccessKeys](https://community.home-assistant.io/t/fyi-picovoice-confirmed-free-tier-accesskeys-will-stop-working-after-june-30-2026/1012744)
[28] [Transformers.js documentation](https://huggingface.co/docs/transformers.js/en/index)
[29] [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp)
[30] [huggingface/transformers.js](https://github.com/huggingface/transformers.js)
[31] [MDN: SpeechRecognition.processLocally](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally)
[32] [Chrome AI dev preview discussion: on-device speech recognition with the Web Speech API](https://groups.google.com/a/chromium.org/g/chrome-ai-dev-preview-discuss/c/Rlyc2uAsFCY) and [caniuse: processLocally](https://caniuse.com/mdn-api_speechrecognition_processlocally)
[33] [Apple Developer Forums: Unclear interimResults Web Speech API implementation in Safari iOS](https://developer.apple.com/forums/thread/775699)
[34] [Silero VAD README](https://github.com/snakers4/silero-vad)
[35] [Silero VAD model files (GitHub API)](https://github.com/snakers4/silero-vad/tree/master/src/silero_vad/data)
[36] [@ricky0123/vad-web (npm)](https://www.npmjs.com/package/@ricky0123/vad-web)
[37] [MediaPipe Audio Classifier, Web guide](https://developers.google.com/edge/mediapipe/solutions/audio/audio_classifier/web_js)
[38] [google-ai-edge/mediapipe](https://github.com/google-ai-edge/mediapipe)
[39] [edgeimpulse/edge-impulse-cli](https://github.com/edgeimpulse/edge-impulse-cli)
[40] [kahrendt/microWakeWord](https://github.com/kahrendt/microWakeWord)
[41] [kitt-ai/snowboy](https://github.com/kitt-ai/snowboy)
[42] [MycroftAI/mycroft-precise](https://github.com/MycroftAI/mycroft-precise)
[43] [openWakeWord: separate mel, embedding and head models, README FAQ](https://github.com/dscripka/openWakeWord#readme)
[44] [MDN: AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)
[45] Zhang Y, et al. [Hello Edge: Keyword Spotting on Microcontrollers, arXiv:1711.07128](https://arxiv.org/abs/1711.07128)
[46] Rybakov O, et al. [Streaming keyword spotting on mobile devices, arXiv:2005.06720](https://arxiv.org/abs/2005.06720)
[47] [ONNX Runtime Web: env flags and session options](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html)
[48] [web.dev: A guide to enable cross-origin isolation](https://web.dev/articles/cross-origin-isolation-guide)
[49] Park DS, et al. [SpecAugment, arXiv:1904.08779](https://arxiv.org/abs/1904.08779)

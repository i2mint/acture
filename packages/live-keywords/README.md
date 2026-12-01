# acture-live-keywords

> **acture is a development tool first.** This package is an *optional accelerator*: an agent can hand-write this integration into your project instead, with no `acture-*` dependency. See [`docs/positioning.md`](../../docs/positioning.md). The agent-written equivalent is [`docs/hand-written-live.md`](../../docs/hand-written-live.md).

Hands-free play, pause, next and previous: spoken keywords as an [`acture-live`](../live) source.

```ts
import { bindLive } from 'acture-live';
import { keywordSource, transportBindings } from 'acture-live-keywords';

const session = bindLive(registry, {
  sources: { voice: keywordSource({ onStatus: (s) => setMicIndicator(s) }) },
  bindings: transportBindings({
    play: 'player.play', pause: 'player.pause',
    next: 'player.next', previous: 'player.previous',
  }),
});
```

`transportBindings` maps each verb to a few words (`play`/`resume`, `pause`/`stop`, `next`/`skip`, `previous`/`go back`); pass `words` to change them, or write the bindings yourself. The source listens for exactly the labels of the bindings it serves, after the user's map, so any word works.

## The engine is a keyword argument

```ts
keywordSource({ engine: webSpeechEngine({ lang: 'fr-FR', local: 'require' }) })
```

An engine is `({ keywords, onDetection, onError }) => Promise<stop>`; it resolves once actually listening (microphone granted) and rejects if it cannot start. The default, `webSpeechEngine()`, uses the browser's own recogniser (Web Speech API) in continuous mode and matches its transcripts against the vocabulary:

- **No dependency, no model to host.** It works today in Chromium browsers and Safari.
- **On-device when the browser offers it.** `local: 'prefer'` (default) sets `processLocally` when `SpeechRecognition.available()` reports an installed language pack; otherwise the browser's default recogniser runs, which in some browsers is a server. `local: 'require'` refuses to start without on-device recognition; `local: 'any'` never asks.
- **Fast and single-fire.** A keyword is reported as soon as it appears in an interim result (score 0.7 by default). If the final result is more confident it is reported again with the same stamp, which the gate counts as the same utterance; so a per-word `minScore` above 0.7 still works, it just waits for the final result.
- **Resilient.** Restarts when the browser ends a continuous session; after errors it backs off (250 ms doubling to 10 s) and reports them through `onStatus('error')`. A denied microphone rejects `ready`.
- **Not the lowest-energy option.** It is a full speech recogniser listening for four words. A small keyword-spotting model (a streaming KWS in WebAssembly behind a voice-activity gate) costs less per hour; it plugs in as another engine with no change to the source or the bindings.

## Things to know

- **The page hears what it plays.** Music or a coach's video saying "next" can trigger. Use headphones, keep common words out of the vocabulary (the transport defaults leave out "go", "back", "wait"), raise `minScore` per word through the user map's `tuning` (`[{ label: 'next', source: 'voice', minScore: 0.85 }]`), or arm voice with a wake word and `when` clauses (see `acture-live`).
- **Foreground only.** The source stops listening while the page is hidden and resumes when it is shown (`pauseWhenHidden`, default true); mobile browsers, iOS especially, cut the microphone in the background or with the screen locked. Keep the screen on (Screen Wake Lock) during a session, and show the status.
- **Status.** `onStatus` reports `starting`, `listening`, `paused`, `stopped`, `error`, for an indicator the user can trust.

## Licence

Apache-2.0.

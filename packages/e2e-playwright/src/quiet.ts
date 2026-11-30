/**
 * Quiet browsers — keep headless test runs silent. Playwright-free.
 *
 * "Headless" removes the window, not the sound: a page with media (a
 * player, an instrument, speech synthesis) plays out loud during every
 * test run. This module holds the two halves of the fix:
 *
 * - `quietLaunchOptions(browserName)` — the launch-level mute where the
 *   engine has one (Chromium flag, Firefox preference).
 * - `quietMediaInitScript` — a page-level mute for every engine (and the
 *   only option for WebKit). It is a *string* of JavaScript to run in the
 *   page before the page's own scripts, via `context.addInitScript`.
 *
 * The `acture-e2e-playwright/fixture` applies both by default; plain
 * scripts that call `browserType.launch()` directly can use them too.
 *
 * The page-level mute is built so the page under test cannot tell:
 * `el.muted` reads and writes the page's own value and `volumechange`
 * fires once per change (a mute button under test behaves as in life),
 * while the element itself is really muted.
 */

/** Engines Playwright can launch. */
export type QuietBrowserName = 'chromium' | 'firefox' | 'webkit';

/** The launch-level mute for one engine, shaped to be merged into
 *  Playwright's `launchOptions`. WebKit has none: `{}`. */
export function quietLaunchOptions(browserName: string): {
  args?: string[];
  firefoxUserPrefs?: Record<string, string | number | boolean>;
} {
  switch (browserName) {
    case 'chromium':
      return { args: ['--mute-audio'] };
    case 'firefox':
      return { firefoxUserPrefs: { 'media.volume_scale': '0.0' } };
    default:
      return {};
  }
}

/** The page-level mute, as a self-contained script (an IIFE string).
 *  Idempotent: running it twice in one page is harmless. */
export const quietMediaInitScript = `(() => {
  if (window.__acturePlayQuiet) return;
  window.__acturePlayQuiet = true;

  // --- <audio> / <video> -------------------------------------------------
  // The element is really muted; the page sees (and sets) its own value.
  const proto = HTMLMediaElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'muted');
  if (desc && desc.get && desc.set) {
    const nativeGet = desc.get;
    const nativeSet = desc.set;
    const seen = new WeakMap(); // element -> { value, swallow }

    const touch = (el) => {
      let st = seen.get(el);
      if (st) return st;
      st = { value: nativeGet.call(el), swallow: 0 };
      seen.set(el, st);
      // Registered first, so it runs before the page's own listeners:
      // drops the one volumechange our own forcing produces.
      el.addEventListener('volumechange', (ev) => {
        if (st.swallow > 0) { st.swallow--; ev.stopImmediatePropagation(); }
      });
      if (!nativeGet.call(el)) { st.swallow++; nativeSet.call(el, true); }
      return st;
    };

    Object.defineProperty(proto, 'muted', {
      configurable: true,
      enumerable: desc.enumerable,
      get() { return touch(this).value; },
      set(v) {
        const st = touch(this);
        const next = !!v;
        if (next === st.value) return;
        st.value = next;
        this.dispatchEvent(new Event('volumechange'));
      },
    });

    const touchAll = (root) => {
      if (root.nodeType !== 1) return;
      if (root instanceof HTMLMediaElement) touch(root);
      root.querySelectorAll && root.querySelectorAll('audio,video').forEach(touch);
    };

    // Anything play() is called on.
    const play = proto.play;
    proto.play = function () { touch(this); return play.apply(this, arguments); };

    // Elements made by script, muted from birth.
    const create = Document.prototype.createElement;
    Document.prototype.createElement = function () {
      const el = create.apply(this, arguments);
      if (el instanceof HTMLMediaElement) touch(el);
      return el;
    };
    const NativeAudio = window.Audio;
    if (NativeAudio) {
      const QuietAudio = function () {
        const el = new NativeAudio(...arguments);
        touch(el);
        return el;
      };
      QuietAudio.prototype = NativeAudio.prototype;
      window.Audio = QuietAudio;
    }

    // Elements in the html: caught as they enter the document, and on
    // loadstart (captured on the document) as a backstop.
    new MutationObserver((records) => {
      for (const r of records) r.addedNodes.forEach(touchAll);
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener('loadstart', (ev) => {
      if (ev.target instanceof HTMLMediaElement) touch(ev.target);
    }, true);
  }

  // --- Web Audio ---------------------------------------------------------
  // Live output goes through a gain of 0. OfflineAudioContext is left alone
  // so offline rendering still produces samples.
  const Base = window.BaseAudioContext;
  const dDesc = Base && Object.getOwnPropertyDescriptor(Base.prototype, 'destination');
  if (dDesc && dDesc.get) {
    const gains = new WeakMap();
    Object.defineProperty(Base.prototype, 'destination', {
      configurable: true,
      enumerable: dDesc.enumerable,
      get() {
        const real = dDesc.get.call(this);
        if (window.OfflineAudioContext && this instanceof window.OfflineAudioContext) {
          return real;
        }
        let gain = gains.get(this);
        if (!gain) {
          gain = this.createGain();
          gain.gain.value = 0;
          gain.connect(real);
          gains.set(this, gain);
        }
        return gain;
      },
    });
  }

  // --- Speech ------------------------------------------------------------
  // Volume 0, so the utterance still runs and its events still fire.
  const synth = window.speechSynthesis;
  if (synth && window.SpeechSynthesis) {
    const speak = window.SpeechSynthesis.prototype.speak;
    window.SpeechSynthesis.prototype.speak = function (utterance) {
      try { utterance.volume = 0; } catch (e) {}
      return speak.call(this, utterance);
    };
  }
})();`;

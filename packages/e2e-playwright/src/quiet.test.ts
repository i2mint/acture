/// <reference lib="dom" />
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, firefox, webkit } from '@playwright/test';
import type { Browser } from '@playwright/test';
import { quietLaunchOptions, quietMediaInitScript } from './quiet.js';

describe('quietLaunchOptions', () => {
  it('mutes Chromium with a flag', () => {
    expect(quietLaunchOptions('chromium')).toEqual({ args: ['--mute-audio'] });
  });
  it('mutes Firefox with a preference', () => {
    expect(quietLaunchOptions('firefox').firefoxUserPrefs).toEqual({
      'media.volume_scale': '0.0',
    });
  });
  it('has no launch-level mute for WebKit', () => {
    expect(quietLaunchOptions('webkit')).toEqual({});
  });
});

/** What the page under test sees, evaluated inside a real browser. */
async function probe(browser: Browser) {
  const context = await browser.newContext();
  await context.addInitScript(quietMediaInitScript);
  const page = await context.newPage();
  await page.setContent('<audio id="a" autoplay></audio>');
  const out = await page.evaluate(async () => {
    const events: string[] = [];
    const a = document.getElementById('a') as HTMLAudioElement;
    const b = new Audio();
    const c = document.createElement('video');
    const seen = { html: a.muted, script: b.muted, created: c.muted };
    a.addEventListener('volumechange', () => events.push('vc'));
    a.muted = true; // the page's own change
    const afterSet = a.muted;
    a.muted = true; // no change, no event
    a.muted = false;
    await new Promise((r) => setTimeout(r, 50));
    const w = window as unknown as { AudioContext: typeof AudioContext };
    const ctx = new w.AudioContext();
    const dest = ctx.destination as unknown as GainNode;
    const live = { isGain: typeof dest.gain === 'object', gain: dest.gain?.value };
    const off = new OfflineAudioContext(1, 4410, 44100);
    const osc = off.createOscillator();
    osc.connect(off.destination);
    osc.start();
    const buf = await off.startRendering();
    const offlineNonZero = buf.getChannelData(0).some((v) => v !== 0);
    return { seen, afterSet, events, live, offlineNonZero, final: a.muted };
  });
  await context.close();
  return out;
}

const engines = { chromium, firefox, webkit };
for (const [name, type] of Object.entries(engines)) {
  describe(`quietMediaInitScript in ${name}`, () => {
    let browser: Browser | undefined;
    beforeAll(async () => {
      try {
        browser = await type.launch();
      } catch {
        browser = undefined; // engine not installed here
      }
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('is invisible to the page, silent in fact', async (ctx) => {
      if (!browser) return ctx.skip();
      const r = await probe(browser);
      expect(r.seen).toEqual({ html: false, script: false, created: false });
      expect(r.afterSet).toBe(true);
      expect(r.final).toBe(false);
      // one event per real change (false->true, true->false), none spurious
      expect(r.events).toEqual(['vc', 'vc']);
      expect(r.live).toEqual({ isGain: true, gain: 0 });
      expect(r.offlineNonZero).toBe(true);
    }, 30_000);
  });
}

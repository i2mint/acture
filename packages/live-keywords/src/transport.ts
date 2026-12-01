/**
 * Ready-made bindings for media-transport voice control: play, pause,
 * next, previous, each with a few synonyms. Plain data: copy, edit, or
 * layer a user map over it.
 */

import type { LiveBinding } from 'acture-live';

/** The transport verbs and the words that trigger each by default. Common
 *  words ("go", "back", "wait") are left out on purpose: without a wake word,
 *  every word of ordinary speech (or of a coach's video) can false-trigger. */
export const TRANSPORT_WORDS = {
  play: ['play', 'resume'],
  pause: ['pause', 'stop'],
  next: ['next', 'skip'],
  previous: ['previous', 'go back'],
} as const satisfies Record<string, readonly string[]>;

export type TransportVerb = keyof typeof TRANSPORT_WORDS;

/**
 * Bindings for the transport verbs your app has commands for.
 *
 * ```ts
 * transportBindings({ play: 'player.play', pause: 'player.pause',
 *                     next: 'player.next', previous: 'player.previous' })
 * ```
 *
 * `words` replaces the trigger words of a verb; `source` restricts the
 * bindings to one source name (default `'voice'`).
 */
export function transportBindings(
  commands: Partial<Record<TransportVerb, string>>,
  options: {
    words?: Partial<Record<TransportVerb, readonly string[]>>;
    source?: string;
  } = {},
): LiveBinding[] {
  const source = options.source ?? 'voice';
  const out: LiveBinding[] = [];
  for (const verb of Object.keys(TRANSPORT_WORDS) as TransportVerb[]) {
    const command = commands[verb];
    if (!command) continue;
    out.push({ on: options.words?.[verb] ?? TRANSPORT_WORDS[verb], source, command });
  }
  return out;
}

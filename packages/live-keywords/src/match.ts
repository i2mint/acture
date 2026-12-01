/**
 * Pure keyword matching over recogniser transcripts. Engines that produce
 * text (a speech recogniser) use this to turn a transcript into keyword
 * detections; engines that spot keywords directly (a KWS model) do not
 * need it.
 */

/** Lowercase, strip punctuation, collapse whitespace: the form keywords and
 *  transcripts are compared in. Keeps letters and digits of any script. */
export function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip diacritics after decomposition
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One keyword occurrence in a transcript. */
export interface KeywordMatch {
  /** The keyword as given (not normalised): this is the event label. */
  readonly keyword: string;
  /** Token index of the occurrence in the normalised transcript. */
  readonly at: number;
}

/**
 * Find every occurrence of each keyword (single words or multi-word
 * phrases) in a transcript, on token boundaries, in transcript order.
 * Longer phrases win over shorter ones that start at the same token, so
 * "next set" is not also reported as "next" when both are keywords.
 */
export function matchKeywords(
  transcript: string,
  keywords: readonly string[],
): KeywordMatch[] {
  const tokens = normalizePhrase(transcript).split(' ').filter(Boolean);
  const phrases = keywords
    .map((keyword) => ({ keyword, tokens: normalizePhrase(keyword).split(' ').filter(Boolean) }))
    .filter((p) => p.tokens.length > 0)
    .sort((a, b) => b.tokens.length - a.tokens.length);
  const out: KeywordMatch[] = [];
  let i = 0;
  while (i < tokens.length) {
    const hit = phrases.find((p) => p.tokens.every((t, k) => tokens[i + k] === t));
    if (hit) {
      out.push({ keyword: hit.keyword, at: i });
      i += hit.tokens.length;
    } else {
      i += 1;
    }
  }
  return out;
}

/**
 * The picture convention for command results: an ok value shaped
 * `{ ..., media: [{ data: <base64>, mediaType: 'image/…' }] }` carries pictures, which the
 * AI-tool and MCP projections send to the model as pictures and not as base64 text. A `media`
 * field of any other shape is ordinary data.
 */

export interface MediaItem {
  /** Base64, without a `data:` prefix (one is removed). */
  data: string;
  mediaType: string;
}

const DATA_URL_PREFIX = /^data:[^,]*;base64,/;

const isPicture = (m: unknown): m is MediaItem => {
  const item = m as Partial<MediaItem> | null;
  if (typeof item?.data !== 'string' || typeof item.mediaType !== 'string' || !item.mediaType.startsWith('image/')) return false;
  return !item.data.startsWith('data:') || DATA_URL_PREFIX.test(item.data);
};

/** The value without `media`, and the pictures; `undefined` when the value carries none. */
export function splitMedia(value: unknown): { rest: Record<string, unknown>; media: MediaItem[] } | undefined {
  const media = (value as { media?: unknown } | null | undefined)?.media;
  if (!Array.isArray(media) || media.length === 0 || !media.every(isPicture)) return undefined;
  const { media: _taken, ...rest } = value as Record<string, unknown>;
  return { rest, media: media.map(({ data, mediaType }) => ({ data: data.replace(DATA_URL_PREFIX, ''), mediaType })) };
}

/**
 * The picture convention for command results: an ok value shaped
 * `{ ..., media: [{ data: <base64>, mediaType: 'image/…' }] }` carries pictures, which
 * go to the model as pictures and not as base64 text. `acture-mcp-server` reads the same
 * shape. A `media` field of any other shape is ordinary data.
 */

export interface MediaItem {
  data: string;
  mediaType: string;
}

const isPicture = (m: unknown): m is MediaItem => {
  const item = m as Partial<MediaItem> | null;
  return typeof item?.data === 'string' && typeof item.mediaType === 'string' && item.mediaType.startsWith('image/');
};

/** The value without `media`, and the pictures; `undefined` when the value carries none. */
export function splitMedia(value: unknown): { rest: Record<string, unknown>; media: MediaItem[] } | undefined {
  const media = (value as { media?: unknown } | null | undefined)?.media;
  if (!Array.isArray(media) || media.length === 0 || !media.every(isPicture)) return undefined;
  const { media: _taken, ...rest } = value as Record<string, unknown>;
  return { rest, media };
}

import { describe, expect, it } from 'vitest';
import { splitMedia } from './index.js';

const png = (data: string) => ({ data, mediaType: 'image/png' });

describe('splitMedia', () => {
  it('takes the pictures out and keeps the rest', () => {
    expect(splitMedia({ n: 1, media: [png('QUJD')] })).toEqual({ rest: { n: 1 }, media: [png('QUJD')] });
  });

  it('removes a base64 data: prefix', () => {
    expect(splitMedia({ media: [png('data:image/png;base64,QUJD')] })!.media).toEqual([png('QUJD')]);
  });

  it.each([
    ['no media', { n: 1 }],
    ['an empty list', { media: [] }],
    ['another shape', { media: [{ url: 'x' }] }],
    ['a non-picture', { media: [{ data: 'QUJD', mediaType: 'audio/wav' }] }],
    ['a data URL that is not base64', { media: [png('data:image/svg+xml,<svg/>')] }],
    ['not an object', 'media'],
    ['nothing', undefined],
  ])('leaves %s alone', (_what, value) => {
    expect(splitMedia(value)).toBeUndefined();
  });
});

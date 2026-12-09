import { describe, expect, it } from 'vitest';
import { err, ok } from 'acture';
import { formatToolResponse } from './tools.js';

describe('pictures in results', () => {
  it('become image items beside the rest of the value', () => {
    const { content } = formatToolResponse(ok({ frame: 3, media: [{ data: 'QUJD', mediaType: 'image/png' }] }));
    expect(content).toHaveLength(2);
    expect(JSON.parse((content[0] as { text: string }).text)).toEqual({ frame: 3 });
    expect(content[1]).toEqual({ type: 'image', data: 'QUJD', mimeType: 'image/png' });
  });

  it('are left alone when the shape is not the convention, or the result is an error', () => {
    const other = formatToolResponse(ok({ media: ['a.png'] }));
    expect(other.content).toHaveLength(1);
    expect((other.content[0] as { text: string }).text).toContain('a.png');
    expect(formatToolResponse(err('x', 'y', { media: [{ data: 'a', mediaType: 'image/png' }] })).content).toHaveLength(1);
  });
});

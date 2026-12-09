/** Pictures in results, through the real SDK loop: what the model is sent on the next step. */
import { describe, expect, it } from 'vitest';
import { createRegistry, defineCommand, ok } from 'acture';
import { generateText, isStepCount } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { toAITools, type ToAIToolsOptions } from './index.js';

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
const step = (content: unknown[], reason: string) => ({ content, usage, finishReason: { unified: reason }, warnings: [] });

async function sentBack(value: unknown, options?: ToAIToolsOptions) {
  const registry = createRegistry();
  registry.register(defineCommand({ id: 'cam.shot', title: 'Shot', execute: () => ok(value) }));
  const model = new MockLanguageModelV4({
    doGenerate: [step([{ type: 'tool-call', toolCallId: 'c', toolName: 'cam_shot', input: '{}' }], 'tool-calls'), step([{ type: 'text', text: 'ok' }], 'stop')] as never,
  });
  await generateText({ model, prompt: 'p', tools: toAITools(registry, options), stopWhen: isStepCount(2) });
  const tool = model.doGenerateCalls[1]!.prompt.find((m) => m.role === 'tool')!;
  return (tool.content[0] as unknown as { output: { type: string; value: unknown } }).output;
}

const picture = { data: 'QUJD', mediaType: 'image/png' };

describe('pictures in results', () => {
  it('by default sends the rest as text and each picture as image-data, which SDK 6 reads too', async () => {
    const out = await sentBack({ frame: 3, media: [picture] });
    // SDK 7 hands the provider its own `file` form of it.
    expect(JSON.stringify(out.value)).toContain('QUJD');
    expect((out.value as unknown[])[1]).toMatchObject({ type: 'file', mediaType: 'image/png' });
  });

  it("sends file parts with media: 'file'", async () => {
    const out = await sentBack({ frame: 3, media: [picture] }, { media: 'file' });
    expect(out.type).toBe('content');
    const [text, file] = out.value as [{ text: string }, unknown];
    expect(JSON.parse(text.text)).toEqual({ ok: true, value: { frame: 3 } });
    expect(file).toMatchObject({ type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'QUJD' } });
  });

  it.each([
    ['no media', { n: 1 }, undefined],
    ['a media field of another shape', { media: [{ url: 'x' }] }, undefined],
    ['a non-picture', { media: [{ data: 'QUJD', mediaType: 'audio/wav' }] }, undefined],
    ['media: false', { media: [picture] }, { media: false as const }],
  ])('leaves %s as JSON', async (_what, value, options) => {
    expect(await sentBack(value, options)).toEqual({ type: 'json', value: { ok: true, value } });
  });

  it('serialises a result without pictures as the SDK does, also from history', async () => {
    class Point {
      x = 1;
      toJSON() {
        return { pt: this.x };
      }
    }
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'cam.shot', title: 'Shot', execute: () => ok({ at: new Point(), gone: undefined }) }));
    const tool = toAITools(registry)['cam_shot'] as unknown as { toModelOutput: (a: unknown) => unknown };
    const output = { ok: true, value: { at: new Point(), gone: undefined } };
    expect(tool.toModelOutput({ toolCallId: 'c', input: {}, output })).toStrictEqual({ type: 'json', value: { ok: true, value: { at: { pt: 1 } } } });
  });

  it('passes the output through under AI SDK 5, which hands it over unwrapped', () => {
    const registry = createRegistry();
    registry.register(defineCommand({ id: 'cam.shot', title: 'Shot', execute: () => ok(1) }));
    const tool = toAITools(registry)['cam_shot'] as unknown as { toModelOutput: (o: unknown) => unknown };
    const output = { ok: true, value: { media: [picture] } };
    expect(tool.toModelOutput(output)).toEqual({ type: 'json', value: output });
  });
});

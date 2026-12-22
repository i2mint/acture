import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jsonlStore } from './node.js';
import { runCases } from './run.js';

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'acture-eval-'));
  path = join(dir, 'deep', 'results.jsonl');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const line = (key: string, value: unknown = 1) => `${JSON.stringify({ key, value })}\n`;

describe('jsonlStore', () => {
  it('holds nothing before the file exists, and makes its folder on the first write', async () => {
    const store = jsonlStore(path);
    expect(await store.keys()).toEqual(new Set());
    await store.append({ key: 'a', value: { n: 1, text: 'two\nlines\u2028' } });
    expect(await jsonlStore(path).records()).toEqual([{ key: 'a', value: { n: 1, text: 'two\nlines\u2028' } }]);
  });

  it('keeps every record of many writes made at once, each on its own line', async () => {
    const store = jsonlStore<string>(path);
    const big = 'x'.repeat(200_000);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.append({ key: String(i), value: big })));
    expect((await store.records()).map((r) => r.key)).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
  });

  it('drops a last line cut short, and writes the next record on a line of its own', async () => {
    const store = jsonlStore(path);
    await store.append({ key: 'a', value: 'é' });
    await writeFile(path, `${line('a', 'é')}{"key":"b","val`);
    const again = jsonlStore(path);
    expect(await again.keys()).toEqual(new Set(['a']));
    await again.append({ key: 'c', value: 3 });
    expect(await readFile(path, 'utf8')).toBe(line('a', 'é') + line('c', 3));
  });

  it('keeps a whole last record that lacks only its newline', async () => {
    await jsonlStore(path).append({ key: 'a', value: 1 });
    await writeFile(path, line('a').trimEnd());
    const store = jsonlStore(path);
    await store.append({ key: 'b', value: 1 });
    expect(await store.keys()).toEqual(new Set(['a', 'b']));
  });

  it('refuses a bad line that is not the last, naming it', async () => {
    await jsonlStore(path).append({ key: 'a', value: 1 });
    await writeFile(path, `${line('a')}nonsense\n${line('b')}`);
    await expect(jsonlStore(path).keys()).rejects.toThrow('line 2');
  });

  it('leaves a file that is not a results file as it is', async () => {
    for (const [i, content] of ['my notes', '{"precious":[1,2,3]}', 'my notes\n', '[\n  1\n]'].entries()) {
      const other = join(dir, `other-${i}.json`);
      await writeFile(other, content);
      await expect(jsonlStore(other).keys()).rejects.toThrow('not a result record');
      await expect(jsonlStore(other).append({ key: 'a', value: 1 })).rejects.toThrow('not a result record');
      expect(await readFile(other, 'utf8')).toBe(content);
    }
  });

  it('mends a line cut short after it has already written, whatever order the record had', async () => {
    const store = jsonlStore(path);
    await store.append({ value: 1, key: 'a' });
    expect(await readFile(path, 'utf8')).toBe(line('a')); // the key first, however the record was written
    await writeFile(path, `${line('a')}{"ke`);
    await store.append({ key: 'b', value: 1 });
    expect(await readFile(path, 'utf8')).toBe(line('a') + line('b'));
  });

  it('keeps large records whole when two stores write one file', async () => {
    const [one, two] = [jsonlStore<string>(path), jsonlStore<string>(`${dir}/deep/../deep/results.jsonl`)];
    const big = 'x'.repeat(1_500_000);
    await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((key, i) => (i % 2 ? two : one).append({ key, value: big })));
    expect((await one.records()).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('refuses a key that is not a string', async () => {
    await expect(jsonlStore(path).append({ key: 7 as unknown as string, value: 1 })).rejects.toThrow(TypeError);
    expect(await jsonlStore(path).keys()).toEqual(new Set());
  });

  it('goes on writing after a value JSON cannot hold', async () => {
    const store = jsonlStore<unknown>(path);
    await expect(store.append({ key: 'a', value: 1n })).rejects.toThrow(TypeError);
    await store.append({ key: 'b', value: 1 });
    expect(await store.keys()).toEqual(new Set(['b']));
  });

  it('goes on writing after a write that failed', async () => {
    const store = jsonlStore(path);
    await writeFile(join(dir, 'deep'), 'a file where the folder should be');
    await expect(store.append({ key: 'a', value: 1 })).rejects.toThrow();
    await rm(join(dir, 'deep'));
    await store.append({ key: 'b', value: 1 });
    expect(await store.keys()).toEqual(new Set(['b']));
  });

  it('lets a second run skip what the first one finished', async () => {
    const cases = ['a', 'b', 'c'].map((id) => ({ id, arm: { id: 'base' }, request: id, system: () => '', trial: 0 }));
    const run = async (c: { id: string }) => c.id;
    await runCases({ cases, run, store: jsonlStore<string>(path), limit: 2 });
    expect(await runCases({ cases, run, store: jsonlStore<string>(path) })).toMatchObject({ done: 1, skipped: 2 });
  });
});

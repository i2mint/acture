import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('keeps them whole through a link to the file or its folder too, made yet or not', async () => {
    const big = 'x'.repeat(1_500_000);
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    await mkdir(join(dir, 'deep'));
    await symlink(join('deep', 'results.jsonl'), join(dir, 'link.jsonl'));
    await symlink(join(dir, 'deep'), join(dir, 'folder'));
    const stores = [path, join(dir, 'link.jsonl'), join(dir, 'folder', 'results.jsonl')].map((p) => jsonlStore<string>(p));
    for (const round of [1, 2]) { // the file is made in the first
      await Promise.all(keys.map((key, i) => stores[i % 3]!.append({ key: `${key}${round}`, value: big })));
    }
    expect((await stores[0]!.records()).map((r) => r.key)).toEqual([1, 2].flatMap((round) => keys.map((key) => key + round)));
  });

  it('keeps them whole through a relative link, reached through a linked folder, to a file not made yet', async () => {
    const big = 'x'.repeat(1_500_000);
    await mkdir(join(dir, 'a', 'sub'), { recursive: true });
    await symlink(join('..', 'real.jsonl'), join(dir, 'a', 'sub', 'link.jsonl'));
    await symlink(join(dir, 'a', 'sub'), join(dir, 'folder'));
    const store = jsonlStore<string>(join(dir, 'folder', 'link.jsonl'));
    const early = ['a', 'b'].map((key) => store.append({ key, value: big }));
    while (!existsSync(join(dir, 'a', 'real.jsonl'))) await new Promise((r) => setTimeout(r, 1));
    await Promise.all([...early, ...['c', 'd'].map((key) => store.append({ key, value: big }))]);
    expect((await jsonlStore(join(dir, 'a', 'real.jsonl')).records()).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('writes a record where the link led when it was given', async () => {
    const big = 'x'.repeat(1_500_000);
    const [old, next, link] = ['old.jsonl', 'next.jsonl', 'link.jsonl'].map((name) => join(dir, name)) as [string, string, string];
    await symlink(old, link);
    const store = jsonlStore<string>(link);
    const early = ['a', 'b', 'c'].map((key) => store.append({ key, value: big }));
    await rm(link);
    await symlink(next, link);
    await Promise.all([...early, ...['d', 'e'].map((key) => store.append({ key, value: big }))]);
    expect([await jsonlStore(old).keys(), await jsonlStore(next).keys()]).toEqual([new Set(['a', 'b', 'c']), new Set(['d', 'e'])]);
  });

  it('keeps them whole when two names differ only in a way the file system does not tell apart', async () => {
    await writeFile(join(dir, 'Probe'), '');
    const isOne = existsSync(join(dir, 'probe')); // macOS and Windows, mostly
    const big = 'x'.repeat(1_500_000);
    const stores = ['results.jsonl', isOne ? 'Results.jsonl' : 'results.jsonl'].map((name) => jsonlStore<string>(join(dir, name)));
    await Promise.all(['a', 'b', 'c', 'd'].map((key, i) => stores[i % 2]!.append({ key, value: big })));
    expect((await stores[0]!.records()).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps them whole when two copies of this module write one file', async () => {
    vi.resetModules();
    const copy = await import('./node.js');
    expect(copy.jsonlStore).not.toBe(jsonlStore);
    const stores = [jsonlStore<string>(path), copy.jsonlStore<string>(path)];
    const big = 'x'.repeat(1_500_000);
    await Promise.all(['a', 'b', 'c', 'd'].map((key, i) => stores[i % 2]!.append({ key, value: big })));
    expect((await stores[0]!.records()).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('removes exactly the line cut short when an earlier line holds bytes that are no text', async () => {
    const damaged = Buffer.concat([Buffer.from('{"key":"a","value":"'), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('"}\n')]);
    await mkdir(join(dir, 'deep'));
    await writeFile(path, damaged);
    await appendFile(path, '{"key":"b","val');
    const store = jsonlStore(path);
    await store.append({ key: 'c', value: 3 });
    expect(await readFile(path)).toEqual(Buffer.concat([damaged, Buffer.from(line('c', 3))]));
    expect(await store.keys()).toEqual(new Set(['a', 'c']));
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

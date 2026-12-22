/**
 * acture-eval/node: what needs Node. For now, a result store on disk, so a run
 * stopped part way (or killed) goes on from where it was.
 */

import { appendFile, mkdir, open, readFile, truncate } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { EvalRecord, ResultStore } from './run.js';

export interface JsonlStore<T> extends ResultStore<T> {
  /** Every record in the file, in the order written; a key written twice appears twice. */
  records(): Promise<EvalRecord<T>[]>;
}

/** How a line this store writes begins: what tells a line cut short from a file that was never ours. */
const LINE_HEAD = '{"key":"';

/** One writing queue per resolved path, shared by every store on it (a symlink counts as another path). */
const files = new Map<string, { queue: Promise<unknown>; checked: boolean }>();

/**
 * One JSON record per line in `path`, made (with its folder) on the first
 * write. Values come back as JSON keeps them.
 *
 * A last line cut short by a killed process is not a record: its case runs
 * again, and the next write removes it. Anything else that is not a record is
 * an error, and the file is left as it is. One process at a time may write a
 * file.
 */
export function jsonlStore<T>(path: string): JsonlStore<T> {
  const file = resolve(path);
  const shared = files.get(file) ?? { queue: Promise.resolve(), checked: false };
  files.set(file, shared);

  const text = async (): Promise<string> => {
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  };

  const parse = (line: string): EvalRecord<T> | undefined => {
    try {
      const record = JSON.parse(line) as EvalRecord<T> | null;
      return typeof record?.key === 'string' ? record : undefined;
    } catch {
      return undefined;
    }
  };

  /** The file's records, and where a line cut short starts, if it ends in one. */
  const scan = async (): Promise<{ records: EvalRecord<T>[]; cutAt?: number; open: boolean }> => {
    const content = await text();
    const lines = content.split('\n');
    const last = lines.pop()!; // what follows the last newline: nothing, unless a write was cut short
    const bad = (i: number) => new Error(`${path}, line ${i + 1}: not a result record`);
    const records = lines.flatMap((line, i) => {
      if (line.trim() === '') return [];
      const record = parse(line);
      if (!record) throw bad(i);
      return [record];
    });
    if (last === '') return { records, open: false };
    const tail = parse(last);
    if (tail) return { records: [...records, tail], open: true };
    if (!last.startsWith(LINE_HEAD) && !LINE_HEAD.startsWith(last)) throw bad(lines.length);
    return { records, cutAt: Buffer.byteLength(content.slice(0, content.length - last.length)), open: true };
  };

  const endsOnALine = async (): Promise<boolean> => {
    let handle;
    try {
      handle = await open(file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
    try {
      const { size } = await handle.stat();
      if (size === 0) return true;
      const byte = Buffer.alloc(1);
      await handle.read(byte, 0, 1, size - 1);
      return byte[0] === 0x0a;
    } finally {
      await handle.close();
    }
  };

  /** End the file on a whole line before adding one; refuse a file that is not one of ours. */
  const mend = async (): Promise<void> => {
    await mkdir(dirname(file), { recursive: true });
    if (shared.checked && (await endsOnALine())) return;
    const { cutAt, open: unended } = await scan();
    if (cutAt !== undefined) await truncate(file, cutAt);
    else if (unended) await appendFile(file, '\n');
    shared.checked = true;
  };

  const records = async () => (await scan()).records;

  return {
    records,
    keys: async () => new Set((await records()).map((r) => r.key)),
    append: async ({ key, value }) => {
      if (typeof key !== 'string') throw new TypeError(`a record's key must be a string, not ${typeof key}`);
      const line = `${JSON.stringify({ key, value })}\n`; // the key first: see LINE_HEAD
      const written = shared.queue.then(async () => {
        await mend();
        await appendFile(file, line);
      });
      shared.queue = written.catch(() => {}); // one failed write must not fail those after it
      return written;
    },
  };
}

/**
 * acture-eval/node: what needs Node. For now, a result store on disk, so a run
 * stopped part way (or killed) goes on from where it was.
 */

import { appendFile, mkdir, readFile, truncate } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { EvalRecord, ResultStore } from './run.js';

export interface JsonlStore<T> extends ResultStore<T> {
  /** Every record in the file, in the order written; a key written twice appears twice. */
  records(): Promise<EvalRecord<T>[]>;
}

/**
 * One JSON record per line in `path`, made (with its folder) on the first
 * write. Values come back as JSON keeps them.
 *
 * A last line cut short by a killed process is not a record: its case runs
 * again, and the next write removes it. A bad line anywhere else is an error.
 * One process at a time may write a file.
 */
export function jsonlStore<T>(path: string): JsonlStore<T> {
  let queue: Promise<unknown> = Promise.resolve();
  // Whether the file is known to end in a newline; unknown again after a failed write.
  let clean = false;

  const text = async (): Promise<string> => {
    try {
      return await readFile(path, 'utf8');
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

  const records = async (): Promise<EvalRecord<T>[]> => {
    const lines = (await text()).split('\n');
    const last = lines.pop()!; // what follows the last newline: nothing, unless a write was cut short
    const found = lines.flatMap((line, i) => {
      if (line.trim() === '') return [];
      const record = parse(line);
      if (!record) throw new Error(`${path}, line ${i + 1}: not a result record`);
      return [record];
    });
    const tail = parse(last);
    return tail ? [...found, tail] : found;
  };

  /** End the file on a whole line before adding one. */
  const mend = async (): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    const content = await text();
    if (content === '' || content.endsWith('\n')) return;
    const start = content.lastIndexOf('\n') + 1;
    if (parse(content.slice(start))) await appendFile(path, '\n');
    else await truncate(path, Buffer.byteLength(content.slice(0, start)));
  };

  return {
    records,
    keys: async () => new Set((await records()).map((r) => r.key)),
    append: async (record) => {
      const line = `${JSON.stringify(record)}\n`;
      const written = queue.then(async () => {
        if (!clean) await mend();
        clean = false;
        await appendFile(path, line);
        clean = true;
      });
      queue = written.catch(() => {}); // one failed write must not fail those after it
      return written;
    },
  };
}

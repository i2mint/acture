import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UsageError, define, helpText, runCli } from './index.js';

const log: string[] = [];
const ops = [
  define({
    name: 'search',
    description: 'Find notes containing every given word.',
    input: { query: z.string().describe('Words that must all appear.'), limit: z.coerce.number().int().positive().optional().describe('At most this many.') },
    positional: 'query',
    joined: true,
    effect: 'read',
    run: (i, host: { store?: string }) => ({ query: i.query, limit: i.limit, store: host.store }),
  }),
  define({
    name: 'tag',
    description: 'Replace the tags of a note.',
    input: { id: z.string().min(1), tags: z.array(z.string()).optional(), force: z.boolean().optional() },
    positional: 'id',
    effect: 'write',
    run: (i) => i,
  }),
  define({ name: 'boom', description: 'Always fails, to see the exit code.', input: {}, effect: 'destructive', run: () => { throw new Error('nope'); } }),
  define({ name: 'strict', description: 'Throws a usage error of its own.', input: {}, effect: 'read', run: () => { throw new UsageError('bad combination'); } }),
];
const globals = { store: { type: 'string' as const, description: 'where the notes are', placeholder: 'file|url' } };

async function cli(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(ops, argv, { name: 'notes', summary: 'a tiny tool', globals, stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr, json: stdout.startsWith('{') ? JSON.parse(stdout) : undefined, err: stderr ? JSON.parse(stderr) : undefined };
}

describe('runCli', () => {
  it('turns flags and a joined bare argument into the typed input, and prints JSON', async () => {
    const r = await cli('search', 'two', 'words', '--limit', '3', '--store', 'f.json');
    expect(r.code).toBe(0);
    expect(r.json).toEqual({ query: 'two words', limit: 3, store: 'f.json' });
  });
  it('reads kebab-case flags, comma separated arrays (empty clears) and boolean flags', async () => {
    expect((await cli('tag', 'n1', '--tags', 'a, b', '--force')).json).toEqual({ id: 'n1', tags: ['a', 'b'], force: true });
    expect((await cli('tag', 'n1', '--tags', '')).json).toEqual({ id: 'n1', tags: [] });
  });
  it('exit 2 for usage mistakes: unknown command or flag, bad value, extra bare argument, flag before command', async () => {
    for (const argv of [['nope'], ['tag', 'n1', '--bogus'], ['search', 'x', '--limit', '-2'], ['tag', 'a', 'b'], ['--store', 'x'], ['strict']]) {
      const r = await cli(...argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.err.error).toBeTruthy();
    }
    expect((await cli('search', 'x', '--limit', '-2')).err.error).toContain('--limit');
  });
  it('exit 1 for a failure of the operation, with the message on stderr', async () => {
    const r = await cli('boom');
    expect([r.code, r.err.error, r.stdout]).toEqual([1, 'nope', '']);
  });
  it('help: no command is exit 2, --help and help are exit 0 and list every command and flag', async () => {
    expect((await cli()).code).toBe(2);
    for (const argv of [['--help'], ['help'], ['tag', '--help']]) {
      const r = await cli(...argv);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('search <query>');
      expect(r.stdout).toContain('--limit');
      expect(r.stdout).toContain('--store <file|url>');
    }
  });
  it('builds the host from the global flags', async () => {
    let stdout = '';
    await runCli(ops, ['search', 'x'], { name: 'notes', globals, host: (g) => ({ store: `opened:${g.store ?? 'default'}` }), stdout: (t) => (stdout += t) });
    expect(JSON.parse(stdout).store).toBe('opened:default');
  });
});

describe('helpText', () => {
  it('describes every operation and its inputs', () => {
    const text = helpText(ops, { name: 'notes' });
    for (const op of ops) expect(text).toContain(op.description);
  });
});

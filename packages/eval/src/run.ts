/**
 * The runner: a few cases at a time, one record per finished case, and a
 * second call picks up where the first one stopped.
 */

import type { EvalCase } from './types.js';

/** One finished case, as the store keeps it. */
export interface EvalRecord<T> {
  readonly key: string;
  readonly value: T;
}

/** Where finished cases are kept between runs. */
export interface ResultStore<T> {
  /** The keys already held; those cases are skipped. */
  keys(): Promise<ReadonlySet<string>>;
  /** Called for several cases at once, up to the run's `concurrency`. */
  append(record: EvalRecord<T>): Promise<void>;
}

/** A store that lasts as long as the process. */
export function memoryStore<T>(
  initial: readonly EvalRecord<T>[] = [],
): ResultStore<T> & { readonly records: readonly EvalRecord<T>[] } {
  const records = [...initial];
  return {
    records,
    keys: async () => new Set(records.map((r) => r.key)),
    append: async (record) => void records.push(record),
  };
}

/** How far a run has got, counting only this call's cases. */
export interface Progress {
  readonly done: number;
  readonly failed: number;
}

export interface RunCasesOptions<T, C extends EvalCase = EvalCase> {
  cases: readonly C[];
  /** What to do with a case; its value is what the store keeps. */
  run: (evalCase: C) => Promise<T>;
  store: ResultStore<T>;
  /** Names a case in the store. Must be unique and stay the same between runs.
   *  Default: {@link defaultCaseKey}, which knows an arm by its id only: give a
   *  changed arm a new id, or its old results are kept. */
  caseKey?: (evalCase: C) => string;
  /** Cases in flight at once. Default 4. */
  concurrency?: number;
  /** Start at most this many cases in this call. Cases are taken in order, so
   *  ones that always fail come up again each time. */
  limit?: number;
  /** Asked before each case starts; a string stops the run and is the reason.
   *  Cases in flight still finish and are kept. */
  shouldStop?: (progress: Progress) => string | undefined | Promise<string | undefined>;
  onRecord?: (record: EvalRecord<T>, evalCase: C) => void | Promise<void>;
}

export interface RunSummary {
  readonly done: number;
  /** Cases the store already held. */
  readonly skipped: number;
  /** Cases whose `run` threw. They are not stored, so the next call retries them. */
  readonly failed: readonly { readonly key: string; readonly error: unknown }[];
  /** Cases never started, because of `limit` or `shouldStop`. */
  readonly remaining: number;
  readonly stopped?: string;
}

/** `arm/request#trial`. */
export function defaultCaseKey({ arm, id, trial }: EvalCase): string {
  return `${arm.id}/${id}#${trial}`;
}

/**
 * Run the cases the store does not hold yet.
 *
 * A `run` that throws costs its own case only. An error from the store,
 * `shouldStop` or `onRecord` ends the whole run: nothing new starts, the cases
 * in flight finish, and the error is thrown.
 */
export async function runCases<T, C extends EvalCase = EvalCase>(options: RunCasesOptions<T, C>): Promise<RunSummary> {
  const { cases, run, store, caseKey = defaultCaseKey, concurrency = 4, limit = Infinity, shouldStop, onRecord } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a whole number from 1, not ${concurrency}`);
  }
  if (!(limit >= 0)) throw new RangeError(`limit must be 0 or more, not ${limit}`);

  const keyed = new Map<string, C>();
  for (const evalCase of cases) {
    const key = caseKey(evalCase);
    if (keyed.has(key)) throw new Error(`Two cases share the key "${key}"`);
    keyed.set(key, evalCase);
  }
  const held = await store.keys();
  const todo = [...keyed].filter(([key]) => !held.has(key));
  const batch = todo.slice(0, limit);

  const failed: { key: string; error: unknown }[] = [];
  let started = 0;
  let done = 0;
  let stopped: string | undefined;
  let broken: { error: unknown } | undefined;
  const open = () => started < batch.length && stopped === undefined && !broken;

  async function attempt(key: string, evalCase: C): Promise<void> {
    let value: T;
    try {
      value = await run(evalCase);
    } catch (error) {
      failed.push({ key, error });
      return;
    }
    const record = { key, value };
    await store.append(record);
    done += 1;
    await onRecord?.(record, evalCase);
  }

  async function worker(): Promise<void> {
    try {
      while (open()) {
        const reason = await shouldStop?.({ done, failed: failed.length });
        if (reason !== undefined) stopped ??= reason;
        // Another worker may have taken the last case, or stopped, meanwhile.
        if (!open()) return;
        const [key, evalCase] = batch[started++]!;
        await attempt(key, evalCase);
      }
    } catch (error) {
      broken ??= { error };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker));
  if (broken) throw (broken as { error: unknown }).error;
  return {
    done,
    skipped: keyed.size - todo.length,
    failed,
    remaining: todo.length - started,
    ...(stopped === undefined ? {} : { stopped }),
  };
}

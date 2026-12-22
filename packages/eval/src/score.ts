/**
 * Scores over a run's tool calls, by code and with no judge model. They say
 * whether the model called the right commands; whether the app ended up in the
 * right state is the app's own check over `RunOutput.state`.
 */

import type { ToolCall } from './types.js';

/** A call the model should make. */
export interface ExpectedCall {
  readonly command: string;
  /** What the input must contain. Objects may hold more fields than named here;
   *  arrays must have the same length. Omitted: any input. */
  readonly input?: unknown;
}

/**
 * Counts for one run. Every call lands in exactly one of `matched`, `extra`,
 * `unknownTool`, `invalidInput` and `failed`; `missing` counts expected calls
 * that no successful call answered.
 */
export type CallScore = {
  matched: number;
  /** Succeeded, but answers no expected call (a lookup on the way, or a stray edit). */
  extra: number;
  /** Named a tool the arm does not have. */
  unknownTool: number;
  /** Refused by the command's params schema. */
  invalidInput: number;
  /** Any other error result. */
  failed: number;
  missing: number;
};

/** Compare a run's calls with the expected ones. Order does not matter. */
export function scoreCalls(calls: readonly ToolCall[], expected: readonly ExpectedCall[]): CallScore {
  const score: CallScore = { matched: 0, extra: 0, unknownTool: 0, invalidInput: 0, failed: 0, missing: 0 };
  const succeeded: ToolCall[] = [];
  for (const call of calls) {
    if (call.commandId === undefined) score.unknownTool += 1;
    else if (call.result.ok) succeeded.push(call);
    else if (call.result.error.code === 'invalid_params') score.invalidInput += 1;
    else score.failed += 1;
  }
  score.matched = countPairs(
    expected,
    succeeded,
    (want, call) => want.command === call.commandId && contains(call.input === undefined ? {} : call.input, want.input),
  );
  score.extra = succeeded.length - score.matched;
  score.missing = expected.length - score.matched;
  return score;
}

/** What each kind of mistake costs. No defaults: a stray read and a stray
 *  delete are not the same mistake, and only the app knows which it has. */
export type CallCosts = Readonly<Record<Exclude<keyof CallScore, 'matched'>, number>>;

/** The run's mistakes, each weighed by its cost. */
export function callCost(score: CallScore, costs: CallCosts): number {
  return (Object.keys(costs) as (keyof CallCosts)[]).reduce((sum, kind) => sum + score[kind] * costs[kind], 0);
}

/** The mean of every metric per group (an arm, a request), with the group's size.
 *  Groups come sorted by name: the order cases finish in is not stable. */
export function meanBy<R, M extends Record<string, number>>(
  rows: readonly R[],
  groupOf: (row: R) => string,
  metricsOf: (row: R) => M,
): { group: string; n: number; mean: M }[] {
  const groups = new Map<string, M[]>();
  let names: string[] | undefined;
  for (const row of rows) {
    const group = groupOf(row);
    const metrics = groups.get(group) ?? [];
    const values = metricsOf(row);
    names ??= Object.keys(values);
    if (Object.keys(values).length !== names.length || !names.every((name) => Object.hasOwn(values, name))) {
      throw new Error(`A row of group "${group}" does not have the same metrics as the first row`);
    }
    metrics.push(values);
    groups.set(group, metrics);
  }
  const sorted = [...groups].sort(([a], [b]) => (a < b ? -1 : 1));
  return sorted.map(([group, metrics]) => {
    const mean = Object.fromEntries(
      names!.map((name) => [name, metrics.reduce((sum, m) => sum + m[name]!, 0) / metrics.length]),
    ) as M;
    return { group, n: metrics.length, mean };
  });
}

/** The most `wants` that can each have a call of their own. Taking the first
 *  fit is not enough: a loose expectation could use up the only call that
 *  answers a strict one. */
function countPairs<A, B>(wants: readonly A[], calls: readonly B[], fits: (want: A, call: B) => boolean): number {
  const takenBy = new Map<number, number>();
  const place = (want: number, tried: Set<number>): boolean => {
    for (let c = 0; c < calls.length; c += 1) {
      if (tried.has(c) || !fits(wants[want]!, calls[c]!)) continue;
      tried.add(c);
      const holder = takenBy.get(c);
      if (holder === undefined || place(holder, tried)) {
        takenBy.set(c, want);
        return true;
      }
    }
    return false;
  };
  return wants.filter((_, want) => place(want, new Set())).length;
}

function contains(actual: unknown, wanted: unknown): boolean {
  if (wanted === undefined || Object.is(actual, wanted)) return true;
  if (typeof actual !== 'object' || typeof wanted !== 'object' || actual === null || wanted === null) return false;
  if (Array.isArray(actual) || Array.isArray(wanted)) {
    return (
      Array.isArray(actual) &&
      Array.isArray(wanted) &&
      actual.length === wanted.length &&
      wanted.every((item, i) => contains(actual[i], item))
    );
  }
  return Object.entries(wanted).every(
    ([field, value]) => Object.hasOwn(actual, field) && contains((actual as Record<string, unknown>)[field], value),
  );
}

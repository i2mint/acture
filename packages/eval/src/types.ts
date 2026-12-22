/**
 * The shapes the harness passes around: a case, an arm, what a run returns,
 * and the seam a run goes through. Plain data where it can be, so cases and
 * transcripts can be kept as JSON.
 */

import type { AnyCommandRecord, Context, Registry, Result } from 'acture';

/** Turns a command id into the tool name the backend shows the model. */
export type ToolNamer = (commandId: string) => string;

/** One variant under test: which commands the model gets, and what changes in the prompt. */
export interface Arm {
  readonly id: string;
  readonly label?: string;
  /** Ids from the app's registry. Omitted: what the adapters show by default
   *  (stable commands whose `when` is not a function). `'all'`: everything but
   *  internal commands. */
  readonly commands?: readonly string[] | 'all';
  /** Commands this arm adds. One with the id of a command the arm leaves out
   *  stands in for it, which is how to try a changed version. */
  readonly extra?: readonly AnyCommandRecord[];
  /** Replaces the base system prompt for this arm. */
  readonly prompt?: (toolName: ToolNamer) => string;
}

/** One request put to a model under one arm. */
export interface EvalCase {
  /** Names the request; the same id appears once per arm and trial. */
  readonly id: string;
  readonly request: string;
  readonly arm: Arm;
  /** Which repeat this is, from 0. */
  readonly trial: number;
  readonly system: (toolName: ToolNamer) => string;
}

/** What opening the app may depend on. Plain data, so a backend can hand it to
 *  another process. */
export interface CaseInfo {
  readonly id: string;
  readonly request: string;
  readonly armId: string;
  readonly trial: number;
}

/** Tokens a run used. */
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** A tool call, as it reached the app. */
export interface RecordedCall {
  /** The tool name the model used, right or wrong. */
  readonly name: string;
  /** The arguments, after any clean-up the adapter does. Absent means `{}`. */
  readonly input?: unknown;
}

/** A tool call and what became of it. */
export interface ToolCall extends RecordedCall {
  /** The command the name stands for; absent when the arm has no such tool. */
  readonly commandId?: string;
  readonly result: Result<unknown>;
}

/** What a model did with one case. A stored {@link RunOutput} is one too, so a
 *  live run can be replayed later. */
export interface Transcript {
  readonly reply: string;
  readonly calls: readonly RecordedCall[];
  readonly turns: number;
  readonly usage?: Usage;
  readonly costUsd?: number;
  /** Why the run ended early (a timeout, a refusal by the provider). */
  readonly error?: string;
}

/** What a backend returns for a case. `state` is whatever the app scores. */
export interface RunOutput<S = undefined> extends Transcript {
  readonly calls: readonly ToolCall[];
  readonly state: S;
}

/** The app opened afresh for one case. */
export interface CaseSession<S = undefined> {
  /** The app's whole registry; the backend narrows it to the case's arm, and
   *  registers the arm's extras on it. */
  readonly registry: Registry;
  /** Read after the last call. */
  readonly state: () => S;
  /** Read before each call; handed to `when` clauses and handlers. */
  readonly context?: () => Context;
}

/** Opens the app for a case. Return a fresh one each time: cases run side by
 *  side, and each one changes the app it is given. */
export type OpenCase<S = undefined> = (info: CaseInfo) => CaseSession<S> | Promise<CaseSession<S>>;

/** The seam: how a case is put to a model. */
export type RunBackend<S = undefined> = (evalCase: EvalCase) => Promise<RunOutput<S>>;

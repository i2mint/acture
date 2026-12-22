/**
 * acture-eval: measure how well a model uses a registry's commands.
 *
 * This entry is runtime-free: no model, no file system, no process. A backend
 * (`RunBackend`) and a store (`ResultStore`) are the two seams; the ones here
 * replay recorded transcripts and keep results in memory.
 */

export type {
  Arm,
  CaseInfo,
  CaseSession,
  EvalCase,
  OpenCase,
  RecordedCall,
  RunBackend,
  RunOutput,
  ToolCall,
  ToolNamer,
  Transcript,
  Usage,
} from './types.js';
export { armRegistry, crossCases } from './arms.js';
export { defaultCaseKey, memoryStore, runCases } from './run.js';
export type { EvalRecord, Progress, ResultStore, RunCasesOptions, RunSummary } from './run.js';
export { replayBackend } from './replay.js';
export { callCost, meanBy, scoreCalls } from './score.js';
export type { CallCosts, CallScore, ExpectedCall } from './score.js';

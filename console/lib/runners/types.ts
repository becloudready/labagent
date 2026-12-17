/** A job as the console stores and queues it. The worker turns it into labagent's job document (docs/job-contract.md): see labagentJob in lib/worker/run.ts. */
export interface JobDoc {
  run_id: string;
  command: string;
  mode?: string;
  pack?: string;
  name?: string;
  params?: Record<string, unknown>;
  cohort?: { id: string; created_date: string };
  learners?: Array<{ learner_id: string; username: string; active?: boolean }>;
  options?: Record<string, unknown>;
  secrets_pubkey_pem?: string;
}

/**
 * Where jobs go. The console runs labagent on its own machine: `submit` only accepts the job, and the worker (lib/worker) runs queued jobs
 * one at a time and applies each result. Tests pass their own Runner.
 */
export interface Runner {
  readonly id: 'local';
  /** Accept the job. `jobId` is the console's job id and the document's run_id. */
  submit(jobId: string, doc: JobDoc): Promise<{ runId: string }>;
}

export class RunnerError extends Error {}

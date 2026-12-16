import type { JobDoc, Runner } from './types';
import { RunnerError } from './types';

/** Accepts a job for the worker on this machine. The job row (status submitted) is the queue, so nothing is lost if the process restarts. */
export class LocalRunner implements Runner {
  readonly id = 'local' as const;

  async submit(jobId: string, doc: JobDoc): Promise<{ runId: string }> {
    if (doc.run_id !== jobId) throw new RunnerError('run_id must equal the job id');
    return { runId: jobId };
  }
}

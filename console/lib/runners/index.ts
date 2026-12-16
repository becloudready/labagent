import type { Runner } from './types';
import { LocalRunner } from './local';

/** The runner: labagent on this machine. */
export function getRunner(): Runner {
  return new LocalRunner();
}

export type { Runner } from './types';

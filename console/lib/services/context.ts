import { getRunner, type Runner } from '@/lib/runners';
import { ServiceError } from './errors';

export interface Deps { runner?: Runner; now?: () => number; offers?: import('@/lib/gpu-offers').OfferSource; inventory?: import('@/lib/gpu-offers').InventorySource }

export function runnerOf(d?: Deps): Runner {
  if (d?.runner) return d.runner;
  try { return getRunner(); } catch (e) { throw new ServiceError(`The lab runner is not set up: ${(e as Error).message}`, 503); }
}
export const nowMs = (d?: Deps) => (d?.now ?? Date.now)();

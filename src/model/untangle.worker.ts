/// <reference lib="webworker" />
import type { Id } from './types';
import { untangle, type Edge, type Pt, type UntangleOptions, type UntangleResult } from './untangle';

export interface UntangleJob {
  start: [Id, Pt][];
  edges: Edge[];
  movable: Id[];
  radii: [Id, number][];
  opts: Omit<UntangleOptions, 'radii' | 'random'>;
}
export type UntangleReply = Omit<UntangleResult, 'positions'> & { positions: [Id, Pt][] };

/** Runs the search away from the page, so a long search can't freeze it. */
export function runJob(job: UntangleJob): UntangleReply {
  const r = untangle(new Map(job.start), job.edges, new Set(job.movable), { ...job.opts, radii: new Map(job.radii) });
  return { ...r, positions: [...r.positions] };
}

if (typeof self !== 'undefined' && 'onmessage' in self && typeof window === 'undefined') {
  self.onmessage = (e: MessageEvent<{ seq: number; job: UntangleJob }>) => {
    (self as DedicatedWorkerGlobalScope).postMessage({ seq: e.data.seq, reply: runJob(e.data.job) });
  };
}

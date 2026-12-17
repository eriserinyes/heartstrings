import type { Id } from './types';
import { untangle, type Edge, type Pt, type UntangleOptions, type UntangleResult } from './untangle';
import type { UntangleJob, UntangleReply } from './untangle.worker';

let worker: Worker | null | undefined;
let seq = 0;
const waiting = new Map<number, (r: UntangleReply) => void>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./untangle.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ seq: number; reply: UntangleReply }>) => {
      waiting.get(e.data.seq)?.(e.data.reply);
      waiting.delete(e.data.seq);
    };
    // If the worker dies, hand every waiting search to the page instead of hanging.
    worker.onerror = () => {
      worker = null;
      for (const done of waiting.values()) done(null as unknown as UntangleReply);
      waiting.clear();
    };
  } catch {
    worker = null;
  }
  return worker;
}

/** `untangle`, run in a Web Worker when there is one (otherwise on the page, as before). */
export async function untangleAsync(
  start: ReadonlyMap<Id, Pt>,
  edges: readonly Edge[],
  movable: ReadonlySet<Id>,
  opts: Omit<UntangleOptions, 'random'> = {},
): Promise<UntangleResult> {
  const { radii, ...rest } = opts;
  const w = getWorker();
  if (w) {
    const job: UntangleJob = { start: [...start], edges: [...edges], movable: [...movable], radii: [...(radii ?? [])], opts: rest };
    const reply = await new Promise<UntangleReply>((resolve) => {
      const n = ++seq;
      waiting.set(n, resolve);
      w.postMessage({ seq: n, job });
    });
    if (reply) return { ...reply, positions: new Map(reply.positions) };
  }
  return untangle(start, edges, movable, opts);
}

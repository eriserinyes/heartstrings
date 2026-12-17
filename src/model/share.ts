/** What goes into a copy of the vault meant for someone else. */
import { visibleVault } from './graph';
import type { Vault } from './types';

export interface ShareOptions {
  includeNotes: boolean;
  includeSpeculative: boolean;
}

export function shareCopy(vault: Vault, opts: ShareOptions): Vault {
  const seen = visibleVault(vault, opts.includeSpeculative);
  const blank = <T extends { notes: string }>(x: T): T => (opts.includeNotes ? x : { ...x, notes: '' });
  // An invented type's name can say a lot, so it only travels with a connection that uses it.
  const used = new Set(seen.relationships.map((r) => r.typeId));
  const types = seen.types.filter((t) => t.builtIn || used.has(t.id));
  const kept = new Set(types.map((t) => t.id));
  return {
    ...seen,
    people: seen.people.map(({ pin: _pin, ...p }) => blank(p)),
    relationships: seen.relationships.map(blank),
    types: types.map((t) => ({ ...t, supersedes: (t.supersedes ?? []).filter((id) => kept.has(id)) })),
  };
}

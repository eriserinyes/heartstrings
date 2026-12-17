/**
 * Union of two vaults: everything in mine, plus whatever theirs adds.
 *
 * Mine always wins a disagreement; theirs only fills blanks and appends notes.
 * Nothing of mine is ever removed, and merging the same file twice adds nothing
 * the second time.
 */
import { expandToDirected } from '../state/reducer';
import { newId } from './defaults';
import { pairKey } from './graph';
import type { Id, Person, Relationship, RelationshipType, Vault } from './types';

/** Their person id → my person id, or null to add them as a new person. */
export type Matches = Record<Id, Id | null>;

export interface MergeResult {
  vault: Vault;
  addedPeople: number;
  addedRelationships: number;
  addedTypes: number;
}

const fold = (s: string) => s.trim().toLocaleLowerCase();

/**
 * Guess who is who: the same id (both vaults descend from one file), otherwise
 * a name that appears exactly once on each side.
 */
export function suggestMatches(mine: Vault, theirs: Vault): Matches {
  const myIds = new Set(mine.people.map((p) => p.id));
  const out: Matches = {};
  const taken = new Set<Id>();
  for (const p of theirs.people) {
    out[p.id] = myIds.has(p.id) ? p.id : null;
    if (out[p.id]) taken.add(p.id);
  }
  for (const p of theirs.people) {
    if (out[p.id]) continue;
    const name = fold(p.name);
    const here = mine.people.filter((m) => !taken.has(m.id) && fold(m.name) === name);
    const there = theirs.people.filter((t) => !out[t.id] && fold(t.name) === name);
    if (name && here.length === 1 && there.length === 1) {
      out[p.id] = here[0].id;
      taken.add(here[0].id);
    }
  }
  return out;
}

/** Keeps both sets of notes, without repeating one already there. */
function joinNotes(a: string, b: string): string {
  const parts = a ? a.split(' / ') : [];
  for (const part of b ? b.split(' / ') : []) if (!parts.includes(part)) parts.push(part);
  return parts.join(' / ');
}

export function mergeVaults(mine: Vault, theirs: Vault, matches: Matches): MergeResult {
  // 1. Types: same id, else same name. Only bring over ones they actually use,
  //    or invented, so built-ins I deleted don't come back for nothing.
  const used = new Set(theirs.relationships.map((r) => r.typeId));
  const typeMap = new Map<Id, Id>();
  const newTypes: RelationshipType[] = [];
  for (const t of theirs.types) {
    const match = mine.types.find((m) => m.id === t.id) ?? mine.types.find((m) => fold(m.label) === fold(t.label));
    if (match) typeMap.set(t.id, match.id);
    else if (used.has(t.id) || !t.builtIn) {
      typeMap.set(t.id, t.id);
      newTypes.push(t);
    }
  }
  const myOutranks = new Map(mine.types.map((t) => [t.id, t.supersedes ?? []]));
  const types = [
    ...mine.types,
    ...newTypes.map((t) => ({
      ...t,
      // Two types can't outrank each other, and my ladder wins.
      supersedes: (t.supersedes ?? [])
        .map((id) => typeMap.get(id))
        .filter((id): id is Id => !!id && !myOutranks.get(id)?.includes(t.id)),
    })),
  ];
  const typeById = new Map(types.map((t) => [t.id, t]));

  // 2. People.
  const personMap = new Map<Id, Id>();
  const people = new Map(mine.people.map((p) => [p.id, p]));
  let addedPeople = 0;
  for (const p of theirs.people) {
    const current = matches[p.id] ? people.get(matches[p.id]!) : undefined;
    if (current) {
      personMap.set(p.id, current.id);
      people.set(current.id, {
        ...current,
        notes: joinNotes(current.notes, p.notes),
        // Real on either map means real.
        ...(current.speculative && !p.speculative ? { speculative: false } : {}),
      });
      continue;
    }
    const id = people.has(p.id) ? newId() : p.id;
    personMap.set(p.id, id);
    // Their "me" isn't mine, and their layout means nothing on my map.
    const { pin: _pin, ...rest } = p;
    people.set(id, { ...rest, id, isMe: false } satisfies Person);
    addedPeople++;
  }

  // 3. Connections. A type shared there but one-way here becomes both directions.
  let incoming = theirs.relationships;
  for (const t of theirs.types) {
    const target = typeById.get(typeMap.get(t.id) ?? '');
    if (target?.directed && !t.directed) incoming = expandToDirected(incoming, t.id);
  }

  const keyOf = (r: Relationship) => {
    const ends = typeById.get(r.typeId)?.directed ? `${r.from}>${r.to}` : pairKey(r.from, r.to);
    return `${r.typeId}|${r.speculative ? 1 : 0}|${ends}`;
  };
  const relationships = [...mine.relationships];
  const at = new Map(relationships.map((r, i) => [keyOf(r), i]));
  const ids = new Set(relationships.map((r) => r.id));
  let addedRelationships = 0;
  for (const raw of incoming) {
    const typeId = typeMap.get(raw.typeId);
    const from = personMap.get(raw.from);
    const to = personMap.get(raw.to);
    if (!typeId || !from || !to || from === to) continue;
    const r = { ...raw, typeId, from, to };
    const key = keyOf(r);
    const i = at.get(key);
    if (i !== undefined) {
      const m = relationships[i];
      relationships[i] = { ...m, since: m.since || r.since, notes: joinNotes(m.notes, r.notes) };
      continue;
    }
    if (ids.has(r.id)) r.id = newId();
    ids.add(r.id);
    at.set(key, relationships.length);
    relationships.push(r);
    addedRelationships++;
  }

  return {
    vault: {
      ...mine,
      people: [...people.values()],
      types,
      relationships,
      seededTypeIds: [...new Set([...(mine.seededTypeIds ?? []), ...(theirs.seededTypeIds ?? [])])],
    },
    addedPeople,
    addedRelationships,
    addedTypes: newTypes.length,
  };
}

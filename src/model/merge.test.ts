import { describe, expect, it } from 'vitest';
import { emptyVault } from './defaults';
import { mergeVaults, suggestMatches } from './merge';
import type { Person, Relationship, Vault } from './types';

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => ({
  id, name, emoji: '🙂', color: '#fff', isMe: false, notes: '', ...extra,
});
const rel = (id: string, from: string, to: string, typeId: string, extra: Partial<Relationship> = {}): Relationship => ({
  id, from, to, typeId, intensity: 3, notes: '', since: '', createdAt: 1, speculative: false, ...extra,
});
const vault = (people: Person[], relationships: Relationship[] = []): Vault => ({ ...emptyVault(), people, relationships });
const merge = (a: Vault, b: Vault) => mergeVaults(a, b, suggestMatches(a, b));

const mine = vault(
  [person('a', 'Alex', { isMe: true }), person('s', 'Sam', { notes: 'mine' })],
  [rel('r1', 'a', 's', 'romantic', { intensity: 5 })],
);
const theirs = vault(
  [person('x', 'sam ', { isMe: true, notes: 'theirs' }), person('y', 'Alex'), person('z', 'Jo', { pin: { x: 1, y: 2 } })],
  [rel('t1', 'x', 'y', 'romantic', { intensity: 1, since: '2025-01-01' }), rel('t2', 'x', 'z', 'friend')],
);

describe('mergeVaults', () => {
  it('matches people by name and unions connections', () => {
    const out = merge(mine, theirs);
    expect(out.addedPeople).toBe(1);
    expect(out.addedRelationships).toBe(1);
    expect(out.vault.people.map((p) => p.name)).toEqual(['Alex', 'Sam', 'Jo']);
    expect(out.vault.relationships.find((r) => r.typeId === 'friend')).toMatchObject({ from: 's', to: 'z' });
  });

  it('keeps my values, filling only blanks and appending notes', () => {
    const out = merge(mine, theirs).vault;
    expect(out.relationships.find((r) => r.id === 'r1')).toMatchObject({ intensity: 5, since: '2025-01-01' });
    expect(out.people.find((p) => p.id === 's')).toMatchObject({ name: 'Sam', isMe: false, notes: 'mine / theirs' });
    expect(out.people.filter((p) => p.isMe).map((p) => p.id)).toEqual(['a']);
    expect(out.people.find((p) => p.id === 'z')?.pin).toBeUndefined();
  });

  it('adds nothing the second time', () => {
    const once = merge(mine, theirs).vault;
    const twice = merge(once, theirs);
    expect(twice.addedPeople + twice.addedRelationships + twice.addedTypes).toBe(0);
    expect(twice.vault).toEqual(once);
  });

  it('keeps one-way connections in both directions separate', () => {
    const a = vault([person('a', 'A'), person('b', 'B')], [rel('1', 'a', 'b', 'crush')]);
    const b = vault([person('a', 'A'), person('b', 'B')], [rel('2', 'b', 'a', 'crush')]);
    expect(merge(a, b).vault.relationships).toHaveLength(2);
  });

  it('does not guess between two people with the same name', () => {
    const a = vault([person('a', 'Sam'), person('b', 'Sam')]);
    expect(suggestMatches(a, vault([person('x', 'Sam')]))).toEqual({ x: null });
  });

  it('matches custom types by name and brings over unknown ones', () => {
    const custom = (id: string, label: string) => ({ ...emptyVault().types[0], id, label, builtIn: false, supersedes: [] });
    const a = vault([person('a', 'A'), person('b', 'B')]);
    a.types.push(custom('m1', 'Roommate'));
    const b = vault([person('a', 'A'), person('b', 'B')], [rel('1', 'a', 'b', 't1'), rel('2', 'a', 'b', 't2')]);
    b.types.push(custom('t1', 'roommate'), custom('t2', 'Bandmate'));
    const out = merge(a, b);
    expect(out.addedTypes).toBe(1);
    expect(out.vault.relationships.map((r) => r.typeId)).toEqual(['m1', 't2']);
  });

  it('does not resurrect a built-in I deleted unless they use it', () => {
    const a = vault([]);
    a.types = a.types.filter((t) => t.id !== 'ex');
    expect(merge(a, vault([])).vault.types.some((t) => t.id === 'ex')).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { emptyVault } from './defaults';
import { shareCopy } from './share';
import type { Vault } from './types';

const base = emptyVault();
const person = { emoji: '🙂', color: '#fff', isMe: false, notes: 'private' };
const rel = { intensity: 3, notes: 'secret', since: '', createdAt: 1, speculative: false, typeId: 'friend' };
const vault: Vault = {
  ...base,
  types: [...base.types, { ...base.types[0], id: 'c', label: 'Hidden kind', builtIn: false }],
  people: [
    { ...person, id: 'a', name: 'A', pin: { x: 1, y: 2 } },
    { ...person, id: 'b', name: 'B' },
    { ...person, id: 'm', name: 'Maybe', speculative: true },
  ],
  relationships: [
    { ...rel, id: '1', from: 'a', to: 'b' },
    { ...rel, id: '2', from: 'a', to: 'm', typeId: 'c' },
    { ...rel, id: '3', from: 'b', to: 'a', speculative: true },
  ],
};

describe('shareCopy', () => {
  it('leaves out notes, speculative things, pins and unused custom types by default', () => {
    const out = shareCopy(vault, { includeNotes: false, includeSpeculative: false });
    expect(out.people.map((p) => p.id)).toEqual(['a', 'b']);
    expect(out.relationships.map((r) => r.id)).toEqual(['1']);
    expect(out.types.some((t) => t.id === 'c')).toBe(false);
    const json = JSON.stringify(out);
    for (const s of ['private', 'secret', 'Maybe', 'Hidden kind', '"pin"']) expect(json).not.toContain(s);
  });

  it('includes them when asked', () => {
    const out = shareCopy(vault, { includeNotes: true, includeSpeculative: true });
    expect(out.people).toHaveLength(3);
    expect(out.relationships).toHaveLength(3);
    expect(out.relationships[0].notes).toBe('secret');
    expect(out.types.some((t) => t.id === 'c')).toBe(true);
  });

  it('does not change the original', () => {
    const before = structuredClone(vault);
    shareCopy(vault, { includeNotes: false, includeSpeculative: false });
    expect(vault).toEqual(before);
  });
});

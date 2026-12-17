import { useMemo, useRef, useState, type FormEvent } from 'react';
import { isSealedVault, unseal, WrongPassphraseError, type SealedVault } from '../crypto/vault';
import { mergeVaults, suggestMatches, type Matches } from '../model/merge';
import type { Vault } from '../model/types';
import { normaliseVault } from '../state/reducer';
import type { VaultApi } from '../state/useVault';

/** Union someone else's backup into the open vault, after checking who is who. */
export default function MergeBackup({ api }: { api: VaultApi }) {
  const [sealed, setSealed] = useState<SealedVault | null>(null);
  const [pass, setPass] = useState('');
  const [theirs, setTheirs] = useState<Vault | null>(null);
  const [matches, setMatches] = useState<Matches>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => theirs && mergeVaults(api.vault, theirs, matches), [api.vault, theirs, matches]);

  function reset() {
    setSealed(null);
    setTheirs(null);
    setPass('');
  }

  async function onFile(f: File | undefined) {
    if (!f) return;
    reset();
    try {
      const parsed = JSON.parse(await f.text());
      if (!isSealedVault(parsed)) throw new Error();
      setSealed(parsed);
      setMsg(null);
    } catch {
      setMsg('That file isn’t a Heartstrings backup.');
    }
  }

  async function open(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const v = normaliseVault((await unseal(sealed!, pass)).vault);
      setMatches(suggestMatches(api.vault, v));
      setTheirs(v);
      setPass('');
    } catch (err) {
      setMsg(err instanceof WrongPassphraseError ? 'Hmm, that’s not it. Try again?' : (err as Error).message);
    }
    setBusy(false);
  }

  function merge() {
    const { vault, addedPeople, addedRelationships } = preview!;
    api.dispatch({ type: 'replace', vault });
    setMsg(`Merged! New people: ${addedPeople}. New connections: ${addedRelationships}. Undo (Ctrl+Z) reverses it.`);
    reset();
  }

  const taken = new Set(Object.values(matches));

  return (
    <section className="merge-backup">
      <h4>Merge someone’s backup into yours</h4>
      <p className="hint">
        Adds their people and connections to your map. Nothing of yours is removed, and where you disagree yours wins.
        Their notes are added alongside yours.
      </p>

      {!sealed && (
        <button className="btn" onClick={() => fileInput.current?.click()}>
          ⊕ Choose a backup to merge
        </button>
      )}
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {sealed && !theirs && (
        <form className="merge-row" onSubmit={open}>
          <input
            type="password"
            autoFocus
            autoComplete="off"
            placeholder="that backup’s passphrase"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
          <button className="btn btn-primary" disabled={busy || !pass}>
            {busy ? 'Working on it…' : 'Open'}
          </button>
          <button type="button" className="btn" onClick={reset}>
            Cancel
          </button>
        </form>
      )}

      {theirs && preview && (
        <>
          <p className="hint">Check who is who. A wrong match blends two different people together.</p>
          {theirs.people.map((p) => (
            <label className="merge-person" key={p.id}>
              <span>
                {p.emoji} {p.name}
                {p.isMe && ' (them)'}
              </span>
              <span>is</span>
              <select value={matches[p.id] ?? ''} onChange={(e) => setMatches({ ...matches, [p.id]: e.target.value || null })}>
                <option value="">someone new</option>
                {api.vault.people
                  .filter((m) => m.id === matches[p.id] || !taken.has(m.id))
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.emoji} {m.name}
                      {m.isMe ? ' (me)' : ''}
                    </option>
                  ))}
              </select>
            </label>
          ))}
          <p className="hint">
            This adds: people <b>{preview.addedPeople}</b> · connections <b>{preview.addedRelationships}</b> · relationship
            types <b>{preview.addedTypes}</b>
          </p>
          <div className="merge-row">
            <button className="btn btn-primary" onClick={merge}>
              Merge into my map
            </button>
            <button className="btn" onClick={reset}>
              Cancel
            </button>
          </div>
        </>
      )}

      {msg && <p className="hint">{msg}</p>}
    </section>
  );
}

import { useState, type FormEvent } from 'react';
import { createKey, readStored, seal, unseal } from '../crypto/vault';
import { shareCopy } from '../model/share';
import type { VaultApi } from '../state/useVault';
import { downloadJson } from './download';
import { Toggle } from './ui';

/** A trimmed copy for someone else, locked with a passphrase that isn't yours. */
export default function ShareCopy({ api }: { api: VaultApi }) {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [includeNotes, setNotes] = useState(false);
  const [includeSpeculative, setSpeculative] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  /** True if this passphrase opens the vault stored here. */
  async function isMine(passphrase: string) {
    const stored = readStored();
    if (!stored) return false;
    return unseal(stored, passphrase).then(
      () => true,
      () => false,
    );
  }

  async function download(e: FormEvent) {
    e.preventDefault();
    if (p1.length < 8) return setMsg('At least 8 characters, please.');
    if (p1 !== p2) return setMsg('Those don’t match.');
    setBusy(true);
    setMsg(null);
    try {
      if (await isMine(p1)) setMsg('That’s your own passphrase. Pick a different one for sharing.');
      else {
        const copy = shareCopy(api.vault, { includeNotes, includeSpeculative });
        downloadJson(await seal(copy, await createKey(p1)), 'share');
        setP1('');
        setP2('');
        setMsg('Share copy saved. Send the passphrase separately from the file.');
      }
    } catch (err) {
      setMsg((err as Error).message);
    }
    setBusy(false);
  }

  return (
    <form className="share-copy" onSubmit={download}>
      <h4>Download a copy to share</h4>
      <p className="hint">
        Locked with its own passphrase, so you never hand out yours. It has names, connections, types and dates.
      </p>
      <Toggle checked={includeNotes} onChange={setNotes} label="include my notes" />
      <Toggle checked={includeSpeculative} onChange={setSpeculative} label="include speculative people and connections" />
      <input type="password" placeholder="passphrase for this copy" value={p1} onChange={(e) => setP1(e.target.value)} autoComplete="new-password" />
      <input type="password" placeholder="once more" value={p2} onChange={(e) => setP2(e.target.value)} autoComplete="new-password" />
      <button className="btn btn-primary" disabled={busy || !p1}>
        {busy ? 'Working on it…' : '⬇ Download share copy'}
      </button>
      {msg && <p className="hint">{msg}</p>}
    </form>
  );
}

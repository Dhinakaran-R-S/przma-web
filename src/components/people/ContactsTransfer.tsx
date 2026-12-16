'use client';

/** Export my contacts to a file (.vcf for phones, CSV for spreadsheets), or bring some in from a file or a pasted list. */
import { useRef, useState } from 'react';
import { contactsToCsv, importContacts, parseContacts, IMPORT_LIMIT, type ImportResult } from '@/lib/backend/contacts-transfer';
import { exportVcard, importVcard, type Contact } from '@/lib/backend/people';
import { labelName } from '@/lib/backend/contact-labels';

export default function ContactsTransfer({ contacts, label, labels, token, onImported }: { contacts: Contact[]; /** The label being shown, if any: the .vcf export is limited to it. */ label?: string; labels: string[]; token: string; onImported: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const isVcard = /BEGIN:VCARD/i.test(text);
  const rows = isVcard ? [] : parseContacts(text);
  const cards = isVcard ? (text.match(/BEGIN:VCARD/gi) ?? []).length : 0;

  function save(content: string, type: string, name: string) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const download = () => save(contactsToCsv(contacts), 'text/csv;charset=utf-8', 'contacts.csv');

  async function downloadVcard() {
    setError(null);
    try {
      save(await exportVcard(token, label || undefined), 'text/vcard;charset=utf-8', 'contacts.vcf');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function chosen(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 1_000_000) return setError('That file is too big for a contact list.');
    setError(null);
    setText(await f.text());
  }

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    setSummary(null);
    try {
      if (isVcard) {
        const done = await importVcard(text, token);
        setSummary(`Added ${done.added}.${done.already ? ` Already your contacts: ${done.already}.` : ''}${done.notFound.length ? ` Not PRZMA users: ${done.notFound.join(', ')}.` : ''}`);
        setText('');
        if (done.added > 0) onImported();
        return;
      }
      const done = await importContacts(rows, new Set(contacts.map((c) => c.contactDid ?? '')), token, labels, (d, t) => setProgress([d, t]));
      setResult(done);
      setText('');
      if (done.added.length > 0) onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <section className="oli-circle-empty" style={{ alignItems: 'stretch', textAlign: 'left', padding: 16 }} data-testid="contacts-transfer">
      <h3 style={{ margin: 0 }}>Import and export</h3>
      <div>
        <strong>Export</strong>
        <p className="oli-hint">A contact file (.vcf) opens in phones and address books{label ? `, here only those labelled ${labelName(label)}` : ''}. A spreadsheet file (CSV) holds all {contacts.length}.</p>
        <button className="oli-btn oli-btn-sm" onClick={() => void downloadVcard()} disabled={contacts.length === 0} data-testid="contacts-export-vcf">Download contacts.vcf</button>{' '}
        <button className="oli-btn oli-btn-sm" onClick={download} disabled={contacts.length === 0} data-testid="contacts-export">Download contacts.csv</button>
      </div>
      <div>
        <strong>Import</strong>
        <p className="oli-hint">Choose a contact file (.vcf), a CSV with a “nickname” column (and optionally “label”), or paste one nickname per line (up to {IMPORT_LIMIT}). People are added only if they already have an account.</p>
        <input ref={file} type="file" accept=".vcf,.csv,.txt,text/vcard,text/csv,text/plain" hidden onChange={chosen} data-testid="contacts-file" />
        <button className="oli-btn oli-btn-sm" onClick={() => file.current?.click()} disabled={busy}>Choose a file</button>
        <textarea className="oli-input" style={{ width: '100%', marginTop: 8 }} rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'amy\nraj\nkim'} aria-label="Nicknames to add" data-testid="contacts-paste" />
        <button className="oli-btn oli-btn-primary oli-btn-sm" style={{ marginTop: 8 }} onClick={() => void run()} disabled={busy || (rows.length === 0 && cards === 0)} data-testid="contacts-import">
          {busy ? (isVcard ? 'Adding…' : `Adding ${progress?.[0] ?? 0} of ${progress?.[1] ?? rows.length}…`) : isVcard ? `Import ${cards} ${cards === 1 ? 'card' : 'cards'}` : `Add ${rows.length} ${rows.length === 1 ? 'person' : 'people'}`}
        </button>
      </div>
      {error && <p className="auth-msg error" role="alert">{error}</p>}
      {summary && <p className="oli-hint" role="status" data-testid="contacts-import-result">{summary}</p>}
      {result && (
        <p className="oli-hint" role="status" data-testid="contacts-import-result">
          Added {result.added.length}.
          {result.alreadyThere.length > 0 && ` Already your contacts: ${result.alreadyThere.length}.`}
          {result.notFound.length > 0 && ` No account found for: ${result.notFound.join(', ')}.`}
          {result.failed.length > 0 && ` Could not add: ${result.failed.join(', ')}.`}
        </p>
      )}
    </section>
  );
}

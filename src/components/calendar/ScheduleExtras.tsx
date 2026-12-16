'use client';

/** Everything else about one schedule: links, shared notes, Vault files, the guests, and saving it elsewhere. */
import Icon from '@/components/app-shell/Icon';
import { useState } from 'react';
import { updateEvent } from '@/lib/calendar/graphql-calendar-client';
import { fileLine, isVideoLink, linksIn, mapUrl, splitVideo } from '@/lib/calendar/extras';
import { downloadIcs } from '@/lib/calendar/ics';
import type { MergedCalendarEvent } from '@/lib/calendar/merged-event';
import { listRemoteFiles } from '@/lib/backend/vault-sync';
import { createShareLink, shareUrl } from '@/lib/backend/file-sharing';
import { listInvites } from '@/lib/backend/calendar-invites';
import { sendDirectMessage } from '@/lib/backend/chat';
import { nameFor } from '@/lib/app-shell/names';

export default function ScheduleExtras({
  event,
  canEdit,
  token,
  did,
  onChanged,
}: {
  event: MergedCalendarEvent;
  canEdit: boolean;
  token: string;
  did: string;
  onChanged?: () => void;
}) {
  const [notes, setNotes] = useState(event.notes ?? '');
  const [saved, setSaved] = useState(event.notes ?? '');
  const [files, setFiles] = useState<{ id: string; name: string }[] | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const { video } = splitVideo(event.description ?? '');
  const links = linksIn(event.location, event.description, saved).filter((u) => u !== video);

  const run = async (what: string, work: () => Promise<string | void>) => {
    setBusy(what);
    setStatus(null);
    try {
      const done = await work();
      if (done) setStatus({ ok: true, text: done });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('');
    }
  };

  const saveNotes = async (next: string) => {
    await updateEvent(event.calendar_id!, event.id, { notes: next }, token);
    setNotes(next);
    setSaved(next);
    onChanged?.();
  };

  const openFiles = () =>
    run('files', async () => {
      const mine = await listRemoteFiles('core', token);
      setFiles(mine.flatMap((f) => (f.id ? [{ id: f.id, name: f.name ?? 'File' }] : [])));
    });

  const attach = (file: { id: string; name: string }) =>
    run('attach', async () => {
      const link = await createShareLink(file.id, { audience: 'przma_users' }, token);
      await saveNotes([notes.trim(), fileLine(file.name, shareUrl(link))].filter(Boolean).join('\n'));
      setFiles(null);
      return `${file.name} is attached. Anyone signed in to PRZMA who has its link can open it.`;
    });

  const messageGuests = () =>
    run('message', async () => {
      const guests = (await listInvites(event.calendar_id!, event.id, token)).map((i) => i.inviteeDid).filter((d): d is string => !!d && d !== did);
      if (guests.length === 0) return 'There are no guests to message yet.';
      const when = new Date(event.start_at).toLocaleString(undefined, event.all_day ? { dateStyle: 'medium' } : { dateStyle: 'medium', timeStyle: 'short' });
      for (const guest of guests) await sendDirectMessage(guest, `About “${event.title}” (${when}): ${message.trim()}`, token);
      setMessage('');
      return `Sent to ${guests.map((g) => nameFor(g)).join(', ')}.`;
    });

  /** No server sends this: it saves the calendar file and opens the person's own mail app. Replies come back by email. */
  const emailInvite = () => {
    downloadIcs([event], event.title);
    const when = new Date(event.start_at).toLocaleString(undefined, { dateStyle: 'full', ...(event.all_day ? {} : { timeStyle: 'short' }) });
    const body = [
      `You are invited to "${event.title}".`,
      `When: ${when}`,
      ...(event.location ? [`Where: ${event.location}`] : []),
      ...(video ? [`Video call: ${video}`] : []),
      '',
      'Please attach the calendar file that was just downloaded, and reply to say if you can come.',
    ].join('\n');
    window.location.href = `mailto:?subject=${encodeURIComponent(`Invitation: ${event.title}`)}&body=${encodeURIComponent(body)}`;
  };

  return (
    <div className="cal-extras">
      <div className="cal-links">
        {video && <a className="cal-btn-primary" href={video} target="_blank" rel="noopener noreferrer">Join video call</a>}
        {event.location && !/^https?:\/\//i.test(event.location) && <a className="cal-btn-secondary" href={mapUrl(event.location)} target="_blank" rel="noopener noreferrer">Open map</a>}
        {links.map((u) => (
          <a key={u} className="cal-btn-secondary" href={u} target="_blank" rel="noopener noreferrer">
            <Icon name={isVideoLink(u) || !u.includes('/share/') ? 'link' : 'paperclip'} size={15} />{isVideoLink(u) ? 'Join video call' : u.includes('/share/') ? 'Open file' : 'Open link'}
          </a>
        ))}
      </div>

      <label className="cal-field">
        <span>Notes for everyone on this schedule</span>
        <textarea rows={3} value={notes} readOnly={!canEdit} placeholder={canEdit ? 'Agenda, what to bring…' : 'No notes'} onChange={(e) => setNotes(e.target.value)} data-testid="shared-notes" />
      </label>
      {canEdit && (
        <div className="cal-links">
          <button type="button" className="cal-btn-secondary" onClick={() => void run('notes', async () => { await saveNotes(notes); return 'Notes saved.'; })} disabled={!!busy || notes === saved} data-testid="shared-notes-save">
            {busy === 'notes' ? 'Saving…' : 'Save notes'}
          </button>
          <button type="button" className="cal-btn-secondary" onClick={() => void openFiles()} disabled={!!busy} data-testid="attach-file">
            {busy === 'files' || busy === 'attach' ? 'Please wait…' : 'Attach from Vault'}
          </button>
        </div>
      )}
      {files && (
        <ul className="cal-rows">
          {files.map((f) => (
            <li key={f.id}>
              <button type="button" className="cal-row" onClick={() => void attach(f)} disabled={!!busy}><strong>{f.name}</strong></button>
            </li>
          ))}
          {files.length === 0 && <li className="oli-hint">No files in your Vault can be shared yet.</li>}
        </ul>
      )}

      <div className="cal-quick">
        <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message all guests" aria-label="Message all guests" />
        <button type="button" className="cal-btn-secondary" onClick={() => void messageGuests()} disabled={!!busy || !message.trim()} data-testid="message-guests">
          {busy === 'message' ? 'Sending…' : 'Send'}
        </button>
      </div>

      <div className="cal-links">
        <button type="button" className="cal-btn-secondary" onClick={emailInvite} data-testid="email-invite">Invite by email</button>
        <button type="button" className="cal-btn-secondary" onClick={() => downloadIcs([event], event.title)} data-testid="export-one">Save as calendar file</button>
      </div>

      {status && <p className={status.ok ? 'cal-notice cal-notice-info' : 'cal-notice cal-notice-error'} role="status">{status.text}</p>}
      {event.edited_by && <p className="oli-hint">Last changed by {event.edited_by === did ? 'you' : nameFor(event.edited_by)}.</p>}
    </div>
  );
}

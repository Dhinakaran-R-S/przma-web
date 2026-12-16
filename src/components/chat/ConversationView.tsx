'use client';

import { nameFor } from '@/lib/app-shell/names';
import MessageCard, { isCard, type CardActions } from './MessageCard';
import { useEffect, useRef, useState } from 'react';
import Icon from '@/components/app-shell/Icon';
import { messageText, sentAtToDate, type Activity } from '@/lib/backend/chat';
import { REACTION_EMOJI } from '@/lib/backend/chat-extra';
import { MAX_VOICE_MS, canRecord, clockText, startRecording, type Recording } from '@/lib/chat/voice';

export interface MessageAction {
  key: string;
  label: string;
  /** Runs the action; if it throws, the reason is shown under the conversation. */
  run: () => Promise<void>;
  danger?: boolean;
}

export interface ConversationViewProps {
  /** Oldest first. */
  messages: Activity[];
  myDid: string;
  onSend: (text: string) => Promise<void>;
  /** False for roles that may only read (restricted / audience). */
  canSend?: boolean;
  emptyText?: string;
  placeholder?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** Small buttons under each message (delete, pin, save file…). */
  messageActions?: (message: Activity) => MessageAction[];
  /** Ids of pinned messages, marked with a "Pinned" tag. */
  pinnedIds?: ReadonlySet<string>;
  /** Sends a file. When set, the composer gets an attach button. */
  onAttach?: (file: File) => Promise<void>;
  /** Called while the person types (at most once every few seconds). */
  onTyping?: () => void;
  /** E.g. "ann is typing…", shown above the composer. */
  typingText?: string | null;
  /** Direct chats: show sent / delivered / read ticks on my messages. */
  ticks?: boolean;
  /** Adds (emoji) or takes back (null) my reaction. */
  onReact?: (message: Activity, emoji: string | null) => Promise<void>;
  /** Sends a recorded voice note. When set, the composer gets a microphone button. */
  onVoice?: (file: File, durationMs: number) => Promise<void>;
  /** Fetches a received file so a voice note can be played here. */
  onFetchFile?: (message: Activity) => Promise<Blob>;
  /** The buttons of contact and invite cards; without it the cards are only shown. */
  cardActions?: CardActions;
}

/** Plays a voice note or audio file: fetched when asked, then played by the browser. */
function Player({ message, load }: { message: Activity; load: (m: Activity) => Promise<Blob> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  async function play() {
    setBusy(true);
    setProblem(null);
    try {
      setUrl(URL.createObjectURL(await load(message)));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  if (url) return <audio controls autoPlay src={url} data-testid="audio-player" style={{ maxWidth: '100%' }} />;
  return (
    <>
      <button type="button" className="oli-msg-act" onClick={() => void play()} disabled={busy} data-testid="play-audio">
        {busy ? 'Loading…' : '▶ Play'}
      </button>
      {problem && <span className="oli-hint" role="alert"> {problem}</span>}
    </>
  );
}

const TICKS: Record<string, { mark: string; label: string }> = {
  sent: { mark: '✓', label: 'Sent' },
  delivered: { mark: '✓✓', label: 'Delivered' },
  read: { mark: '✓✓', label: 'Read' },
};

function attachmentLabel(m: Activity): string {
  const icon = m.voice ? '🎤' : m.mediaType === 'image' ? '📷' : m.mediaType === 'video' ? '🎥' : m.mediaType === 'audio' ? '🎵' : '📎';
  const name = m.voice ? 'Voice message' : m.objectName || 'file';
  const bytes = m.objectSizeBytes ?? 0;
  const size = !bytes ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const secs = m.durationMs ? Math.round(m.durationMs / 1000) : 0;
  const length = secs ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '';
  return [`${icon} ${name}`, length, size].filter(Boolean).join(' · ');
}

/** [emoji, how many, whether one of them is mine] */
function tally(m: Activity, myDid: string): [string, number, boolean][] {
  const counts = new Map<string, [number, boolean]>();
  for (const r of m.reactions ?? []) {
    if (!r?.emoji) continue;
    const [n, mine] = counts.get(r.emoji) ?? [0, false];
    counts.set(r.emoji, [n + 1, mine || r.did === myDid]);
  }
  return [...counts].map(([emoji, [n, mine]]) => [emoji, n, mine]);
}

/** How often, at most, others are told that someone is typing. */
export const TYPING_EVERY_MS = 3000;


function timeLabel(sentAt: number | null | undefined): string {
  const d = sentAtToDate(sentAt);
  return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

export default function ConversationView({
  messages,
  myDid,
  onSend,
  canSend = true,
  emptyText = 'No messages yet — say hello.',
  placeholder = 'Write a message…',
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  messageActions,
  pinnedIds,
  onAttach,
  onTyping,
  typingText,
  ticks = false,
  onReact,
  onVoice,
  onFetchFile,
  cardActions,
}: ConversationViewProps) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [micAvailable, setMicAvailable] = useState(false);
  // Read after mounting: the server render has no microphone.
  useEffect(() => setMicAvailable(canRecord()), []);
  /** The message whose ⋮ menu is open, and whether the menu opens downwards (near the top of the list). */
  const [menu, setMenu] = useState<{ id: string; down: boolean } | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const typedAt = useRef(0);

  function typed(value: string) {
    setText(value);
    if (!onTyping || !value.trim() || Date.now() - typedAt.current < TYPING_EVERY_MS) return;
    typedAt.current = Date.now();
    onTyping();
  }

  // Keep the newest message in view.
  const last = messages[messages.length - 1]?.id;
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last]);

  async function runAction(action: MessageAction) {
    setError(null);
    try {
      await action.run();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // The ⋮ menu closes on a click elsewhere or Escape.
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.('[data-msg-menu]')) setMenu(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [menu]);

  function toggleMenu(id: string, button: HTMLElement) {
    if (menu?.id === id) return setMenu(null);
    const box = scrollRef.current?.getBoundingClientRect();
    const at = button.getBoundingClientRect();
    // Opens downwards from the dots, unless there is too little room below.
    setMenu({ id, down: !box || box.bottom - at.bottom >= 260 });
  }

  async function react(message: Activity, emoji: string | null) {
    setMenu(null);
    await runAction({ key: 'react', label: 'React', run: () => onReact!(message, emoji) });
  }

  async function attach(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same file can be chosen again
    if (!file || !onAttach) return;
    setSending(true);
    setError(null);
    try {
      await onAttach(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  // The clock of a recording in progress; it stops by itself after the longest allowed time.
  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    setElapsed(0);
    const tick = setInterval(() => {
      const ms = Date.now() - started;
      setElapsed(ms);
      if (ms >= MAX_VOICE_MS) void finishVoice();
    }, 250);
    return () => clearInterval(tick);
    // finishVoice reads the current recording; the clock only needs to restart per recording
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  async function startVoice() {
    setError(null);
    try {
      setRecording(await startRecording());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function finishVoice() {
    const current = recording;
    if (!current || !onVoice) return;
    setRecording(null);
    setSending(true);
    try {
      const { file, durationMs } = await current.stop();
      await onVoice(file, durationMs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  function dropVoice() {
    recording?.cancel();
    setRecording(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    // The box empties and the message appears at once; if it fails, the text comes back so nothing is lost.
    setText('');
    typedAt.current = 0;
    setError(null);
    try {
      await onSend(body);
    } catch (err) {
      setText((now) => now || body);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="oli-chat" data-testid="conversation">
      <div className="oli-chat-scroll" ref={scrollRef}>
        {hasMore && (
          <button
            type="button"
            className="oli-btn oli-btn-sm"
            style={{ alignSelf: 'center', marginBottom: 8 }}
            onClick={onLoadMore}
            disabled={loadingMore}
            data-testid="load-earlier"
          >
            {loadingMore ? 'Loading…' : 'Load earlier messages'}
          </button>
        )}
        {messages.length === 0 && <p className="oli-hint" style={{ textAlign: 'center' }}>{emptyText}</p>}
        {messages.map((m) => {
          const mine = m.direction === 'out' || m.actorDid === myDid;
          const pinned = !!m.id && !!pinnedIds?.has(m.id);
          const actions = messageActions?.(m) ?? [];
          const hasMenu = !!m.id && ((!!onReact && !m.id.startsWith('pending-')) || actions.length > 0);
        const menuNode = hasMenu && (
              <span className="oli-msg-menu-wrap" data-msg-menu>
                <button
                  type="button"
                  className="oli-msg-act oli-msg-dots"
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === m.id}
                  aria-label="Message options"
                  onClick={(e) => toggleMenu(m.id!, e.currentTarget)}
                  data-testid="msg-menu"
                >
                  ⋮
                </button>
                {menu?.id === m.id && (
                  <div className={`oli-msg-menu ${mine ? 'to-left' : 'to-right'}${menu?.down ? ' down' : ''}`} role="menu" data-testid="msg-menu-list">
                    {onReact && (
                      <div className="oli-msg-menu-emoji" role="group" aria-label="React">
                        {REACTION_EMOJI.map((emoji) => (
                          <button key={emoji} type="button" className="oli-msg-act" onClick={() => void react(m, emoji)} data-testid="emoji-choice">
                            {emoji}
                          </button>
                        ))}
                      </div>
                    )}
                    {actions.map((a) => (
                      <button
                        key={a.key}
                        type="button"
                        role="menuitem"
                        className={`oli-msg-menu-item${a.danger ? ' danger' : ''}`}
                        onClick={() => {
                          setMenu(null);
                          void runAction(a);
                        }}
                        data-testid={`msg-action-${a.key}`}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                )}
              </span>
            );
          return (
            <div key={m.id} className={`oli-msg-row ${mine ? 'mine' : 'theirs'}`} data-testid="message">
              {!mine && <span className="oli-msg-sender">{nameFor(m.actorDid)}</span>}
              <div className="oli-msg-bubble-wrap">
              <div className={`oli-msg-bubble${pinned ? ' pinned' : ''}${hasMenu ? ' has-menu' : ''}`}>
                {pinned && <div className="oli-msg-pinned-tag" data-testid="pinned-tag">Pinned</div>}
                {m.forwarded && <div className="msg-forwarded" data-testid="forwarded-tag">↪ Forwarded{m.forwardedFrom && m.forwardedFrom !== myDid ? ` from ${nameFor(m.forwardedFrom)}` : ''}</div>}
                {/* A card replaces the plain text the backend adds for older apps. */}
                {isCard(m) ? <MessageCard message={m} myDid={myDid} actions={cardActions} /> : m.content || m.text ? <div>{m.content || m.text}</div> : null}
                {m.objectCas ? <div data-testid="attachment">{attachmentLabel(m)}</div> : null}
                {m.objectCas && onFetchFile && (m.voice || m.mediaType === 'audio') ? <Player message={m} load={onFetchFile} /> : null}
                {!m.content && !m.text && !m.objectCas && !isCard(m) ? messageText(m) : null}
              </div>
              {menuNode}
              </div>
              {(m.reactions?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} data-testid="reactions">
                  {tally(m, myDid).map(([emoji, count, own]) => (
                    <button
                      key={emoji}
                      type="button"
                      className="oli-msg-act"
                      aria-pressed={own}
                      aria-label={own ? `Take back ${emoji}` : `React with ${emoji}`}
                      style={own ? { fontWeight: 700 } : undefined}
                      disabled={!onReact}
                      onClick={() => void react(m, own ? null : emoji)}
                    >
                      {emoji}
                      {count > 1 ? ` ${count}` : ''}
                    </button>
                  ))}
                </div>
              )}
              <div className="oli-msg-foot">
                <span className="oli-msg-time">{timeLabel(m.sentAt)}</span>
                {mine && ticks && TICKS[m.status ?? ''] ? (
                  <span
                    className="oli-msg-time"
                    data-testid="tick"
                    data-status={m.status}
                    title={TICKS[m.status!].label}
                    aria-label={TICKS[m.status!].label}
                    style={m.status === 'read' ? { color: '#2f9bff' } : undefined}
                  >
                    {TICKS[m.status!].mark}
                  </span>
                ) : (
                  mine && m.status && m.status !== 'sent' && <span className="oli-msg-time">{m.status}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {error && (
        <div className="auth-msg error" role="alert" data-testid="send-error">
          {error}
        </div>
      )}

      {typingText && (
        <p className="oli-hint" data-testid="typing" aria-live="polite">
          {typingText}
        </p>
      )}

      {canSend ? (
        <form className="oli-chat-composer" onSubmit={submit}>
          {onAttach && (
            <>
              <input ref={fileRef} type="file" hidden onChange={attach} aria-label="Choose a file to send" data-testid="attach-input" />
              <button type="button" className="oli-msg-act" onClick={() => fileRef.current?.click()} disabled={sending} aria-label="Attach a file" data-testid="attach-button">
                <Icon name="upload" size={16} />
              </button>
            </>
          )}
          {recording ? (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10 }} data-testid="recording">
              <span aria-hidden="true" style={{ color: '#e53935' }}>●</span>
              <span>Recording {clockText(elapsed)}</span>
              <button type="button" className="oli-msg-act" onClick={dropVoice} data-testid="voice-cancel">Cancel</button>
              <button type="button" className="oli-btn oli-btn-primary oli-btn-sm" onClick={() => void finishVoice()} data-testid="voice-send">Send voice note</button>
            </div>
          ) : (
            <>
              {onVoice && micAvailable && (
                <button type="button" className="oli-msg-act" onClick={() => void startVoice()} disabled={sending} aria-label="Record a voice note" data-testid="voice-record">
                  🎤
                </button>
              )}
              <input
                value={text}
                onChange={(e) => typed(e.target.value)}
                placeholder={placeholder}
                aria-label="Message"
                data-testid="composer-input"
              />
              <button type="submit" className="oli-chat-send" disabled={!text.trim()} aria-label="Send" data-testid="composer-send">
                <Icon name="send" size={16} />
              </button>
            </>
          )}
        </form>
      ) : (
        <p className="oli-hint" style={{ textAlign: 'center' }}>You can read this circle but not post in it.</p>
      )}
    </div>
  );
}

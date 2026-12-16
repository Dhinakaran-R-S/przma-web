'use client';

/** What a circle's owner or admin can do to bring people in, kept out of the way until asked for. */
import { useEffect, useState } from 'react';
import Icon from '@/components/app-shell/Icon';

export default function InviteMenu({ circleName, code, onLinks, onSend, onClose }: { circleName: string; code?: string | null; onLinks: () => void; onSend: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copy = () => {
    void navigator.clipboard?.writeText(code ?? '').then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); }).catch(() => undefined);
  };

  return (
    <div className="oli-modal-overlay" onClick={onClose}>
      <div className="oli-modal invite-menu" role="dialog" aria-label={`Invite to ${circleName}`} onClick={(e) => e.stopPropagation()} data-testid="invite-menu">
        <div className="oli-modal-header">
          <h3>Invite to {circleName}</h3>
          <button className="oli-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="oli-modal-body">
          <button type="button" className="invite-choice" onClick={() => { onClose(); onSend(); }} data-testid="invite-send">
            <Icon name="send" size={18} />
            <span><strong>Send an invite in PRZMA</strong><small>Pick people you know. They get it as a message.</small></span>
          </button>
          {code && (
            <button type="button" className="invite-choice" onClick={() => { onClose(); onLinks(); }} data-testid="invite-links-open">
              <Icon name="link" size={18} />
              <span><strong>Invite links</strong><small>Share a link that works for a while, then stops.</small></span>
            </button>
          )}
          {code && (
            <div className="invite-code-box">
              <span>
                <span className="invite-code-label">Invite code</span>
                <code className="oli-invite-code" data-testid="invite-code">{code}</code>
              </span>
              <button type="button" className="oli-btn oli-btn-sm" onClick={copy} data-testid="invite-code-copy"><Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy'}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

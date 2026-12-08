import type { AttachmentResponse } from '@sisoda/shared';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, upload } from '../api';
import { Dialog, DialogActions, FormError, primaryButton, secondaryButton } from '../ui';
import { usePrefs } from './audio';
import type { Clip } from './clips';
import { saveClip, useVoice } from './connection';
import { PillButton } from './VoicePanel';

function ClipIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="6" width="13" height="12" rx="2" />
      <path d="m16 10 5-3v10l-5-3" />
      <circle cx="9.5" cy="12" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

// In the call bar while clips are on: saves the last 30 seconds, then offers to post or download them.
export function ClipButton() {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const voice = useVoice();
  const [saving, setSaving] = useState(false);
  const [clip, setClip] = useState<Clip | null>(null);
  const [empty, setEmpty] = useState(false);
  if (!prefs.clipsEnabled || voice.status !== 'connected' || !voice.channelId) return null;
  const channelId = voice.channelId;

  async function take() {
    setSaving(true);
    setEmpty(false);
    try {
      const saved = await saveClip();
      if (saved && saved.blob.size > 0) setClip(saved);
      else setEmpty(true);
    } catch (err) {
      console.error('Saving a clip failed', err);
      setEmpty(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PillButton label={saving ? t('clips.saving') : t('clips.take')} active={saving} onClick={() => void take()}>
        <ClipIcon />
      </PillButton>
      {empty && (
        <Dialog title={t('clips.ready')} onClose={() => setEmpty(false)}>
          <p className="text-sm text-muted">{t('clips.empty')}</p>
        </Dialog>
      )}
      {clip && <ClipDialog clip={clip} channelId={channelId} onClose={() => setClip(null)} />}
    </>
  );
}

function ClipDialog({ clip, channelId, onClose }: { clip: Clip; channelId: string; onClose: () => void }) {
  const { t } = useTranslation('voice');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  const url = useMemo(() => URL.createObjectURL(clip.blob), [clip.blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const type = clip.blob.type.split(';')[0] || (clip.video ? 'video/webm' : 'audio/webm');
  const fileName = `${t('clips.filename')}.${type === 'audio/mp4' ? 'm4a' : 'webm'}`;

  // The voice channel's own chat, or the DM the call belongs to.
  async function send() {
    setState('sending');
    setError(null);
    try {
      const body = new FormData();
      body.append('file', new File([clip.blob], fileName, { type }));
      const { attachment } = await upload<AttachmentResponse>(`/api/channels/${channelId}/attachments`, body, { onProgress: () => {} });
      await api(`/api/channels/${channelId}/messages`, {
        method: 'POST',
        body: { content: '', attachmentIds: [attachment.id], nonce: crypto.randomUUID() },
      });
      setState('sent');
    } catch (err) {
      setState('idle');
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog title={t('clips.ready')} onClose={onClose}>
      <p className="text-sm text-muted">
        {state === 'sent'
          ? t('clips.sent')
          : t('clips.readyHint', { seconds: clip.seconds, kind: t(clip.video ? 'clips.video' : 'clips.audio') })}
      </p>
      <FormError message={error} />
      <DialogActions>
        <a href={url} download={fileName} className={secondaryButton}>
          {t('clips.download')}
        </a>
        {state !== 'sent' && (
          <button type="button" className={primaryButton} disabled={state === 'sending'} onClick={() => void send()}>
            {state === 'sending' ? t('clips.sending') : t('clips.send')}
          </button>
        )}
      </DialogActions>
    </Dialog>
  );
}

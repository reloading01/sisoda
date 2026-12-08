import { hasPermission, Permission, VOICE_STATUS_MAX, type Channel } from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { formatRemaining } from '../format';
import { Dialog, DialogActions, FormError, inputClass, primaryButton, secondaryButton } from '../ui';
import { isIn, useVoice, useVoiceStates } from './connection';

function useChannelState(serverId: string, channelId: string) {
  return useVoiceStates(serverId).data?.find((c) => c.channelId === channelId) ?? null;
}

// Minute steps are enough for "open for 12 minutes"; the row doesn't tick every second.
function useMinuteClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// How long an occupied room has been open, for the end of its row; minutes at the least.
export function useRoomOpenFor(serverId: string, channelId: string) {
  const state = useChannelState(serverId, channelId);
  const now = useMinuteClock();
  if (!state?.participants.length || !state.activeSince) return null;
  return formatRemaining(Math.max(60_000, now - Date.parse(state.activeSince)));
}

// Under an occupied voice channel's name: its status, as Discord shows it.
export function VoiceStatusLine({ serverId, channelId }: { serverId: string; channelId: string }) {
  const state = useChannelState(serverId, channelId);
  if (!state?.participants.length || !state.status) return null;
  return (
    <p className="truncate pr-2 pb-0.5 pl-7 text-xs text-muted" title={state.status}>
      {state.status}
    </p>
  );
}

// The header's status: shown to everyone, editable by people in the room with the permission.
export function VoiceStatusEditor({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const state = useChannelState(serverId, channel.id);
  const [editing, setEditing] = useState(false);
  const status = state?.participants.length ? state.status : null;
  const canSet =
    hasPermission(channel.permissions, Permission.SET_VOICE_CHANNEL_STATUS) &&
    ((isIn(voice, channel.id) && voice.status === 'connected') ||
      (hasPermission(channel.permissions, Permission.MANAGE_CHANNELS) && !!state?.participants.length));
  if (!status && !canSet) return null;
  const label = status ? t('status.edit') : t('status.set');
  return (
    <>
      {canSet ? (
        <button
          type="button"
          title={label}
          onClick={() => setEditing(true)}
          className={`min-w-0 truncate rounded-md px-1.5 py-0.5 text-sm hover:bg-hover ${status ? 'text-muted hover:text-text' : 'text-faint hover:text-muted'}`}
        >
          {status ?? label}
        </button>
      ) : (
        <span className="min-w-0 truncate text-sm text-muted" title={status ?? undefined}>
          {status}
        </span>
      )}
      {editing && <StatusDialog channelId={channel.id} current={status} onClose={() => setEditing(false)} />}
    </>
  );
}

function StatusDialog({ channelId, current, onClose }: { channelId: string; current: string | null; onClose: () => void }) {
  const { t } = useTranslation('voice');
  const [text, setText] = useState(current ?? '');
  const save = useMutation({
    mutationFn: (status: string | null) => api<void>(`/api/voice/${channelId}/status`, { method: 'PUT', body: { status } }),
    onSuccess: onClose,
  });
  return (
    <Dialog title={t('status.title')} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(text.trim() || null);
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm font-medium text-muted">
          {t('status.label')}
          <input
            autoFocus
            value={text}
            maxLength={VOICE_STATUS_MAX}
            placeholder={t('status.placeholder')}
            onChange={(e) => setText(e.target.value)}
            className={inputClass}
          />
        </label>
        <p className="text-xs text-faint">{t('status.hint')}</p>
        <FormError message={save.error?.message} />
        <DialogActions>
          {current && (
            <button type="button" className={`${secondaryButton} mr-auto`} disabled={save.isPending} onClick={() => save.mutate(null)}>
              {t('status.clear')}
            </button>
          )}
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('status.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

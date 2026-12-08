import type { DmChannel, PublicUser } from '@sisoda/shared';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../api';
import { FormError, primaryButton } from '../ui';
import { dmCallName, joinCall, useIncomingCall } from './calls';
import { CallStage } from './CallStage';
import { playRingback } from './cues';
import { isIn, setCallName, useCallState, useVoice } from './connection';
import { E2eeBadge, VoiceAlerts, VoiceControls } from './VoicePanel';
import { useParticipantViews, type ParticipantView } from './VoiceParticipants';

export function DmCallPanel({ channel }: { channel: DmChannel }) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const voice = useVoice();
  const call = useCallState(channel.id).data;
  const incoming = useIncomingCall()?.channelId === channel.id;
  const participants = useParticipantViews(call?.participants ?? [], channel.id);
  const inCall = isIn(voice, channel.id);
  const name = dmCallName(channel, me.id);

  useEffect(() => {
    if (inCall) setCallName(channel.id, name);
  }, [inCall, channel.id, name]);

  const error = voice.error?.channelId === channel.id ? voice.error : null;
  const ringing = call?.ringing ?? null;
  const joining = voice.joining === channel.id;
  const others = participants.filter((p) => !p.self);
  const calling = inCall && ringing?.caller.id === me.id && others.length === 0;
  const ringUntil = calling ? Date.parse(ringing.expiresAt) : null;

  useEffect(() => {
    if (ringUntil !== null) return playRingback(ringUntil);
  }, [ringUntil]);

  if (!inCall && !joining && !ringing && participants.length === 0 && !error) return null;
  const connected = inCall && voice.status !== 'connecting';

  // The room list arrives a moment after joining; until then show ourselves, and while our call
  // rings, the people being rung, so the stage never starts empty.
  const local = (user: PublicUser, ring: boolean): ParticipantView => ({
    user,
    muted: !ring && voice.muted,
    deafened: !ring && voice.deafened,
    serverMuted: false,
    serverDeafened: false,
    camera: false,
    screen: false,
    joinedAt: '',
    allowClips: false,
    speaking: false,
    self: !ring,
    ringing: ring,
  });
  const meUser = channel.recipients.find((r) => r.id === me.id);
  const shown = [...participants];
  if ((inCall || joining) && meUser && !shown.some((p) => p.self)) shown.unshift(local(meUser, false));
  if (ringing?.caller.id === me.id && (inCall || joining)) {
    for (const user of channel.recipients) {
      if (user.id !== me.id && !shown.some((p) => p.user.id === user.id)) shown.push(local(user, true));
    }
  }

  return (
    <section aria-label={t('call.panel')} className="flex shrink-0 flex-col border-b border-border bg-sunken">
      <div className="flex items-center gap-2 px-4 pt-3">
        <p role="status" className={`flex items-center gap-1.5 text-sm font-semibold ${inCall ? 'text-success' : 'text-muted'}`}>
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${inCall ? 'bg-success' : 'bg-muted'} ${calling || joining ? 'motion:animate-pulse' : ''}`}
          />
          {calling ? t('call.calling') : joining || (inCall && !connected) ? t('panel.connecting') : t('call.active')}
        </p>
        {connected && <E2eeBadge />}
      </div>
      {shown.length > 0 && (
        <div className="max-h-[45vh] overflow-y-auto px-3 py-2 md:max-h-80 has-data-spotlight:h-[65dvh] has-data-spotlight:max-h-none">
          {/* The panel is short, so 16:9 tiles are kept narrow enough to fit its height. */}
          <div
            className={`mx-auto w-full has-data-spotlight:h-full has-data-spotlight:max-w-none ${
              shown.length === 1 ? 'max-w-md' : 'max-w-3xl'
            }`}
          >
            <CallStage serverId={null} participants={shown} connected={connected} />
          </div>
        </div>
      )}
      <div className="flex flex-col items-center gap-1 px-4 pb-3">
        {error && <FormError message={error.message ?? t(`errors.${error.code}`)} />}
        {inCall ? (
          <>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1 sm:gap-3">
              <VoiceControls leaveLabel={calling ? t('call.cancel') : t('call.leave')} />
            </div>
            <VoiceAlerts />
          </>
        ) : (
          (ringing || participants.length > 0) &&
          !incoming && (
            <button type="button" className={primaryButton} disabled={joining} onClick={() => joinCall(channel, me.id)}>
              {joining ? t('panel.connecting') : t('call.join')}
            </button>
          )
        )}
      </div>
    </section>
  );
}

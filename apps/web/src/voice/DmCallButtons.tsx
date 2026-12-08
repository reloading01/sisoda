import type { DmChannel } from '@sisoda/shared';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../api';
import { startCall } from './calls';
import { isIn, useCallState, useVoice } from './connection';
import { CameraIcon, PhoneIcon } from './icons';

const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) ease-sis hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-50';

export function DmCallButtons({ channel }: { channel: DmChannel }) {
  const { t } = useTranslation('voice');
  const me = useCurrentUser();
  const voice = useVoice();
  // Keeps the call state cached: startCall reads it to decide between ringing and joining.
  useCallState(channel.id);
  const busy = isIn(voice, channel.id) || voice.joining === channel.id;
  return (
    <>
      <button
        type="button"
        className={iconButton}
        aria-label={t('call.voice')}
        title={t('call.voice')}
        disabled={busy}
        onClick={() => startCall(channel, me.id, false)}
      >
        <PhoneIcon />
      </button>
      <button
        type="button"
        className={iconButton}
        aria-label={t('call.video')}
        title={t('call.video')}
        disabled={busy}
        onClick={() => startCall(channel, me.id, true)}
      >
        <CameraIcon />
      </button>
    </>
  );
}

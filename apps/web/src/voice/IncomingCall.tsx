import { displayNameOf, type CallRinging } from '@sisoda/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useCurrentUser } from '../api';
import { Avatar, FormError } from '../ui';
import { acceptCall, declineCall, dismissIncoming, useIncomingCall } from './calls';
import { playRingtone } from './cues';
import { CameraIcon, HangUpIcon, PhoneIcon } from './icons';

function Card({ call }: { call: CallRinging }) {
  const { t } = useTranslation('voice');
  const navigate = useNavigate();
  const me = useCurrentUser();
  const titleId = useId();
  const kindId = useId();
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const silent = me.status === 'DND';
  const acceptRef = useRef<HTMLButtonElement>(null);

  // Take focus only when it would not interrupt typing; the alertdialog role announces the call either way.
  useEffect(() => {
    const previous = document.activeElement;
    const typing =
      previous instanceof HTMLElement && (previous.isContentEditable || previous.closest('input, textarea, select') !== null);
    if (!typing) acceptRef.current?.focus();
    const card = acceptRef.current?.closest('[role=alertdialog]');
    return () => {
      const focusInCard = document.activeElement === document.body || card?.contains(document.activeElement);
      if (!typing && focusInCard && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const expires = Date.parse(call.expiresAt);
    const timer = setTimeout(() => dismissIncoming(call.channelId), Math.max(0, expires - Date.now()) + 1000);
    const stop = silent ? null : playRingtone(expires);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [call, silent]);

  const roundButton =
    'flex size-14 items-center justify-center rounded-full text-accent-fg transition-[background-color,scale] duration-(--sis-duration-fast) motion:active:scale-[0.97] disabled:opacity-60 [&_svg]:size-6';
  return (
    <div className="sis-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-sunken/70 sm:p-4">
      <div
        role="alertdialog"
        aria-label={t('call.incoming')}
        aria-describedby={`${titleId} ${kindId}`}
        className="sis-pop-in flex h-full w-full flex-col items-center justify-center gap-6 bg-raised px-6 py-10 sm:h-auto sm:w-80 sm:rounded-xl sm:border sm:border-border sm:shadow-pop"
      >
        <div className="relative flex items-center justify-center">
          <span aria-hidden className="absolute inset-0 rounded-full bg-success/25 motion:animate-ping" />
          <span aria-hidden className="absolute -inset-2 rounded-full border-2 border-success/40" />
          <Avatar user={call.caller} size="lg" />
        </div>
        <div className="flex min-w-0 flex-col items-center gap-1 text-center">
          <h2 id={titleId} className="max-w-full truncate text-xl font-semibold">
            {displayNameOf(call.caller)}
          </h2>
          <p id={kindId} className="text-sm text-muted">
            {t(call.video ? 'call.incomingVideo' : 'call.incomingVoice')}
          </p>
        </div>
        <FormError message={error} />
        <div className="flex items-start gap-10">
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              aria-label={t('call.decline')}
              className={`${roundButton} bg-danger hover:bg-danger/85`}
              disabled={declining}
              onClick={() => {
                setDeclining(true);
                setError(null);
                declineCall(call.channelId).catch((err: unknown) => {
                  console.error('Declining the call failed', err);
                  setError(t('call.declineFailed'));
                  setDeclining(false);
                });
              }}
            >
              <HangUpIcon />
            </button>
            <span aria-hidden className="text-xs text-muted">
              {t('call.decline')}
            </span>
          </div>
          <div className="flex flex-col items-center gap-2">
            <button
              ref={acceptRef}
              type="button"
              aria-label={t('call.accept')}
              className={`${roundButton} bg-success hover:bg-success/85`}
              onClick={() => {
                navigate(`/app/dm/${call.channelId}`);
                acceptCall(call);
              }}
            >
              {call.video ? <CameraIcon /> : <PhoneIcon />}
            </button>
            <span aria-hidden className="text-xs text-muted">
              {t('call.accept')}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function IncomingCall() {
  const call = useIncomingCall();
  return call ? <Card key={`${call.channelId}:${call.expiresAt}`} call={call} /> : null;
}

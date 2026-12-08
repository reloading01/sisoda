import { hasPermission, Permission, type Channel } from '@sisoda/shared';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PrivateBadge, SpeakerIcon, StageIcon } from '../icons';
import { isIn, join, useChannelParticipants, useVoice } from './connection';
import { useStage } from './stage';
import { useRoomOpenFor } from './VoiceStatus';

export function VoiceChannelLink({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('voice');
  const openFor = useRoomOpenFor(serverId, channel.id);
  const count = useChannelParticipants(serverId, channel.id).length;
  const voice = useVoice();
  const here = isIn(voice, channel.id);
  const stage = channel.type === 'STAGE';
  return (
    <Link
      to={`/app/servers/${serverId}/${channel.id}`}
      aria-label={channel.name}
      onClick={(e) => {
        const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
        if (plain && hasPermission(channel.permissions, Permission.CONNECT)) void join(serverId, channel.id);
      }}
      className={`flex h-full min-w-0 flex-1 items-center gap-1.5 ${here ? 'text-text' : ''}`}
    >
      <span className={`relative shrink-0 ${here ? 'text-success' : 'text-faint'} ${channel.private ? 'mr-1' : ''}`}>
        {stage ? <StageIcon /> : <SpeakerIcon />}
        {channel.private && <PrivateBadge />}
      </span>
      <span className="truncate">{channel.name}</span>
      {(openFor || (!stage && channel.userLimit > 0)) && (
        <span className="ml-auto flex shrink-0 items-center gap-2 pr-1 text-xs text-faint tabular-nums">
          {openFor && (
            <span className="font-medium text-success" title={t('status.activeFor', { time: openFor })}>
              {openFor}
            </span>
          )}
          {!stage && channel.userLimit > 0 && (
            <span aria-hidden>
              {count}/{channel.userLimit}
            </span>
          )}
        </span>
      )}
    </Link>
  );
}

// Under a live stage's row: the topic, so the list shows what is on without opening it.
export function StageLiveLine({ serverId, channelId }: { serverId: string; channelId: string }) {
  const { t } = useTranslation('voice');
  const live = useStage(serverId, channelId)?.live;
  if (!live) return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 pt-px pr-2 pb-1 pl-6 text-xs text-muted">
      <span className="shrink-0 rounded-sm bg-accent px-1 text-[10px] leading-4 font-bold tracking-wide text-accent-fg">
        {t('stageChannel.live')}
      </span>
      <span className="truncate" title={live.topic}>
        {live.topic}
      </span>
    </p>
  );
}

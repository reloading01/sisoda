import type { VoiceParticipant } from '@sisoda/shared';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../api';
import { UserCard } from '../components/userCard';
import { useUserMenu } from '../components/userMenu';
import { useDisplayName } from '../servers';
import { Avatar, Menu, useContextMenu } from '../ui';
import { MoreIcon } from '../icons';
import { isIn, useChannelParticipants, useVoice } from './connection';
import { CameraIcon, HeadphonesOffIcon, MicOffIcon } from './icons';
import { useStage } from './stage';

export interface ParticipantView extends VoiceParticipant {
  speaking: boolean;
  self: boolean;
  // Being rung in a DM call and not joined yet.
  ringing?: boolean;
}

// Our own mute/deafen state is shown from the local store; the relayed copy arrives a round trip later.
export function useParticipantViews(participants: VoiceParticipant[], channelId: string): ParticipantView[] {
  const voice = useVoice();
  const me = useCurrentUser();
  const here = isIn(voice, channelId);
  return [...participants]
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))
    .map((p) => {
      const self = p.user.id === me.id;
      const local = self && here;
      return {
        ...p,
        self,
        muted: local ? voice.muted : p.muted,
        deafened: local ? voice.deafened : p.deafened,
        camera: local ? voice.camera : p.camera,
        screen: local ? voice.screen : p.screen,
        speaking: here && voice.speaking.has(p.user.id),
      };
    });
}

export function speakingOutline(speaking: boolean) {
  return speaking ? 'outline-2 outline-offset-1 outline-success' : '';
}

type MuteState = Pick<VoiceParticipant, 'muted' | 'deafened' | 'serverMuted' | 'serverDeafened'>;

function StateIcon({ label, danger, children }: { label: string; danger: boolean; children: ReactNode }) {
  return (
    <span role="img" aria-label={label} title={label} className={`shrink-0 ${danger ? 'text-danger' : 'text-faint'}`}>
      {children}
    </span>
  );
}

// A moderator's mute or deafen replaces the person's own one and shows in the danger color.
export function StateIcons({ participant, size = 14 }: { participant: MuteState; size?: number }) {
  const { t } = useTranslation('voice');
  return (
    <>
      {participant.serverMuted ? (
        <StateIcon label={t('state.serverMuted')} danger>
          <MicOffIcon size={size} />
        </StateIcon>
      ) : (
        participant.muted && (
          <StateIcon label={t('state.muted')} danger={false}>
            <MicOffIcon size={size} />
          </StateIcon>
        )
      )}
      {participant.serverDeafened ? (
        <StateIcon label={t('state.serverDeafened')} danger>
          <HeadphonesOffIcon size={size} />
        </StateIcon>
      ) : (
        participant.deafened && (
          <StateIcon label={t('state.deafened')} danger={false}>
            <HeadphonesOffIcon size={size} />
          </StateIcon>
        )
      )}
    </>
  );
}

// A click opens the person's profile card, like in the member list; a right click their menu.
function ParticipantRow({ serverId, participant: p }: { serverId: string; participant: ParticipantView }) {
  const { t } = useTranslation('voice');
  const { t: tc } = useTranslation();
  const name = useDisplayName(serverId, p.user);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menu = useUserMenu(p.user, serverId);
  const contextMenu = useContextMenu(tc('friends.personMenu'), menu.items);
  return (
    <li {...contextMenu.handlers} className="group/row relative">
      {contextMenu.menu}
      {menu.dialogs}
      <button
        type="button"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className="flex h-8 w-full items-center gap-2 rounded-md px-1.5 text-left text-sm text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text"
      >
        <span className={`flex rounded-full ${speakingOutline(p.speaking)}`}>
          <Avatar user={p.user} size="sm" />
        </span>
        <span className={`min-w-0 flex-1 truncate ${p.speaking ? 'text-text' : ''}`}>{name}</span>
        <StateIcons participant={p} />
        {p.camera && (
          <span role="img" aria-label={t('state.camera')} title={t('state.camera')} className="shrink-0 text-faint">
            <CameraIcon size={14} />
          </span>
        )}
        {p.screen && (
          <span
            title={t('state.screen')}
            className="inline-flex h-4 shrink-0 items-center rounded-sm bg-accent px-1 text-[10px] font-bold tracking-wide text-accent-fg"
          >
            {t('state.live')}
          </span>
        )}
      </button>
      <Menu
        label={tc('friends.personMenu')}
        items={menu.items}
        className="absolute inset-y-0 right-0.5 flex items-center opacity-0 transition-opacity duration-(--sis-duration-fast) group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-[[aria-expanded=true]]:opacity-100"
        buttonClassName="flex size-6 items-center justify-center rounded-sm bg-hover text-muted hover:text-text"
      >
        <MoreIcon />
      </Menu>
      {anchor && <UserCard user={p.user} anchor={anchor} onClose={() => setAnchor(null)} />}
    </li>
  );
}

// A stage lists its speakers by name and only counts its audience, which may run into the hundreds.
export function VoiceParticipants({ serverId, channelId, stage = false }: { serverId: string; channelId: string; stage?: boolean }) {
  const { t } = useTranslation('voice');
  const participants = useParticipantViews(useChannelParticipants(serverId, channelId), channelId);
  const speakerIds = useStage(serverId, channelId)?.speakerIds ?? [];
  const listed = stage ? participants.filter((p) => speakerIds.includes(p.user.id)) : participants;
  const listeners = participants.length - listed.length;
  if (participants.length === 0) return null;
  return (
    <ul aria-label={t('channel.participants')} className="flex flex-col gap-px pt-px pb-1 pl-6">
      {listed.map((p) => (
        <ParticipantRow key={p.user.id} serverId={serverId} participant={p} />
      ))}
      {listeners > 0 && <li className="flex h-7 items-center px-1.5 text-xs text-faint">{t('stageChannel.listeners', { count: listeners })}</li>}
    </ul>
  );
}

import { displayNameOf, type VoiceParticipant } from '@sisoda/shared';
import { useEffect } from 'react';
import { useCurrentUser } from '../api';
import { desktop } from '../desktop';
import { displayName, useMembers, useServer } from '../servers';
import { useCallState, useChannelParticipants, useVoice } from './connection';

const noParticipants: VoiceParticipant[] = [];

// Keeps the desktop app's in-game overlay showing the room we are in; renders nothing.
export function DesktopOverlaySync() {
  const voice = useVoice();
  return desktop && voice.status !== 'idle' && voice.channelId ? (
    voice.serverId ? (
      <ServerRoom serverId={voice.serverId} channelId={voice.channelId} />
    ) : (
      <CallRoom channelId={voice.channelId} />
    )
  ) : (
    <Cleared />
  );
}

function Cleared() {
  useEffect(() => desktop?.setOverlay(null), []);
  return null;
}

function ServerRoom({ serverId, channelId }: { serverId: string; channelId: string }) {
  const participants = useChannelParticipants(serverId, channelId);
  const members = useMembers(serverId).data;
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const names = new Map(members?.map((m) => [m.user.id, displayName(m)]));
  return <Publish channel={channel?.name ?? ''} participants={participants} names={names} />;
}

function CallRoom({ channelId }: { channelId: string }) {
  const participants = useCallState(channelId).data?.participants ?? noParticipants;
  const voice = useVoice();
  return <Publish channel={voice.callName ?? ''} participants={participants} names={new Map()} />;
}

function Publish({ channel, participants, names }: { channel: string; participants: VoiceParticipant[]; names: Map<string, string> }) {
  const voice = useVoice();
  const me = useCurrentUser();
  const people = participants.map((p) => {
    const self = p.user.id === me.id;
    return {
      id: p.user.id,
      name: names.get(p.user.id) ?? displayNameOf(p.user),
      avatarUrl: p.user.avatarUrl ? new URL(p.user.avatarUrl, location.origin).href : null,
      speaking: voice.speaking.has(p.user.id),
      muted: self ? voice.muted : p.muted || p.serverMuted,
      deafened: self ? voice.deafened : p.deafened || p.serverDeafened,
    };
  });
  const state = JSON.stringify({ channel, people });
  useEffect(() => {
    desktop?.setOverlay(JSON.parse(state));
  }, [state]);
  useEffect(() => () => desktop?.setOverlay(null), []);
  return null;
}

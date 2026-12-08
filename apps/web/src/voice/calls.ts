import { displayNameOf, type CallRinging, type CallStateResponse, type DmChannel, type Me } from '@sisoda/shared';
import { useSyncExternalStore } from 'react';
import { api, meKey, queryClient } from '../api';
import { socket } from '../socket';
import { callKey, endUnansweredCall, getVoice, isIn, join } from './connection';

let incoming: CallRinging | null = null;
const listeners = new Set<() => void>();

function setIncoming(call: CallRinging | null) {
  incoming = call;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIncomingCall() {
  return useSyncExternalStore(subscribe, () => incoming);
}

export function dismissIncoming(channelId: string) {
  if (incoming?.channelId === channelId) setIncoming(null);
}

export function dmCallName(channel: DmChannel, meId: string) {
  return (
    channel.name ??
    channel.recipients
      .filter((user) => user.id !== meId)
      .map(displayNameOf)
      .join(', ')
  );
}

// Rings the others only when nobody else is in the call or ringing it; otherwise this simply joins.
// Our own entry or ringing may be left over from a crashed or reloaded tab, so they do not count.
export function startCall(channel: DmChannel, meId: string, video: boolean) {
  const call = queryClient.getQueryData<CallStateResponse>(callKey(channel.id));
  const ring =
    !call || ((!call.ringing || call.ringing.caller.id === meId) && call.participants.every((p) => p.user.id === meId));
  void join(null, channel.id, { ring, video, callName: dmCallName(channel, meId) });
}

export function joinCall(channel: DmChannel, meId: string) {
  void join(null, channel.id, { callName: dmCallName(channel, meId) });
}

export function acceptCall(call: CallRinging) {
  setIncoming(null);
  void join(null, call.channelId, { video: call.video, callName: displayNameOf(call.caller) });
}

export async function declineCall(channelId: string) {
  await api<void>(`/api/dms/${channelId}/call/decline`, { method: 'POST' });
  dismissIncoming(channelId);
}

socket.on('call:ringing', (call) => {
  queryClient.setQueryData<CallStateResponse>(callKey(call.channelId), (state) => state && { ...state, ringing: call });
  const me = queryClient.getQueryData<Me | null>(meKey);
  if (call.caller.id !== me?.id && !isIn(getVoice(), call.channelId)) setIncoming(call);
});

socket.on('call:ended', ({ channelId, reason }) => {
  queryClient.setQueryData<CallStateResponse>(callKey(channelId), (state) => state && { ...state, ringing: null });
  dismissIncoming(channelId);
  if (reason === 'declined' || reason === 'missed') endUnansweredCall(channelId, reason);
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === 'updated' && event.query.queryKey[0] === meKey[0] && event.query.state.data === null) setIncoming(null);
});

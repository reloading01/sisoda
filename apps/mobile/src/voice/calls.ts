import { displayNameOf, type CallRinging, type CallStateResponse, type DmChannel, type Me } from '@sisoda/shared';
import { useSyncExternalStore } from 'react';
import SisodaPush from '../../modules/push-notifications';
import { api, meKey, queryClient } from '../api';
import { dmName } from '../social';
import { socket } from '../socket';
import { callKey, endUnansweredCall, getVoice, isIn, join } from './connection';

let incoming: CallRinging | null = null;
const listeners = new Set<() => void>();

function setIncoming(call: CallRinging | null) {
  incoming = call;
  for (const listener of listeners) listener();
}

export function useIncomingCall() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => incoming,
  );
}

// Answering starts the join at once, so a ring read back while it connects is the one being answered.
const joiningOrIn = (channelId: string) => isIn(getVoice(), channelId) || getVoice().joining === channelId;

function dismissIncoming(channelId: string) {
  if (incoming?.channelId === channelId) setIncoming(null);
}

// Rings the others only when nobody else is in the call or ringing it; otherwise this simply joins.
// Our own entry or ringing may be left over from a crashed session, so they do not count.
export function startCall(channel: DmChannel, meId: string, video: boolean) {
  const call = queryClient.getQueryData<CallStateResponse>(callKey(channel.id));
  const ring = !call || ((!call.ringing || call.ringing.caller.id === meId) && call.participants.every((p) => p.user.id === meId));
  void join(null, channel.id, { ring, video, label: dmName(channel, meId) });
}

export function acceptCall(call: CallRinging) {
  setIncoming(null);
  SisodaPush?.endCall(call.channelId, null);
  void join(null, call.channelId, { video: call.video, label: displayNameOf(call.caller) });
}

export async function declineCall(channelId: string) {
  dismissIncoming(channelId);
  SisodaPush?.endCall(channelId, null);
  await api<void>(`/api/dms/${channelId}/call/decline`, { method: 'POST' });
}

socket.on('call:ringing', (call) => {
  queryClient.setQueryData<CallStateResponse>(callKey(call.channelId), (state) => state && { ...state, ringing: call });
  const me = queryClient.getQueryData<Me | null>(meKey);
  if (call.caller.id !== me?.id && !joiningOrIn(call.channelId)) setIncoming(call);
});

socket.on('call:ended', ({ channelId, reason }) => {
  queryClient.setQueryData<CallStateResponse>(callKey(channelId), (state) => state && { ...state, ringing: null });
  dismissIncoming(channelId);
  SisodaPush?.endCall(channelId, reason);
  if (reason === 'declined' || reason === 'missed') endUnansweredCall(channelId, reason);
});

// Answered from the call notification or its lock-screen screen: join it if it still rings.
export async function acceptRinging(channelId: string) {
  const state = await api<CallStateResponse>(`/api/dms/${channelId}/call`);
  queryClient.setQueryData(callKey(channelId), state);
  if (!state.ringing) return false;
  acceptCall(state.ringing);
  return true;
}

// Rings that started while the socket was down (the app was in the background) still show on reconnect.
socket.on('connect', () => {
  const me = queryClient.getQueryData<Me | null>(meKey);
  const dms = queryClient.getQueryData<DmChannel[]>(['dms']);
  if (!me || !dms) return;
  void Promise.all(
    // The most recent conversations only; a ring older than the list would have expired anyway.
    dms.slice(0, 10).map(async (dm) => {
      try {
        const state = await api<CallStateResponse>(`/api/dms/${dm.id}/call`);
        queryClient.setQueryData(callKey(dm.id), state);
        if (state.ringing && state.ringing.caller.id !== me.id && Date.parse(state.ringing.expiresAt) > Date.now() && !joiningOrIn(dm.id)) {
          setIncoming(state.ringing);
        }
      } catch (err) {
        console.error('Reading the call state failed', err);
      }
    }),
  );
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === 'updated' && event.query.queryKey[0] === meKey[0] && event.query.state.data === null) setIncoming(null);
});

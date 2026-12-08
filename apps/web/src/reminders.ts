import type { MessageReminder, RemindersResponse, ScheduledMessage, ScheduledMessagesResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { api, queryClient } from './api';

const remindersKey = ['reminders'] as const;
const scheduledKey = ['scheduled-messages'] as const;

export function useReminders(enabled = true) {
  return useQuery({
    queryKey: remindersKey,
    queryFn: async () => (await api<RemindersResponse>('/api/reminders')).reminders,
    enabled,
  });
}

export function upsertReminder(reminder: MessageReminder) {
  queryClient.setQueryData<MessageReminder[]>(remindersKey, (list) =>
    list && [...list.filter((r) => r.id !== reminder.id), reminder].sort((a, b) => a.remindAt.localeCompare(b.remindAt)),
  );
}

export const forgetReminder = (id: string) =>
  queryClient.setQueryData<MessageReminder[]>(remindersKey, (list) => list?.filter((r) => r.id !== id));

export async function createReminder(channelId: string, messageId: string, remindAt: Date) {
  const { reminder } = await api<{ reminder: MessageReminder }>(`/api/channels/${channelId}/messages/${messageId}/reminders`, {
    method: 'POST',
    body: { remindAt: remindAt.toISOString() },
  });
  upsertReminder(reminder);
  return reminder;
}

export async function setReminderDone(id: string, done: boolean) {
  upsertReminder((await api<{ reminder: MessageReminder }>(`/api/reminders/${id}`, { method: 'PATCH', body: { done } })).reminder);
}

export async function deleteReminder(id: string) {
  await api<void>(`/api/reminders/${id}`, { method: 'DELETE' });
  forgetReminder(id);
}

// The presets of the "Hatırlat" menu; "tomorrow" is 09:00 the next day.
export const reminderPresets = ['30m', '1h', '3h', 'tomorrow'] as const;
export type ReminderPreset = (typeof reminderPresets)[number];
export function presetTime(preset: ReminderPreset, now = new Date()) {
  if (preset === 'tomorrow') {
    const at = new Date(now);
    at.setDate(at.getDate() + 1);
    at.setHours(9, 0, 0, 0);
    return at;
  }
  const minutes = { '30m': 30, '1h': 60, '3h': 180 }[preset];
  return new Date(now.getTime() + minutes * 60_000);
}

export function useScheduledMessages(enabled = true) {
  return useQuery({
    queryKey: scheduledKey,
    queryFn: async () => (await api<ScheduledMessagesResponse>('/api/scheduled-messages')).messages,
    enabled,
  });
}

export function upsertScheduled(scheduled: ScheduledMessage) {
  queryClient.setQueryData<ScheduledMessage[]>(scheduledKey, (list) =>
    list && [...list.filter((s) => s.id !== scheduled.id), scheduled].sort((a, b) => a.sendAt.localeCompare(b.sendAt)),
  );
}

export const forgetScheduled = (id: string) =>
  queryClient.setQueryData<ScheduledMessage[]>(scheduledKey, (list) => list?.filter((s) => s.id !== id));

export async function scheduleMessage(channelId: string, input: { content: string; replyToId: string | null; sendAt: Date }) {
  const { scheduled } = await api<{ scheduled: ScheduledMessage }>(`/api/channels/${channelId}/scheduled-messages`, {
    method: 'POST',
    body: { content: input.content, replyToId: input.replyToId, sendAt: input.sendAt.toISOString() },
  });
  upsertScheduled(scheduled);
}

export async function editScheduled(id: string, input: { content?: string; sendAt?: Date }) {
  const { scheduled } = await api<{ scheduled: ScheduledMessage }>(`/api/scheduled-messages/${id}`, {
    method: 'PATCH',
    body: { content: input.content, sendAt: input.sendAt?.toISOString() },
  });
  upsertScheduled(scheduled);
}

export async function cancelScheduled(id: string) {
  await api<void>(`/api/scheduled-messages/${id}`, { method: 'DELETE' });
  forgetScheduled(id);
}

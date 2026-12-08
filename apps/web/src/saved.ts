import type { SavedIdsResponse } from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, queryClient } from './api';

export const savedKeys = { ids: ['saved', 'ids'] as const, list: ['saved', 'list'] as const };

export function useSavedIds() {
  return useQuery({
    queryKey: savedKeys.ids,
    queryFn: async () => new Set((await api<SavedIdsResponse>('/api/saved/ids')).messageIds),
  });
}

// Also called for saved:updated, which keeps other tabs in step.
export function applySaved(messageId: string, saved: boolean) {
  queryClient.setQueryData<Set<string>>(savedKeys.ids, (ids) => {
    const next = new Set(ids);
    if (saved) next.add(messageId);
    else next.delete(messageId);
    return next;
  });
  void queryClient.invalidateQueries({ queryKey: savedKeys.list });
}

export function useToggleSaved() {
  return useMutation({
    mutationFn: async ({ messageId, saved }: { messageId: string; saved: boolean }) => {
      await api<void>(`/api/saved/${messageId}`, { method: saved ? 'PUT' : 'DELETE' });
      return { messageId, saved };
    },
    onSuccess: ({ messageId, saved }) => applySaved(messageId, saved),
  });
}

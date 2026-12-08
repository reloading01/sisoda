import { wikiTitleKey, type WikiPageSummary, type WikiPagesResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { api, queryClient } from './api';
import { onReconnect, socket } from './socket';

export const wikiKeys = {
  all: (serverId: string) => ['wiki', serverId] as const,
  list: (serverId: string) => ['wiki', serverId, 'list'] as const,
  page: (serverId: string, slug: string) => ['wiki', serverId, 'page', slug] as const,
  revisions: (serverId: string, pageId: string) => ['wiki', serverId, 'revisions', pageId] as const,
  revision: (serverId: string, pageId: string, revisionId: string) => ['wiki', serverId, 'revision', pageId, revisionId] as const,
};

export const wikiListQuery = (serverId: string) => ({
  queryKey: wikiKeys.list(serverId),
  queryFn: () => api<WikiPagesResponse>(`/api/servers/${serverId}/wiki`),
  staleTime: 60_000,
});

export function useWikiPages(serverId: string | null) {
  return useQuery({ ...wikiListQuery(serverId ?? ''), enabled: !!serverId });
}

// Every open view of the server's wiki refetches; revisions of a page never change, so they stay.
socket.on('wiki:updated', ({ serverId }) => {
  void queryClient.invalidateQueries({
    queryKey: wikiKeys.all(serverId),
    predicate: (query) => query.queryKey[2] !== 'revision',
  });
});
onReconnect(() => void queryClient.invalidateQueries({ queryKey: ['wiki'] }));

export const wikiPath = (serverId: string, slug?: string) => `/app/servers/${serverId}/wiki${slug ? `/${slug}` : ''}`;

// [[...]] names a page by its title, or by its slug.
export function findWikiPage(pages: WikiPageSummary[] | undefined, ref: string) {
  const key = wikiTitleKey(ref);
  return pages?.find((page) => wikiTitleKey(page.title) === key) ?? pages?.find((page) => page.slug === ref.trim());
}

// "Wiki'ye ekle" is offered to those who may create pages, or edit at least one.
export function useCanAddToWiki(serverId: string | null) {
  const data = useWikiPages(serverId).data;
  return !!data && (data.canManage || data.pages.some((page) => page.canEdit));
}

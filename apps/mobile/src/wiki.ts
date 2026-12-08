import { wikiTitleKey, type WikiPage, type WikiPageResponse, type WikiPageSummary, type WikiPagesResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { api, queryClient } from './api';
import { apiUrl } from './config';
import { socket } from './socket';

// Same keys as the web client (apps/web/src/wiki.ts).
export const wikiKeys = {
  all: (serverId: string) => ['wiki', serverId] as const,
  list: (serverId: string) => ['wiki', serverId, 'list'] as const,
  page: (serverId: string, slug: string) => ['wiki', serverId, 'page', slug] as const,
  revisions: (serverId: string, pageId: string) => ['wiki', serverId, 'revisions', pageId] as const,
  revision: (serverId: string, pageId: string, revisionId: string) => ['wiki', serverId, 'revision', pageId, revisionId] as const,
};

export function useWikiPages(serverId: string | null) {
  return useQuery({
    queryKey: wikiKeys.list(serverId ?? ''),
    queryFn: () => api<WikiPagesResponse>(`/api/servers/${serverId}/wiki`),
    enabled: !!serverId,
    staleTime: 60_000,
  });
}

export function useWikiPage(serverId: string, slug: string) {
  return useQuery({
    queryKey: wikiKeys.page(serverId, slug),
    queryFn: async () => (await api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${encodeURIComponent(slug)}`)).page,
  });
}

// Every open view of the server's wiki refetches; revisions of a page never change, so they stay.
socket.on('wiki:updated', ({ serverId }) => {
  void queryClient.invalidateQueries({
    queryKey: wikiKeys.all(serverId),
    predicate: (query) => query.queryKey[2] !== 'revision',
  });
});
socket.on('connect', () => void queryClient.invalidateQueries({ queryKey: ['wiki'] }));

export function storeWikiPage(page: WikiPage) {
  queryClient.setQueryData(wikiKeys.page(page.serverId, page.slug), page);
  void queryClient.invalidateQueries({ queryKey: wikiKeys.list(page.serverId) });
}

// Top-level pages by position, each followed by its subpages.
export function wikiTree(pages: WikiPageSummary[]) {
  const byPosition = (a: WikiPageSummary, b: WikiPageSummary) => a.position - b.position || a.id.localeCompare(b.id);
  const top = pages.filter((p) => !p.parentId).sort(byPosition);
  return top.map((page) => ({ page, children: pages.filter((p) => p.parentId === page.id).sort(byPosition) }));
}

// [[...]] names a page by its title, or by its slug.
export function findWikiPage(pages: WikiPageSummary[] | undefined, ref: string) {
  const key = wikiTitleKey(ref);
  return pages?.find((page) => wikiTitleKey(page.title) === key) ?? pages?.find((page) => page.slug === ref.trim());
}

// "Rehbere ekle" is offered to those who may create pages, or edit at least one.
export function useCanAddToWiki(serverId: string | null) {
  const data = useWikiPages(serverId).data;
  return !!data && (data.canManage || data.pages.some((page) => page.canEdit));
}

export const openWikiPage = (serverId: string, slug?: string) => router.push({ pathname: '/wiki', params: { serverId, ...(slug && { slug }) } });

export const wikiWebLink = (serverId: string, slug: string) => `${apiUrl}/app/servers/${serverId}/wiki/${slug}`;

// The web's address of a page: /app/servers/:serverId/wiki/:slug.
export const wikiPathPattern = /^\/app\/servers\/([0-9a-f-]{36})\/wiki\/([a-z0-9-]+)\/?$/;

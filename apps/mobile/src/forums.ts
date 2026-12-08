import {
  hasPermission,
  Permission,
  type ForumPost,
  type ForumPostResponse,
  type ForumPostsResponse,
  type ForumSettings,
  type ForumSettingsResponse,
  type ForumSortOrder,
  type ThreadSummary,
  type UpdateForumInput,
} from '@sisoda/shared';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { api, queryClient } from './api';
import { removeThread, upsertThread } from './community';
import { socket } from './socket';

const forumKey = (channelId: string) => ['forum', channelId];
const postsKey = (channelId: string) => ['forumPosts', channelId];

type PostPages = InfiniteData<ForumPostsResponse, number>;

// Moderators of a forum: they pin, lock, delete any post and use moderator-only tags; like the web's managesThreads.
export const managesThreads = (permissions: string) =>
  hasPermission(permissions, Permission.MANAGE_MESSAGES) || hasPermission(permissions, Permission.MANAGE_CHANNELS);

export const replyCount = (post: ThreadSummary) => Math.max(0, post.messageCount - (post.starterMessageId ? 1 : 0));

export function useForum(channelId: string) {
  return useQuery({
    queryKey: forumKey(channelId),
    queryFn: async () => (await api<ForumSettingsResponse>(`/api/channels/${channelId}/forum`)).forum,
  });
}

export function useForumPosts(channelId: string, sort: ForumSortOrder, tagIds: string[], q: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: [...postsKey(channelId), sort, tagIds.join(','), q],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ sort, offset: String(pageParam) });
      if (tagIds.length) params.set('tagIds', tagIds.join(','));
      if (q) params.set('q', q);
      return api<ForumPostsResponse>(`/api/channels/${channelId}/posts?${params.toString()}`);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.reduce((n, page) => n + page.posts.length, 0) : undefined),
    enabled,
  });
}

function cachedPosts(forumId: string) {
  return queryClient.getQueriesData<PostPages>({ queryKey: postsKey(forumId) }).flatMap(([, data]) => data?.pages.flatMap((page) => page.posts) ?? []);
}

function patchPosts(forumId: string, update: (post: ForumPost) => ForumPost | null) {
  queryClient.setQueriesData<PostPages>({ queryKey: postsKey(forumId) }, (data) =>
    data && { ...data, pages: data.pages.map((page) => ({ ...page, posts: page.posts.flatMap((post) => update(post) ?? []) })) },
  );
}

// New posts and pin changes move posts around, so the lists refetch; anything else is patched in place.
function upsertPost(post: ForumPost) {
  upsertThread(post);
  const previous = cachedPosts(post.parentId).find((p) => p.id === post.id);
  if (!previous || previous.pinned !== post.pinned) {
    void queryClient.invalidateQueries({ queryKey: postsKey(post.parentId) });
    return;
  }
  patchPosts(post.parentId, (p) => (p.id === post.id ? post : p));
}

export async function createPost(forumId: string, body: { title: string; content: string; tagIds: string[]; attachmentIds: string[] }) {
  const { post } = await api<ForumPostResponse>(`/api/channels/${forumId}/posts`, { method: 'POST', body });
  upsertPost(post);
  return post;
}

// Title, tags, lock, pin and archive all go through the thread endpoint; the socket brings the updated post back.
export async function updatePost(post: ForumPost, body: { name?: string; tagIds?: string[]; locked?: boolean; pinned?: boolean }) {
  const { thread } = await api<{ thread: ThreadSummary }>(`/api/threads/${post.id}`, { method: 'PATCH', body });
  upsertThread(thread);
  patchPosts(post.parentId, (p) => (p.id === post.id ? { ...p, ...thread, ...body } : p));
  if (body.pinned !== undefined) void queryClient.invalidateQueries({ queryKey: postsKey(post.parentId) });
}

export async function deletePost(post: ForumPost) {
  await api<void>(`/api/threads/${post.id}`, { method: 'DELETE' });
  removeThread(post.parentId, post.id);
  patchPosts(post.parentId, (p) => (p.id === post.id ? null : p));
}

export async function saveForum(channelId: string, body: UpdateForumInput) {
  const { forum } = await api<ForumSettingsResponse>(`/api/channels/${channelId}/forum`, { method: 'PATCH', body });
  queryClient.setQueryData<ForumSettings>(forumKey(channelId), forum);
  return forum;
}

// A cached post by id, for screens opened from the list (edit) or the post's own header.
export function usePost(forumId: string, postId: string | undefined) {
  return useQuery({
    queryKey: ['forumPost', postId ?? ''],
    queryFn: async () => (await api<ForumPostResponse>(`/api/channels/${forumId}/posts/${postId}`)).post,
    enabled: !!postId,
    initialData: () => cachedPosts(forumId).find((p) => p.id === postId),
  });
}

socket.on('forumPost:upserted', ({ post }) => {
  upsertPost(post);
  queryClient.setQueryData(['forumPost', post.id], post);
});
socket.on('forum:updated', ({ forum }) => queryClient.setQueryData(forumKey(forum.channelId), forum));
// Replies arrive as thread updates: counts and activity change, and under "latest activity" the order too.
socket.on('thread:upserted', ({ thread }) => {
  const cached = cachedPosts(thread.parentId).find((p) => p.id === thread.id);
  if (!cached) return;
  patchPosts(thread.parentId, (p) => (p.id === thread.id ? { ...p, ...thread } : p));
  if (cached.lastMessageAt !== thread.lastMessageAt) void queryClient.invalidateQueries({ queryKey: postsKey(thread.parentId) });
});
socket.on('thread:deleted', ({ parentId, threadId }) => patchPosts(parentId, (p) => (p.id === threadId ? null : p)));
socket.on('connect', () => {
  void queryClient.invalidateQueries({ predicate: ({ queryKey }) => ['forum', 'forumPosts', 'forumPost'].includes(String(queryKey[0])) });
});

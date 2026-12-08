import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_MESSAGE,
  createForumPostSchema,
  FORUM_GUIDELINES_MAX,
  FORUM_POST_TAGS_MAX,
  FORUM_TAG_NAME_MAX,
  FORUM_TAGS_MAX,
  forumLayouts,
  forumPostTitleSchema,
  forumSortOrders,
  hasPermission,
  MESSAGE_MAX_LENGTH,
  Permission,
  type Attachment,
  type AttachmentResponse,
  type Channel,
  type ForumLayout,
  type ForumPost,
  type ForumPostResponse,
  type ForumPostsResponse,
  type ForumSettings,
  type ForumSettingsResponse,
  type ForumSortOrder,
  type ForumTag,
  type PublicUser,
  type ThreadSummary,
  type UpdateForumInput,
} from '@sisoda/shared';
import { useInfiniteQuery, useMutation, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate } from 'react-router';
import { api, ApiError, queryClient, upload, useCurrentUser } from '../api';
import { plainSnippet } from '../chat';
import { EmojiPopover } from '../emoji';
import { formatBytes, formatDateTime, formatRemaining, useNow } from '../format';
import { issueMessage } from '../i18n';
import { useDisplayName, useMembers } from '../servers';
import { onReconnect, socket } from '../socket';
import { isUnread, useChannelUnread } from '../unread';
import { useCanAddToWiki } from '../wiki';
import { Avatar, ConfirmDialog, Dialog, DialogActions, Field, FormError, Menu, primaryButton, SaveBar, secondaryButton, SelectField, Switch, TextareaField, useFormDirty, type MenuItem } from '../ui';
import { ChatIcon, CloseIcon, ChannelTypeIcon, LockIcon, MoreIcon, PencilIcon, PlusIcon, ShieldIcon, SmileIcon, UploadIcon } from '../icons';
import { TrashIcon } from '../voice/icons';
import { BookIcon, ChatContext, MessageMarkdown } from './messageContent';
import { MessagePane, PinIcon, useServerChatContext } from './messages';
import { SearchIcon } from './search';
import { RightPanel } from './rightPanel';
import { AddToWikiDialog } from '../pages/wiki';
import { managesThreads, ThreadMenuArea } from './threads';
import { Section } from '../pages/settings';

const forumKey = (channelId: string) => ['forum', channelId];
const postsKey = (channelId: string) => ['forumPosts', channelId];
const postKey = (postId: string) => ['forumPost', postId];
const postPath = (serverId: string, forumId: string, postId: string) => `/app/servers/${serverId}/${forumId}/threads/${postId}`;

type PostPages = InfiniteData<ForumPostsResponse, number>;

function useForum(channelId: string) {
  return useQuery({
    queryKey: forumKey(channelId),
    queryFn: async () => (await api<ForumSettingsResponse>(`/api/channels/${channelId}/forum`)).forum,
  });
}

function cachedPostIds(forumId: string) {
  return new Set(
    queryClient
      .getQueriesData<PostPages>({ queryKey: postsKey(forumId) })
      .flatMap(([, data]) => data?.pages.flatMap((page) => page.posts.map((p) => p.id)) ?? []),
  );
}

function patchPosts(forumId: string, update: (post: ForumPost) => ForumPost | null) {
  queryClient.setQueriesData<PostPages>({ queryKey: postsKey(forumId) }, (data) =>
    data && {
      ...data,
      pages: data.pages.map((page) => ({ ...page, posts: page.posts.flatMap((post) => update(post) ?? []) })),
    },
  );
}

// New posts and pin changes move posts around, so the lists refetch; anything else is patched in place.
function upsertPost(post: ForumPost) {
  const previous = queryClient.getQueryData<ForumPost>(postKey(post.id));
  queryClient.setQueryData(postKey(post.id), post);
  if (!cachedPostIds(post.parentId).has(post.id) || previous?.pinned !== post.pinned) {
    void queryClient.invalidateQueries({ queryKey: postsKey(post.parentId) });
    return;
  }
  patchPosts(post.parentId, (p) => (p.id === post.id ? post : p));
}

// Replies arrive as thread updates: counts and activity change, and under "latest activity" the order too.
function noteThread(thread: ThreadSummary) {
  const cached = queryClient.getQueryData<ForumPost>(postKey(thread.id));
  if (cached) queryClient.setQueryData<ForumPost>(postKey(thread.id), { ...cached, ...thread });
  if (!cachedPostIds(thread.parentId).has(thread.id)) return;
  patchPosts(thread.parentId, (p) => (p.id === thread.id ? { ...p, ...thread } : p));
  if (cached?.lastMessageAt !== thread.lastMessageAt) void queryClient.invalidateQueries({ queryKey: postsKey(thread.parentId) });
}

socket.on('forumPost:upserted', ({ post }) => upsertPost(post));
socket.on('forum:updated', ({ forum }) => queryClient.setQueryData(forumKey(forum.channelId), forum));
socket.on('thread:upserted', ({ thread }) => noteThread(thread));
socket.on('thread:deleted', ({ parentId, threadId }) => {
  patchPosts(parentId, (p) => (p.id === threadId ? null : p));
  queryClient.removeQueries({ queryKey: postKey(threadId) });
});
onReconnect(() => {
  void queryClient.invalidateQueries({ queryKey: ['forum'] });
  void queryClient.invalidateQueries({ queryKey: ['forumPosts'] });
  void queryClient.invalidateQueries({ queryKey: ['forumPost'] });
});


const replyCount = (post: ThreadSummary) => Math.max(0, post.messageCount - (post.starterMessageId ? 1 : 0));

function GalleryIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" aria-hidden>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
    </svg>
  );
}

function RowsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden>
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
    </svg>
  );
}

function SortIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3 16 4 4 4-4" />
      <path d="M7 20V4" />
      <path d="M11 4h10" />
      <path d="M11 8h7" />
      <path d="M11 12h4" />
    </svg>
  );
}

function TagChip({
  tag,
  selected,
  onToggle,
  disabled,
}: {
  tag: ForumTag;
  selected?: boolean;
  onToggle?: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('forums');
  const body = (
    <>
      {tag.emoji && <span aria-hidden className="text-[0.8125rem] leading-none">{tag.emoji}</span>}
      <span className="truncate">{tag.name}</span>
      {tag.moderated && onToggle && (
        <span className="text-faint [&_svg]:size-3" title={t('create.moderatedTag')}>
          <ShieldIcon />
        </span>
      )}
    </>
  );
  const base = 'inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border text-xs font-medium whitespace-nowrap';
  if (!onToggle) {
    return <span className={`${base} h-5 border-border bg-raised px-2 text-muted`}>{body}</span>;
  }
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
      className={`${base} h-7 px-2.5 pointer-coarse:h-8 disabled:cursor-not-allowed disabled:opacity-50 ${
        selected ? 'border-accent/60 bg-accent-soft text-text' : 'border-border bg-surface text-muted hover:bg-hover hover:text-text'
      }`}
    >
      {body}
    </button>
  );
}

function PostTags({ post, tags }: { post: ForumPost; tags: Map<string, ForumTag> }) {
  const { t } = useTranslation('forums');
  const shown = post.tagIds.flatMap((id) => tags.get(id) ?? []);
  if (!post.pinned && !post.locked && shown.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {post.pinned && (
        <span className="inline-flex h-5 items-center gap-1 rounded-full bg-accent-soft px-2 text-xs font-medium text-accent [&_svg]:size-3">
          <PinIcon />
          {t('list.pinned')}
        </span>
      )}
      {post.locked && (
        <span className="inline-flex h-5 items-center gap-1 rounded-full bg-raised px-2 text-xs font-medium text-muted [&_svg]:size-3">
          <LockIcon />
          {t('list.locked')}
        </span>
      )}
      {shown.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
    </div>
  );
}

function usePostSnippet(serverId: string, post: ForumPost) {
  const { t } = useTranslation(['forums', 'common']);
  const members = useMembers(serverId).data;
  const users = useMemo(() => new Map(members?.map((m) => [m.user.id, m.user])), [members]);
  const text = plainSnippet(post.preview, users, t('common:chat.unknownUser'))
    .replace(/[*_~`|>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || t('list.noPreview');
}

// Gallery cards are narrow: the author's avatar alone, and the activity time may take a second line.
function PostMeta({ post, serverId, gallery = false }: { post: ForumPost; serverId: string; gallery?: boolean }) {
  const { t } = useTranslation('forums');
  const now = useNow(false);
  const replies = replyCount(post);
  const last = post.lastMessageAt ?? post.createdAt;
  return (
    <span className={`flex min-w-0 items-center text-xs text-faint ${gallery ? 'flex-wrap gap-x-3 gap-y-0.5' : 'gap-3'}`}>
      <span className="flex shrink-0 items-center gap-1 [&_svg]:size-3.5">
        <ChatIcon />
        {replies === 0 ? t('list.noReplies') : t('list.replies', { count: replies })}
      </span>
      <time dateTime={last} title={formatDateTime(last)} className={gallery ? 'min-w-0' : 'min-w-0 truncate'}>
        {t('list.activity', { time: formatRemaining(now - Date.parse(last)) })}
      </time>
      {post.author && (
        <span className="ml-auto hidden min-w-0 items-center gap-1.5 sm:flex">
          <Avatar user={post.author} size="sm" />
          {!gallery && (
            <span className="truncate text-muted">
              <DisplayName serverId={serverId} user={post.author} />
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function DisplayName({ serverId, user }: { serverId: string; user: PublicUser }) {
  return useDisplayName(serverId, user);
}

function UnreadDot({ postId }: { postId: string }) {
  const { t } = useTranslation('forums');
  const state = useChannelUnread(postId);
  if (!isUnread(state)) return null;
  return <span role="img" aria-label={t('list.unread')} className="mr-1.5 mb-0.5 inline-block size-2 rounded-full bg-accent align-middle" />;
}

function PostListItem({ post, serverId, tags }: { post: ForumPost; serverId: string; tags: Map<string, ForumTag> }) {
  const snippet = usePostSnippet(serverId, post);
  const unread = isUnread(useChannelUnread(post.id));
  return (
    <li>
      <ThreadMenuArea serverId={serverId} thread={post}>
      <Link
        to={postPath(serverId, post.parentId, post.id)}
        className={`flex gap-3 rounded-lg border bg-surface px-4 py-3 hover:bg-hover ${post.pinned ? 'border-accent/30' : 'border-border'}`}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <PostTags post={post} tags={tags} />
          <h3 className={`line-clamp-2 min-w-0 break-words leading-snug ${unread ? 'font-semibold text-text' : 'font-medium text-muted'}`}>
            <UnreadDot postId={post.id} />
            {post.name}
          </h3>
          <p className="line-clamp-2 text-sm break-words text-muted">
            {post.author && (
              <span className="font-medium text-text">
                <DisplayName serverId={serverId} user={post.author} />:{' '}
              </span>
            )}
            {snippet}
          </p>
          <PostMeta post={post} serverId={serverId} />
        </div>
        {post.thumbnail && (
          <PostThumbnail thumbnail={post.thumbnail} className="size-16 shrink-0 self-center rounded-md border border-border object-cover sm:size-20" />
        )}
      </Link>
      </ThreadMenuArea>
    </li>
  );
}

// A video's first frame stands in for a picture; nothing plays in the list.
function PostThumbnail({ thumbnail, className }: { thumbnail: NonNullable<ForumPost['thumbnail']>; className: string }) {
  if (thumbnail.video) {
    return <video src={`${thumbnail.url}#t=0.1`} preload="metadata" muted playsInline aria-label={thumbnail.description ?? undefined} className={className} />;
  }
  return <img src={thumbnail.url} alt={thumbnail.description ?? ''} loading="lazy" className={className} />;
}

function PostGalleryItem({ post, serverId, tags }: { post: ForumPost; serverId: string; tags: Map<string, ForumTag> }) {
  const snippet = usePostSnippet(serverId, post);
  const unread = isUnread(useChannelUnread(post.id));
  return (
    <li className="min-w-0">
      <ThreadMenuArea serverId={serverId} thread={post}>
      <Link
        to={postPath(serverId, post.parentId, post.id)}
        className={`flex h-full flex-col overflow-hidden rounded-lg border bg-surface hover:bg-hover ${post.pinned ? 'border-accent/30' : 'border-border'}`}
      >
        <div
          className={`overflow-hidden border-b border-border bg-raised ${post.thumbnail ? 'aspect-[16/9]' : 'min-[480px]:aspect-[16/9]'}`}
        >
          {post.thumbnail ? (
            <PostThumbnail thumbnail={post.thumbnail} className="size-full object-cover" />
          ) : (
            <p className="line-clamp-3 p-3 text-sm break-words text-muted min-[480px]:line-clamp-5">{snippet}</p>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1.5 p-3">
          <PostTags post={post} tags={tags} />
          <h3 className={`line-clamp-2 min-w-0 break-words leading-snug ${unread ? 'font-semibold text-text' : 'font-medium text-muted'}`}>
            <UnreadDot postId={post.id} />
            {post.name}
          </h3>
          <div className="mt-auto pt-1">
            <PostMeta post={post} serverId={serverId} gallery />
          </div>
        </div>
      </Link>
      </ThreadMenuArea>
    </li>
  );
}

function Guidelines({ serverId, channel, text }: { serverId: string; channel: Channel; text: string }) {
  const { t } = useTranslation('forums');
  const context = useServerChatContext(serverId, channel);
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 160 || text.split('\n').length > 2;
  return (
    <section aria-label={t('list.guidelines')} className="rounded-lg border border-border bg-surface px-4 py-3">
      <h2 className="mb-1 text-xs font-semibold tracking-wide text-faint uppercase">{t('list.guidelines')}</h2>
      <div className={`text-sm text-muted ${long && !expanded ? 'line-clamp-2' : ''}`}>
        <ChatContext value={context}>
          <MessageMarkdown content={text} />
        </ChatContext>
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="mt-1 text-xs font-medium text-muted underline underline-offset-2 hover:text-text"
        >
          {expanded ? t('list.showLess') : t('list.showMore')}
        </button>
      )}
    </section>
  );
}

const toolbarButton =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text pointer-coarse:h-10';

export function ForumView({ serverId, channel }: { serverId: string; channel: Channel }) {
  const { t } = useTranslation('forums');
  const forum = useForum(channel.id);
  const [sortChoice, setSortChoice] = useState<ForumSortOrder | null>(null);
  const [layoutChoice, setLayoutChoice] = useState<ForumLayout | null>(null);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const sort = sortChoice ?? forum.data?.defaultSort ?? 'LATEST_ACTIVITY';
  const media = channel.type === 'MEDIA';
  const layout = media ? 'GALLERY' : (layoutChoice ?? forum.data?.defaultLayout ?? 'LIST');
  const tags = forum.data?.tags ?? [];
  const tagsById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);
  const activeTags = tagFilter.filter((id) => tagsById.has(id));

  const posts = useInfiniteQuery({
    queryKey: [...postsKey(channel.id), sort, activeTags.join(','), query],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ sort, offset: String(pageParam) });
      if (activeTags.length) params.set('tagIds', activeTags.join(','));
      if (query) params.set('q', query);
      return api<ForumPostsResponse>(`/api/channels/${channel.id}/posts?${params}`);
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (last.hasMore ? pages.reduce((n, page) => n + page.posts.length, 0) : undefined),
    enabled: forum.isSuccess,
  });

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = posts;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasNextPage) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: '400px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const list = posts.data?.pages.flatMap((page) => page.posts) ?? [];
  const canPost = !channel.archived && hasPermission(channel.permissions, Permission.SEND_MESSAGES) && hasPermission(channel.permissions, Permission.CREATE_THREADS);
  const filtered = activeTags.length > 0 || query !== '';

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-4 pt-4 pb-6">
        {forum.isError && <FormError message={forum.error.message} />}
        {forum.data?.guidelines && <Guidelines serverId={serverId} channel={channel} text={forum.data.guidelines} />}
        <div className="flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">{t('list.searchLabel')}</span>
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint">
              <SearchIcon />
            </span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('list.search')}
              maxLength={100}
              className="h-9 w-full rounded-md border border-field-border bg-field pr-3 pl-9 text-base text-text placeholder:text-faint hover:border-muted pointer-coarse:h-10 [&::-webkit-search-cancel-button]:hidden"
            />
          </label>
          {canPost && (
            <button type="button" className={`${primaryButton} shrink-0 gap-1.5 px-3 pointer-coarse:h-10`} onClick={() => setCreating(true)}>
              <PlusIcon />
              <span className="max-[360px]:sr-only">{t('list.newPost')}</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={t('list.tags')}
            className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-6 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tags.length > 0 && (
              <TagChip tag={{ id: '', name: t('list.allTags'), emoji: null, moderated: false }} selected={activeTags.length === 0} onToggle={() => setTagFilter([])} />
            )}
            {tags.map((tag) => (
              <TagChip
                key={tag.id}
                tag={{ ...tag, moderated: false }}
                selected={activeTags.includes(tag.id)}
                onToggle={() =>
                  setTagFilter((current) => (current.includes(tag.id) ? current.filter((id) => id !== tag.id) : [...current, tag.id]))
                }
              />
            ))}
          </div>
          <Menu
            label={t('list.sort')}
            items={forumSortOrders.map((option) => ({
              label: t(`list.sorts.${option}`),
              checked: option === sort,
              onSelect: () => setSortChoice(option),
            }))}
            buttonClassName={toolbarButton}
          >
            <SortIcon />
            <span className="hidden sm:inline">{t(`list.sorts.${sort}`)}</span>
          </Menu>
          {!media && (
          <div role="radiogroup" aria-label={t('list.layout')} className="flex shrink-0 rounded-md border border-border p-0.5">
            {forumLayouts.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={layout === option}
                aria-label={t(`list.layouts.${option}`)}
                title={t(`list.layouts.${option}`)}
                onClick={() => setLayoutChoice(option)}
                className={`flex size-7 items-center justify-center rounded-sm pointer-coarse:size-9 ${
                  layout === option ? 'bg-raised text-text' : 'text-faint hover:text-text'
                }`}
              >
                {option === 'LIST' ? <RowsIcon /> : <GalleryIcon />}
              </button>
            ))}
          </div>
          )}
        </div>
        {posts.isError && <FormError message={posts.error.message} />}
        {posts.isSuccess && list.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-12 text-center">
            <span className="mb-1 flex size-12 items-center justify-center rounded-full bg-raised text-muted">
              <ChannelTypeIcon type={channel.type} />
            </span>
            <p className="font-medium">{filtered ? t('list.noMatch') : t('list.empty')}</p>
            {filtered ? (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setTagFilter([]);
                  setSearch('');
                }}
              >
                {t('list.clearFilters')}
              </button>
            ) : (
              canPost && <p className="text-sm text-muted">{t('list.emptyHint')}</p>
            )}
          </div>
        )}
        {list.length > 0 &&
          (layout === 'LIST' ? (
            <ul className="flex flex-col gap-2">
              {list.map((post) => (
                <PostListItem key={post.id} post={post} serverId={serverId} tags={tagsById} />
              ))}
            </ul>
          ) : (
            <ul className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-3">
              {list.map((post) => (
                <PostGalleryItem key={post.id} post={post} serverId={serverId} tags={tagsById} />
              ))}
            </ul>
          ))}
        <div ref={sentinel} aria-hidden />
        {isFetchingNextPage && <p className="text-center text-sm text-muted">{t('list.loadingMore')}</p>}
      </div>
      {creating && forum.data && (
        <CreatePostDialog serverId={serverId} channel={channel} forum={forum.data} onClose={() => setCreating(false)} />
      )}
    </div>
  );
}

function fieldErrorOf(err: Error | null, field: string) {
  return err instanceof ApiError ? err.fields?.[field] : undefined;
}

interface PendingFile {
  id: string;
  file: File;
  preview: string | null;
  attachment?: Attachment;
  error?: string;
  controller: AbortController;
}

function TagPicker({
  tags,
  selected,
  onChange,
  canModerate,
  required,
  error,
}: {
  tags: ForumTag[];
  selected: string[];
  onChange: (ids: string[]) => void;
  canModerate: boolean;
  required: boolean;
  error: string | undefined;
}) {
  const { t } = useTranslation('forums');
  const usable = tags.filter((tag) => canModerate || !tag.moderated || selected.includes(tag.id));
  if (usable.length === 0) return null;
  const full = selected.length >= FORUM_POST_TAGS_MAX;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="flex w-full items-baseline justify-between gap-2 pb-1.5 text-sm font-medium text-muted">
        {t('create.tags')}
        <span className="text-xs font-normal text-faint">
          {required ? t('create.tagsRequired') : t('create.tagsOptional', { count: FORUM_POST_TAGS_MAX })}
        </span>
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {usable.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <TagChip
              key={tag.id}
              tag={tag}
              selected={on}
              disabled={(!on && full) || (tag.moderated && !canModerate)}
              onToggle={() => onChange(on ? selected.filter((id) => id !== tag.id) : [...selected, tag.id])}
            />
          );
        })}
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
    </fieldset>
  );
}

function CreatePostDialog({
  serverId,
  channel,
  forum,
  onClose,
}: {
  serverId: string;
  channel: Channel;
  forum: ForumSettings;
  onClose: () => void;
}) {
  const { t } = useTranslation(['forums', 'common']);
  const navigate = useNavigate();
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  useEffect(
    () => () =>
      filesRef.current.forEach((f) => {
        f.controller.abort();
        if (f.preview) URL.revokeObjectURL(f.preview);
      }),
    [],
  );
  const canAttach = hasPermission(channel.permissions, Permission.ATTACH_FILES);
  const canModerate = managesThreads(channel.permissions);

  const create = useMutation({
    mutationFn: (body: { title: string; content: string; tagIds: string[]; attachmentIds: string[] }) =>
      api<ForumPostResponse>(`/api/channels/${channel.id}/posts`, { method: 'POST', body }),
    onSuccess: ({ post }) => {
      upsertPost(post);
      onClose();
      navigate(postPath(serverId, channel.id, post.id));
    },
  });

  function addFiles(list: FileList | null) {
    if (!list) return;
    const picked = [...list];
    if (files.length + picked.length > ATTACHMENTS_PER_MESSAGE) {
      setErrors((e) => ({ ...e, files: t('common:chat.tooManyFiles', { count: ATTACHMENTS_PER_MESSAGE }) }));
      return;
    }
    const tooBig = picked.find((file) => file.size > ATTACHMENT_MAX_BYTES);
    if (tooBig) {
      setErrors((e) => ({ ...e, files: t('common:chat.fileTooLarge', { name: tooBig.name, size: formatBytes(ATTACHMENT_MAX_BYTES) }) }));
      return;
    }
    setErrors((e) => ({ ...e, files: undefined }));
    for (const file of picked) {
      const item: PendingFile = {
        id: crypto.randomUUID(),
        file,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        controller: new AbortController(),
      };
      setFiles((current) => [...current, item]);
      const update = (patch: Partial<PendingFile>) => setFiles((current) => current.map((f) => (f.id === item.id ? { ...f, ...patch } : f)));
      const body = new FormData();
      body.append('file', file);
      upload<AttachmentResponse>(`/api/channels/${channel.id}/attachments`, body, { onProgress: () => {}, signal: item.controller.signal }).then(
        ({ attachment }) => update({ attachment }),
        (err: unknown) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          update({ error: err instanceof Error ? err.message : String(err) });
        },
      );
    }
  }

  function removeFile(id: string) {
    setFiles((current) => {
      const file = current.find((f) => f.id === id);
      file?.controller.abort();
      if (file?.preview) URL.revokeObjectURL(file.preview);
      return current.filter((f) => f.id !== id);
    });
  }

  const uploading = files.some((f) => !f.attachment && !f.error);
  const failed = files.some((f) => f.error);
  const required = forum.requireTag && forum.tags.length > 0;
  const media = channel.type === 'MEDIA';
  const isMedia = (type: string) => type.startsWith('image/') || type.startsWith('video/');

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    const data = new FormData(e.currentTarget);
    const attachmentIds = files.flatMap((f) => (f.attachment ? [f.attachment.id] : []));
    const parsed = createForumPostSchema.safeParse({ title: data.get('title'), content: data.get('content'), tagIds, attachmentIds });
    const next: Record<string, string | undefined> = {};
    if (!parsed.success) for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issueMessage(issue.message);
    if (parsed.success && !parsed.data.content && attachmentIds.length === 0 && !media) next.content = t('create.bodyEmpty');
    if (media && !files.some((f) => f.attachment && isMedia(f.attachment.contentType))) next.files = t('create.mediaRequired');
    if (required && tagIds.length === 0) next.tagIds = t('create.tagRequired');
    setErrors(next);
    if (parsed.success && Object.values(next).every((v) => !v)) {
      create.mutate({ title: parsed.data.title, content: parsed.data.content, tagIds: parsed.data.tagIds, attachmentIds });
    }
  }

  const serverFields = ['title', 'content', 'tagIds', 'attachmentIds'] as const;
  const fieldMessage = (field: (typeof serverFields)[number]) => errors[field] ?? fieldErrorOf(create.error, field);
  const generalError = serverFields.some((f) => fieldErrorOf(create.error, f)) ? null : create.error?.message;

  return (
    <Dialog onClose={onClose} title={t('create.title')} wide>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        {forum.guidelines && <Guidelines serverId={serverId} channel={channel} text={forum.guidelines} />}
        <Field
          label={t('create.postTitle')}
          name="title"
          autoComplete="off"
          autoFocus
          maxLength={100}
          placeholder={t('create.titlePlaceholder')}
          error={fieldMessage('title')}
        />
        <TagPicker
          tags={forum.tags}
          selected={tagIds}
          onChange={setTagIds}
          canModerate={canModerate}
          required={required}
          error={fieldMessage('tagIds')}
        />
        <TextareaField
          label={t('create.body')}
          name="content"
          rows={6}
          maxLength={MESSAGE_MAX_LENGTH}
          placeholder={t('create.bodyPlaceholder')}
          error={fieldMessage('content')}
        />
        {canAttach && (
          <div className="flex flex-col gap-2">
            {files.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {files.map((item) => (
                  <li
                    key={item.id}
                    className={`relative flex items-center gap-2 overflow-hidden rounded-md border bg-canvas text-xs ${
                      item.error ? 'border-danger' : 'border-border'
                    } ${item.preview ? 'size-24' : 'h-12 max-w-56 px-2 pr-9'}`}
                  >
                    {item.preview ? (
                      <img src={item.preview} alt={item.file.name} className={`size-full object-cover ${item.attachment ? '' : 'opacity-50'}`} />
                    ) : (
                      <span className="min-w-0">
                        <span className="block truncate text-text">{item.file.name}</span>
                        <span className={`block ${item.error ? 'text-danger' : 'text-faint'}`}>{item.error ?? formatBytes(item.file.size)}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={t('create.removeFile', { name: item.file.name })}
                      onClick={() => removeFile(item.id)}
                      className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-sunken/80 text-text hover:bg-sunken"
                    >
                      <CloseIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {media && <p className="text-xs text-faint">{t('create.mediaHint')}</p>}
            <input ref={fileInput} type="file" multiple hidden accept={media ? 'image/*,video/*' : undefined} onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = '';
            }} />
            <button type="button" className={`${secondaryButton} w-fit gap-2 px-3`} onClick={() => fileInput.current?.click()}>
              <UploadIcon />
              {t('create.addFiles')}
            </button>
            {(errors.files ?? fieldErrorOf(create.error, 'attachmentIds')) && (
              <p className="text-sm text-danger">{errors.files ?? fieldErrorOf(create.error, 'attachmentIds')}</p>
            )}
          </div>
        )}
        <FormError message={generalError} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={create.isPending || uploading || failed}>
            {t('create.submit')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function EditPostDialog({
  post,
  forum,
  canModerate,
  onClose,
}: {
  post: ForumPost;
  forum: ForumSettings;
  canModerate: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(['forums', 'common']);
  const [tagIds, setTagIds] = useState(post.tagIds);
  const [titleError, setTitleError] = useState<string | undefined>();
  const save = useMutation({
    mutationFn: (body: { name: string; tagIds: string[] }) => api<unknown>(`/api/threads/${post.id}`, { method: 'PATCH', body }),
    onSuccess: onClose,
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = forumPostTitleSchema.safeParse(new FormData(e.currentTarget).get('name'));
    setTitleError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) save.mutate({ name: parsed.data, tagIds });
  }
  const tagError = fieldErrorOf(save.error, 'tagIds');
  return (
    <Dialog onClose={onClose} title={t('post.editTitle')}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t('create.postTitle')}
          name="name"
          autoComplete="off"
          autoFocus
          maxLength={100}
          defaultValue={post.name}
          error={titleError ?? fieldErrorOf(save.error, 'name')}
        />
        <TagPicker
          tags={forum.tags}
          selected={tagIds}
          onChange={setTagIds}
          canModerate={canModerate}
          required={forum.requireTag && forum.tags.length > 0}
          error={tagError}
        />
        <FormError message={tagError || fieldErrorOf(save.error, 'name') ? null : save.error?.message} />
        <DialogActions>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('common:actions.save')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function PostHeader({ serverId, post, tags }: { serverId: string; post: ForumPost; tags: Map<string, ForumTag> }) {
  const { t } = useTranslation('common');
  return (
    <header className="mb-2 flex flex-col gap-2 border-b border-border px-4 pt-5 pb-4">
      <PostTags post={post} tags={tags} />
      <h2 className="text-2xl leading-tight font-semibold break-words">{post.name}</h2>
      <p className="flex min-w-0 items-center gap-2 text-sm text-muted">
        {post.author && <Avatar user={post.author} size="sm" />}
        <span className="truncate font-medium text-text">
          {post.author ? <DisplayName serverId={serverId} user={post.author} /> : t('chat.deletedUser')}
        </span>
        <span aria-hidden className="text-faint">
          ·
        </span>
        <time dateTime={post.createdAt} className="shrink-0">
          {formatDateTime(post.createdAt)}
        </time>
      </p>
    </header>
  );
}

type PostDialog = 'edit' | 'delete' | null;

export function ForumPostPanel({ serverId, forum: channel, postId }: { serverId: string; forum: Channel; postId: string }) {
  const { t } = useTranslation(['forums', 'common']);
  const me = useCurrentUser();
  const navigate = useNavigate();
  const forum = useForum(channel.id);
  const post = useQuery({
    queryKey: postKey(postId),
    queryFn: async () => (await api<ForumPostResponse>(`/api/channels/${channel.id}/posts/${postId}`)).post,
  });
  const [dialog, setDialog] = useState<PostDialog>(null);
  const update = useMutation({
    mutationFn: (body: { locked?: boolean; pinned?: boolean; archived?: boolean }) =>
      api<unknown>(`/api/threads/${postId}`, { method: 'PATCH', body }),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/threads/${postId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDialog(null);
      navigate(`/app/servers/${serverId}/${channel.id}`, { replace: true });
      patchPosts(channel.id, (p) => (p.id === postId ? null : p));
    },
  });
  const tags = useMemo(() => new Map((forum.data?.tags ?? []).map((tag) => [tag.id, tag])), [forum.data]);
  const forumPath = `/app/servers/${serverId}/${channel.id}`;
  const { t: tWiki } = useTranslation('wiki');
  const canAddToWiki = useCanAddToWiki(serverId);
  const [addingToWiki, setAddingToWiki] = useState(false);

  if (post.isError && post.error instanceof ApiError && post.error.status === 404) {
    return <Navigate to={forumPath} replace state={{ notice: t('post.gone') }} />;
  }
  if (!post.data) {
    return (
      <RightPanel id="thread" label={channel.name} title={<span className="truncate">{channel.name}</span>}>
        {post.isError ? (
          <div className="flex flex-col items-start gap-3 px-4 py-4">
            <FormError message={post.error.message} />
            <button type="button" className={secondaryButton} onClick={() => post.refetch()}>
              {t('common:actions.retry')}
            </button>
          </div>
        ) : (
          <p className="px-4 py-3 text-sm text-muted">{t('common:common.loading')}</p>
        )}
      </RightPanel>
    );
  }
  const data = post.data;
  const moderator = managesThreads(channel.permissions);
  const owner = data.ownerId === me.id;
  const menuItems: MenuItem[] = [
    ...(moderator || owner
      ? [
          {
            label: t('post.edit'),
            icon: <PencilIcon />,
            onSelect: () => {
              update.reset();
              setDialog('edit');
            },
          },
        ]
      : []),
    ...(moderator || (owner && !data.locked)
      ? [{ label: data.locked ? t('post.unlock') : t('post.lock'), icon: <LockIcon />, onSelect: () => update.mutate({ locked: !data.locked }) }]
      : []),
    ...(moderator ? [{ label: data.pinned ? t('post.unpin') : t('post.pin'), icon: <PinIcon />, onSelect: () => update.mutate({ pinned: !data.pinned }) }] : []),
    ...(canAddToWiki && data.starterMessageId ? [{ label: tWiki('addTo.action'), icon: <BookIcon />, onSelect: () => setAddingToWiki(true) }] : []),
    ...(moderator
      ? [
          {
            label: t('post.delete'),
            icon: <TrashIcon />,
            danger: true,
            separatorBefore: true,
            onSelect: () => {
              remove.reset();
              setDialog('delete');
            },
          },
        ]
      : []),
  ];
  const thread: Channel = { ...channel, id: data.id, name: data.name, topic: null, slowModeSeconds: channel.slowModeSeconds };

  return (
    <RightPanel
      id="thread"
      label={data.name}
      expandable
      title={
        <>
          <span className="shrink-0 text-faint">
            <ChannelTypeIcon type={channel.type} />
          </span>
          <span className="min-w-0 truncate">{data.name}</span>
        </>
      }
      actions={
        menuItems.length > 0 && (
          <Menu
            label={t('post.options')}
            items={menuItems}
            buttonClassName="flex size-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text"
          >
            <MoreIcon />
          </Menu>
        )
      }
    >
      {data.locked && (
        <Notice icon={<LockIcon />}>{t('post.lockedNotice')}</Notice>
      )}
      {data.archived && !data.locked && <Notice>{t('post.archivedNotice')}</Notice>}
      {!dialog && <FormError message={update.error?.message} />}
      {/* The post reads top-down like Discord's, not pinned to the bottom like a chat. */}
      <div className="flex min-h-0 flex-1 flex-col [&_[role=log]>div]:justify-start">
        <MessagePane
          key={data.id}
          serverId={serverId}
          channel={thread}
          closed={data.locked && !moderator ? <p className="text-muted">{t('post.lockedComposer')}</p> : undefined}
          start={<PostHeader serverId={serverId} post={data} tags={tags} />}
        />
      </div>
      {dialog === 'edit' && forum.data && (
        <EditPostDialog post={data} forum={forum.data} canModerate={moderator} onClose={() => setDialog(null)} />
      )}
      {addingToWiki && data.starterMessageId && (
        <AddToWikiDialog
          serverId={serverId}
          channelId={data.id}
          messageId={data.starterMessageId}
          link={`${location.origin}${forumPath}/threads/${data.id}?message=${data.starterMessageId}`}
          onClose={() => setAddingToWiki(false)}
        />
      )}
      {dialog === 'delete' && (
        <ConfirmDialog
          title={t('post.delete')}
          message={t('post.deleteMessage', { name: data.name })}
          confirmLabel={t('common:actions.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDialog(null)}
        />
      )}
    </RightPanel>
  );
}

function Notice({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <p role="status" className="mx-4 mt-2 flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted [&_svg]:size-4">
      {icon && <span className="shrink-0 text-faint">{icon}</span>}
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}

interface DraftTag {
  key: string;
  id?: string;
  name: string;
  emoji: string | null;
  moderated: boolean;
}

const toDraft = (tag: ForumTag): DraftTag => ({ key: tag.id, ...tag });

function TagRow({
  tag,
  error,
  onChange,
  onRemove,
}: {
  tag: DraftTag;
  error: string | undefined;
  onChange: (patch: Partial<DraftTag>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('forums');
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-center gap-2 rounded-md border border-border bg-surface p-1.5 pl-2">
        <button
          type="button"
          aria-label={tag.emoji ? t('settings.tagEmojiClear') : t('settings.tagEmoji')}
          title={tag.emoji ? t('settings.tagEmojiClear') : t('settings.tagEmoji')}
          onClick={(e) => (tag.emoji ? onChange({ emoji: null }) : setPicker(e.currentTarget))}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-base text-muted hover:bg-hover hover:text-text"
        >
          {tag.emoji ?? <SmileIcon />}
        </button>
        <input
          aria-label={t('settings.tagName')}
          aria-invalid={error ? true : undefined}
          value={tag.name}
          maxLength={FORUM_TAG_NAME_MAX}
          placeholder={t('settings.tagName')}
          onChange={(e) => onChange({ name: e.target.value })}
          className="h-8 min-w-0 flex-1 rounded-md border border-field-border bg-field px-2 text-sm text-text placeholder:text-faint aria-invalid:border-danger"
        />
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted" title={t('settings.moderated')}>
          <input type="checkbox" checked={tag.moderated} onChange={(e) => onChange({ moderated: e.target.checked })} className="size-4 accent-accent" />
          <span className="[&_svg]:size-3.5 max-sm:sr-only">{t('settings.moderated')}</span>
          <span className="text-faint sm:hidden [&_svg]:size-3.5" aria-hidden>
            <ShieldIcon />
          </span>
        </label>
        <button
          type="button"
          aria-label={t('settings.removeTag', { name: tag.name || '…' })}
          onClick={onRemove}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-faint hover:bg-hover hover:text-danger"
        >
          <CloseIcon />
        </button>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {picker && (
        <EmojiPopover
          anchor={picker}
          onSelect={(emoji) => {
            onChange({ emoji });
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </li>
  );
}

export function ForumSettingsSection({ channel }: { channel: Channel }) {
  const { t } = useTranslation(['forums', 'common']);
  const forum = useForum(channel.id);
  if (!forum.data) return forum.isError ? <FormError message={forum.error.message} /> : null;
  return <ForumSettingsForm key={channel.id} channelId={channel.id} forum={forum.data} title={t('settings.title')} media={channel.type === 'MEDIA'} />;
}

// Media channels are always a gallery, so they have no layout choice.
function ForumSettingsForm({ channelId, forum, title, media }: { channelId: string; forum: ForumSettings; title: string; media: boolean }) {
  const { t } = useTranslation(['forums', 'common']);
  const [tags, setTags] = useState<DraftTag[]>(() => forum.tags.map(toDraft));
  const [requireTag, setRequireTag] = useState(forum.requireTag);
  const [tagErrors, setTagErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const form = useFormDirty({ tags: tags.map(({ key: _key, ...tag }) => tag), requireTag });
  const save = useMutation({
    mutationFn: (body: UpdateForumInput) => api<ForumSettingsResponse>(`/api/channels/${channelId}/forum`, { method: 'PATCH', body }),
    onSuccess: ({ forum: next }) => {
      queryClient.setQueryData(forumKey(channelId), next);
      const drafts = next.tags.map(toDraft);
      setTags(drafts);
      form.commit({ tags: drafts.map(({ key: _key, ...tag }) => tag), requireTag: next.requireTag });
      setSaved(true);
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setSaved(false);
    const errors: Record<string, string> = {};
    const seen = new Set<string>();
    for (const tag of tags) {
      const name = tag.name.trim().toLocaleLowerCase('tr-TR');
      if (!name) errors[tag.key] = t('settings.tagNameEmpty');
      else if (seen.has(name)) errors[tag.key] = t('settings.tagNameDuplicate');
      seen.add(name);
    }
    setTagErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const values = new FormData(e.currentTarget);
    save.mutate({
      guidelines: String(values.get('guidelines') ?? ''),
      defaultSort: values.get('defaultSort') as ForumSortOrder,
      defaultLayout: values.get('defaultLayout') as ForumLayout,
      requireTag,
      tags: tags.map(({ id, name, emoji, moderated }) => ({ ...(id && { id }), name: name.trim(), emoji, moderated })),
    });
  }

  const fieldError = (field: string) => fieldErrorOf(save.error, field);
  const general = ['guidelines', 'tags', 'requireTag'].some((f) => fieldError(f)) ? null : save.error?.message;

  return (
    <Section title={title}>
      <form noValidate onSubmit={submit} {...form.bind} className="flex max-w-xl flex-col gap-5">
        <TextareaField
          label={t('settings.guidelines')}
          name="guidelines"
          rows={5}
          maxLength={FORUM_GUIDELINES_MAX}
          defaultValue={forum.guidelines ?? ''}
          hint={t('settings.guidelinesHint')}
          error={fieldError('guidelines')}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t('settings.defaultSort')} name="defaultSort" defaultValue={forum.defaultSort}>
            {forumSortOrders.map((option) => (
              <option key={option} value={option}>
                {t(`list.sorts.${option}`)}
              </option>
            ))}
          </SelectField>
          {media ? (
            <input type="hidden" name="defaultLayout" value="GALLERY" />
          ) : (
            <SelectField label={t('settings.defaultLayout')} name="defaultLayout" defaultValue={forum.defaultLayout}>
              {forumLayouts.map((option) => (
                <option key={option} value={option}>
                  {t(`list.layouts.${option}`)}
                </option>
              ))}
            </SelectField>
          )}
        </div>
        <section className="flex flex-col gap-2">
          <div>
            <h3 className="text-sm font-medium text-text">{t('settings.tags')}</h3>
            <p className="text-xs text-faint">{t('settings.tagsHint', { count: FORUM_TAGS_MAX })}</p>
          </div>
          {tags.length === 0 && <p className="text-sm text-muted">{t('settings.noTags')}</p>}
          <ul className="flex flex-col gap-1.5">
            {tags.map((tag) => (
              <TagRow
                key={tag.key}
                tag={tag}
                error={tagErrors[tag.key]}
                onChange={(patch) => setTags((current) => current.map((d) => (d.key === tag.key ? { ...d, ...patch } : d)))}
                onRemove={() => setTags((current) => current.filter((d) => d.key !== tag.key))}
              />
            ))}
          </ul>
          {tags.length < FORUM_TAGS_MAX && (
            <button
              type="button"
              className={`${secondaryButton} w-fit gap-2 px-3`}
              onClick={() => setTags((current) => [...current, { key: crypto.randomUUID(), name: '', emoji: null, moderated: false }])}
            >
              <PlusIcon />
              {t('settings.addTag')}
            </button>
          )}
          {fieldError('tags') && <p className="text-sm text-danger">{fieldError('tags')}</p>}
        </section>
        <div className="flex flex-col gap-1">
          <Switch
            label={t('settings.requireTag')}
            description={t('settings.requireTagHint')}
            checked={requireTag}
            onChange={(e) => setRequireTag(e.target.checked)}
          />
          {fieldError('requireTag') && <p className="text-sm text-danger">{fieldError('requireTag')}</p>}
        </div>
        <SaveBar
          dirty={form.dirty}
          saved={saved}
          pending={save.isPending}
          error={general}
          onReset={() => {
            save.reset();
            setTagErrors({});
            setTags(forum.tags.map(toDraft));
            setRequireTag(forum.requireTag);
            form.reset();
          }}
        />
      </form>
    </Section>
  );
}

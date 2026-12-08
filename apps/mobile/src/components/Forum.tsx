import {
  displayNameOf,
  forumLayouts,
  forumSortOrders,
  hasPermission,
  Permission,
  type Channel,
  type ForumLayout,
  type ForumPost,
  type ForumSortOrder,
  type ForumTag,
  type PublicUser,
} from '@sisoda/shared';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { Alert } from '../dialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText, useCurrentUser } from '../api';
import { plainSnippet } from '../chat';
import { absoluteUrl } from '../config';
import { formatDay, formatTime } from '../format';
import { deletePost, managesThreads, replyCount, updatePost, useForum, useForumPosts, usePost } from '../forums';
import { upper } from '../i18n';
import { openLocation, webLink } from '../navigation';
import { displayName, useMembers } from '../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { isUnread, markRead, useUnread } from '../unread';
import { Markdown } from './Markdown';
import {
  Avatar,
  Button,
  copyText,
  EmptyState,
  ErrorText,
  Icon,
  IconButton,
  ListSkeleton,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  withHaptics,
  type IconName,
} from './ui';

const layoutIcons: Record<ForumLayout, IconName> = { LIST: 'list', GALLERY: 'image' };

function useServerUsers(serverId: string) {
  const members = useMembers(serverId).data;
  return useMemo(() => {
    const users = new Map<string, PublicUser>();
    const names = new Map<string, string>();
    for (const m of members ?? []) {
      users.set(m.user.id, m.user);
      names.set(m.user.id, displayName(m));
    }
    return { users, nameOf: (user: PublicUser) => names.get(user.id) ?? displayNameOf(user) };
  }, [members]);
}

export function TagChip({ tag, selected, disabled, onPress }: { tag: ForumTag; selected?: boolean; disabled?: boolean; onPress?: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const body = (
    <>
      {tag.emoji && <Text style={styles.chipEmoji}>{tag.emoji}</Text>}
      <Text numberOfLines={1} style={[styles.chipText, selected && { color: colors.text }]}>
        {tag.name}
      </Text>
      {tag.moderated && onPress && <Icon name="shield" size={12} color={colors.faint} />}
    </>
  );
  if (!onPress) return <View style={styles.tag}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      accessibilityHint={tag.moderated ? t('channelKinds.forum.create.moderatedTag') : undefined}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.45 }]}
    >
      {body}
    </Pressable>
  );
}

function PostTags({ post, tags }: { post: ForumPost; tags: Map<string, ForumTag> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const shown = post.tagIds.flatMap((id) => tags.get(id) ?? []);
  if (!post.pinned && !post.locked && shown.length === 0) return null;
  return (
    <View style={styles.tags}>
      {post.pinned && (
        <View style={[styles.tag, styles.pinnedTag]}>
          <Icon name="pin" size={12} color={colors.accent} />
          <Text style={[styles.chipText, { color: colors.accent }]}>{t('channelKinds.forum.list.pinned')}</Text>
        </View>
      )}
      {post.locked && (
        <View style={styles.tag}>
          <Icon name="lock" size={12} color={colors.muted} />
          <Text style={styles.chipText}>{t('channelKinds.forum.list.locked')}</Text>
        </View>
      )}
      {shown.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
    </View>
  );
}

function PostMeta({ post, author }: { post: ForumPost; author: string | null }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const replies = replyCount(post);
  const last = post.lastMessageAt ?? post.createdAt;
  return (
    <View style={styles.meta}>
      <Icon name="chat" size={14} color={colors.faint} />
      <Text numberOfLines={1} style={styles.metaText}>
        {replies === 0 ? t('channelKinds.forum.list.noReplies') : t('channelKinds.forum.list.replies', { count: replies })}
        {` · ${formatDay(last)} ${formatTime(last)}`}
      </Text>
      {author && post.author && (
        <View style={styles.metaAuthor}>
          <Avatar user={post.author} size={16} />
          <Text numberOfLines={1} style={styles.metaName}>
            {author}
          </Text>
        </View>
      )}
    </View>
  );
}

interface PostItemProps {
  post: ForumPost;
  tags: Map<string, ForumTag>;
  unread: boolean;
  snippet: string;
  author: string | null;
  onPress: () => void;
  onLongPress: () => void;
}

function PostRow({ post, tags, unread, snippet, author, onPress, onLongPress }: PostItemProps) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={withHaptics(onLongPress)}
      style={({ pressed }) => [styles.card, styles.row, post.pinned && styles.cardPinned, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        <PostTags post={post} tags={tags} />
        <PostTitle post={post} unread={unread} />
        <Text numberOfLines={2} style={styles.snippet}>
          {author && <Text style={styles.snippetAuthor}>{author}: </Text>}
          {snippet}
        </Text>
        <PostMeta post={post} author={author} />
      </View>
      {post.thumbnail && <PostThumbnail thumbnail={post.thumbnail} style={styles.thumb} />}
    </Pressable>
  );
}

// A video has no picture to show here, so it gets a play mark instead.
function PostThumbnail({ thumbnail, style }: { thumbnail: NonNullable<ForumPost['thumbnail']>; style: StyleProp<ViewStyle & ImageStyle> }) {
  const colors = useColors();
  const styles = useStyles();
  if (thumbnail.video) {
    return (
      <View style={[style, styles.videoThumb]}>
        <Icon name="play" size={22} color={colors.muted} />
      </View>
    );
  }
  return <Image source={{ uri: absoluteUrl(thumbnail.url) }} accessibilityLabel={thumbnail.description ?? undefined} style={style} resizeMode="cover" />;
}

function PostTile({ post, tags, unread, snippet, onPress, onLongPress, width }: PostItemProps & { width: number }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={withHaptics(onLongPress)}
      style={({ pressed }) => [styles.card, { width }, post.pinned && styles.cardPinned, pressed && { backgroundColor: colors.hover }]}
    >
      <View style={[styles.tileMedia, { height: Math.round((width * 9) / 16) }]}>
        {post.thumbnail ? (
          <PostThumbnail thumbnail={post.thumbnail} style={StyleSheet.absoluteFill} />
        ) : (
          <Text numberOfLines={4} style={[styles.snippet, { padding: space.sm }]}>
            {snippet}
          </Text>
        )}
      </View>
      <View style={styles.tileBody}>
        <PostTags post={post} tags={tags} />
        <PostTitle post={post} unread={unread} />
        <PostMeta post={post} author={null} />
      </View>
    </Pressable>
  );
}

function PostTitle({ post, unread }: { post: ForumPost; unread: boolean }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Text
      numberOfLines={2}
      accessibilityLabel={unread ? `${post.name}, ${t('channelKinds.forum.list.unread')}` : post.name}
      style={[styles.title, unread && styles.titleUnread]}
    >
      {unread && <Text style={styles.unreadDot}>{'●  '}</Text>}
      {post.name}
    </Text>
  );
}

function Guidelines({ text, users }: { text: string; users: Map<string, PublicUser> }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 160 || text.split('\n').length > 2;
  return (
    <View style={styles.guidelines}>
      <Text style={styles.sectionLabel}>{upper(t('channelKinds.forum.list.guidelines'))}</Text>
      <View style={long && !expanded ? styles.guidelinesClamp : undefined}>
        <Markdown content={text} users={users} />
      </View>
      {long && (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setExpanded((e) => !e)} style={styles.more}>
          <Text style={styles.moreText}>{expanded ? t('channelKinds.forum.list.showLess') : t('channelKinds.forum.list.showMore')}</Text>
          <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

// The post's long-press menu in the list, and the "more" menu of an open post.
function PostMenu({
  serverId,
  forum,
  post,
  visible,
  onClose,
  onOpen,
}: {
  serverId: string;
  forum: Channel;
  post: ForumPost | null;
  visible: boolean;
  onClose: () => void;
  onOpen?: (post: ForumPost) => void;
}) {
  const colors = useColors();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const unreadState = useUnread().data?.find((s) => s.channelId === post?.id);
  if (!post) return null;
  const moderator = managesThreads(forum.permissions);
  const owner = post.ownerId === me.id;
  const run = (action: () => Promise<unknown>, what: string) => {
    onClose();
    action().catch((err: unknown) => {
      console.error(`${what} failed`, err);
      Alert.alert(t('channelKinds.forum.post.options'), errorText(err));
    });
  };
  const confirmDelete = () => {
    onClose();
    Alert.alert(t('channelKinds.forum.post.delete'), t('channelKinds.forum.post.deleteMessage', { name: post.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () => {
          deletePost(post).then(
            () => {
              if (!onOpen) openLocation({ serverId, channelId: forum.id });
            },
            (err: unknown) => {
              console.error('Deleting the post failed', err);
              Alert.alert(t('channelKinds.forum.post.delete'), errorText(err));
            },
          );
        },
      },
    ]);
  };
  return (
    <Sheet visible={visible} onClose={onClose}>
      <SheetHeader
        leading={<Icon name="forum" size={22} color={colors.muted} />}
        title={post.name}
        subtitle={replyCount(post) === 0 ? t('channelKinds.forum.list.noReplies') : t('channelKinds.forum.list.replies', { count: replyCount(post) })}
      />
      <SheetGroup>
        {onOpen && (
          <SheetItem
            icon="chat"
            label={t('channelKinds.forum.list.open')}
            onPress={() => {
              onClose();
              onOpen(post);
            }}
          />
        )}
        {isUnread(unreadState) && unreadState?.lastMessageId && (
          <SheetItem icon="check" label={t('serverMenu.markRead')} onPress={() => run(() => markRead(post.id, unreadState.lastMessageId!), 'Marking read')} />
        )}
        <SheetItem
          icon="link"
          label={t('serverMenu.copyLink')}
          onPress={() => {
            onClose();
            void copyText(webLink({ serverId, channelId: post.id, parentId: forum.id }));
          }}
        />
      </SheetGroup>
      {(moderator || owner) && (
        <SheetGroup>
          <SheetItem
            icon="pencil"
            label={t('channelKinds.forum.post.edit')}
            onPress={() => {
              onClose();
              router.push({ pathname: '/forum-post', params: { serverId, channelId: forum.id, postId: post.id } });
            }}
          />
          {(moderator || !post.locked) && (
            <SheetItem
              icon="lock"
              label={post.locked ? t('channelKinds.forum.post.unlock') : t('channelKinds.forum.post.lock')}
              onPress={() => run(() => updatePost(post, { locked: !post.locked }), 'Locking the post')}
            />
          )}
          {moderator && (
            <SheetItem
              icon="pin"
              label={post.pinned ? t('channelKinds.forum.post.unpin') : t('channelKinds.forum.post.pin')}
              onPress={() => run(() => updatePost(post, { pinned: !post.pinned }), 'Pinning the post')}
            />
          )}
          {moderator && <SheetItem icon="trash" danger label={t('channelKinds.forum.post.delete')} onPress={confirmDelete} />}
        </SheetGroup>
      )}
    </Sheet>
  );
}

// For the conversation header while a forum post is open.
export function ForumPostActions({ serverId, forum, postId }: { serverId: string; forum: Channel; postId: string }) {
  const { t } = useTranslation();
  const post = usePost(forum.id, postId).data ?? null;
  const [open, setOpen] = useState(false);
  if (!post) return null;
  return (
    <>
      <IconButton icon="more" label={t('channelKinds.forum.post.options')} onPress={() => setOpen(true)} />
      <PostMenu serverId={serverId} forum={forum} post={post} visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function ForumView({ serverId, channel }: { serverId: string; channel: Channel }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const forum = useForum(channel.id);
  const { users, nameOf } = useServerUsers(serverId);
  const unread = useUnread().data;
  const [sortChoice, setSortChoice] = useState<ForumSortOrder | null>(null);
  const [layoutChoice, setLayoutChoice] = useState<ForumLayout | null>(null);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [sortOpen, setSortOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<ForumPost | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const sort = sortChoice ?? forum.data?.defaultSort ?? 'LATEST_ACTIVITY';
  const media = channel.type === 'MEDIA';
  const layout = media ? 'GALLERY' : (layoutChoice ?? forum.data?.defaultLayout ?? 'LIST');
  const tags = useMemo(() => forum.data?.tags ?? [], [forum.data]);
  const tagsById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);
  const activeTags = tagFilter.filter((id) => tagsById.has(id));
  const posts = useForumPosts(channel.id, sort, activeTags, query, forum.isSuccess);
  const list = posts.data?.pages.flatMap((page) => page.posts) ?? [];
  const canPost =
    !channel.archived && hasPermission(channel.permissions, Permission.SEND_MESSAGES) && hasPermission(channel.permissions, Permission.CREATE_THREADS);
  const filtered = activeTags.length > 0 || query !== '';
  const gallery = layout === 'GALLERY';
  const tileWidth = (window.width - space.md * 2 - space.sm) / 2;

  const open = (post: ForumPost) => openLocation({ serverId, channelId: post.id, parentId: channel.id });
  const itemProps = (post: ForumPost): PostItemProps => {
    const text = plainSnippet(post.preview, users, t('chat.unknownUser'))
      .replace(/[*_~`|>#]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      post,
      tags: tagsById,
      unread: isUnread(unread?.find((s) => s.channelId === post.id)),
      snippet: text || t('channelKinds.forum.list.noPreview'),
      author: post.author ? nameOf(post.author) : null,
      onPress: () => open(post),
      onLongPress: () => setMenuFor(post),
    };
  };

  const header = (
    <View style={styles.header}>
      {forum.data?.guidelines && <Guidelines text={forum.data.guidelines} users={users} />}
      <View style={styles.toolbar}>
        <View style={styles.search}>
          <Icon name="search" size={16} color={colors.faint} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder={t('channelKinds.forum.list.search')}
            placeholderTextColor={colors.faint}
            selectionColor={colors.accent}
            cursorColor={colors.accent}
            maxLength={100}
            returnKeyType="search"
            accessibilityLabel={t('channelKinds.forum.list.search')}
            style={styles.searchInput}
          />
          {search.length > 0 && <IconButton icon="close" size={16} label={t('actions.close')} onPress={() => setSearch('')} />}
        </View>
        <IconButton icon="sort" label={`${t('channelKinds.forum.list.sort')}: ${t(`channelKinds.forum.list.sorts.${sort}`)}`} onPress={() => setSortOpen(true)} />
        {!media && (
        <View accessibilityRole="radiogroup" style={styles.segment}>
          {forumLayouts.map((option) => (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ checked: layout === option }}
              accessibilityLabel={t(`channelKinds.forum.list.layouts.${option}`)}
              onPress={() => setLayoutChoice(option)}
              style={[styles.segmentItem, layout === option && styles.segmentOn]}
            >
              <Icon name={layoutIcons[option]} size={18} color={layout === option ? colors.text : colors.faint} />
            </Pressable>
          ))}
        </View>
        )}
      </View>
      {tags.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityLabel={t('channelKinds.forum.list.tags')}
          contentContainerStyle={styles.tagBar}
        >
          <TagChip
            tag={{ id: '', name: t('channelKinds.forum.list.allTags'), emoji: null, moderated: false }}
            selected={activeTags.length === 0}
            onPress={() => setTagFilter([])}
          />
          {tags.map((tag) => (
            <TagChip
              key={tag.id}
              tag={{ ...tag, moderated: false }}
              selected={activeTags.includes(tag.id)}
              onPress={() => setTagFilter((current) => (current.includes(tag.id) ? current.filter((id) => id !== tag.id) : [...current, tag.id]))}
            />
          ))}
        </ScrollView>
      )}
      {posts.isError && <ErrorText>{errorText(posts.error)}</ErrorText>}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      {forum.isPending ? (
        <ListSkeleton rows={6} />
      ) : forum.isError ? (
        <EmptyState
          title={errorText(forum.error)}
          action={<Button title={t('actions.retry')} variant="secondary" onPress={() => void forum.refetch()} />}
        />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          key={layout}
          data={list}
          keyExtractor={(post) => post.id}
          numColumns={gallery ? 2 : 1}
          columnWrapperStyle={gallery ? { gap: space.sm } : undefined}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={header}
          contentContainerStyle={[styles.list, { paddingBottom: space.lg + (canPost || channel.archived ? 0 : insets.bottom) }]}
          refreshControl={
            <RefreshControl
              refreshing={posts.isRefetching && !posts.isFetchingNextPage}
              onRefresh={() => {
                void forum.refetch();
                void posts.refetch();
              }}
              colors={[colors.accent]}
              tintColor={colors.accent}
              progressBackgroundColor={colors.raised}
            />
          }
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (posts.hasNextPage && !posts.isFetchingNextPage) void posts.fetchNextPage();
          }}
          ListEmptyComponent={
            posts.isPending ? (
              <ListSkeleton rows={5} />
            ) : posts.isSuccess ? (
              <EmptyState
                title={filtered ? t('channelKinds.forum.list.noMatch') : t('channelKinds.forum.list.empty')}
                text={!filtered && canPost ? t('channelKinds.forum.list.emptyHint') : undefined}
                action={
                  filtered ? (
                    <Button
                      title={t('channelKinds.forum.list.clearFilters')}
                      variant="secondary"
                      onPress={() => {
                        setTagFilter([]);
                        setSearch('');
                      }}
                    />
                  ) : undefined
                }
              />
            ) : undefined
          }
          ListFooterComponent={
            posts.isFetchingNextPage ? <Text style={styles.loadingMore}>{t('channelKinds.forum.list.loadingMore')}</Text> : undefined
          }
          renderItem={({ item }) => (gallery ? <PostTile {...itemProps(item)} width={tileWidth} /> : <PostRow {...itemProps(item)} />)}
        />
      )}
      {channel.archived && (
        <View accessibilityLiveRegion="polite" style={[styles.footer, styles.archived, { paddingBottom: insets.bottom + space.sm }]}>
          <Icon name="archive" size={16} color={colors.faint} />
          <Text style={styles.archivedText}>{t('serverAdmin.archive.bar')}</Text>
        </View>
      )}
      {canPost && forum.isSuccess && (
        <View style={[styles.footer, { paddingBottom: insets.bottom + space.sm }]}>
          <Button
            title={t('channelKinds.forum.list.newPost')}
            onPress={() => router.push({ pathname: '/forum-post', params: { serverId, channelId: channel.id } })}
          />
        </View>
      )}
      <Sheet visible={sortOpen} onClose={() => setSortOpen(false)}>
        <SheetHeader title={t('channelKinds.forum.list.sort')} />
        <SheetGroup>
          {forumSortOrders.map((option) => (
            <SheetItem
              key={option}
              icon={option === 'LATEST_ACTIVITY' ? 'clock' : 'calendar'}
              label={t(`channelKinds.forum.list.sorts.${option}`)}
              selected={option === sort}
              onPress={() => {
                setSortOpen(false);
                setSortChoice(option);
              }}
            />
          ))}
        </SheetGroup>
      </Sheet>
      <PostMenu serverId={serverId} forum={channel} post={menuFor} visible={menuFor !== null} onClose={() => setMenuFor(null)} onOpen={open} />
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  list: { paddingHorizontal: space.md, gap: space.sm, flexGrow: 1 },
  header: { gap: space.sm, paddingTop: space.md, paddingBottom: space.xs },
  guidelines: { backgroundColor: colors.raised, borderRadius: radius.card, padding: space.md, gap: space.xs, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  guidelinesClamp: { maxHeight: 44, overflow: 'hidden' },
  sectionLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  more: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 32 },
  moreText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  search: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 44,
    paddingLeft: space.md,
    borderRadius: radius.pill,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  searchInput: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.base, fontFamily: fonts.regular, paddingVertical: space.sm },
  segment: { flexDirection: 'row', borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 2 },
  segmentItem: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  segmentOn: { backgroundColor: colors.raised },
  tagBar: { gap: space.xs, paddingRight: space.md },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: space.md,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.raised,
    backgroundColor: colors.raised,
  },
  chipSelected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  chipText: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  chipEmoji: { fontSize: font.sm },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 22, maxWidth: '100%', paddingHorizontal: space.sm, borderRadius: 11, backgroundColor: colors.base },
  pinnedTag: { backgroundColor: colors.accentSoft },
  card: { backgroundColor: colors.raised, borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden' },
  cardPinned: { borderColor: colors.accent },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md },
  thumb: { width: 64, height: 64, borderRadius: radius.xl, backgroundColor: colors.base },
  videoThumb: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.base },
  tileMedia: { backgroundColor: colors.base, overflow: 'hidden' },
  tileBody: { flex: 1, padding: space.sm, gap: 6 },
  title: { color: colors.muted, fontSize: font.base, fontFamily: fonts.medium, lineHeight: 20 },
  titleUnread: { color: colors.text, fontFamily: fonts.bold },
  unreadDot: { color: colors.accent, fontSize: font.xs },
  snippet: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 18 },
  snippetAuthor: { color: colors.text, fontFamily: fonts.semibold },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4, minWidth: 0 },
  metaText: { flexShrink: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  metaAuthor: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto', paddingLeft: space.sm, flexShrink: 1, minWidth: 0 },
  metaName: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.medium },
  loadingMore: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, textAlign: 'center', paddingVertical: space.md },
  footer: {
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    backgroundColor: colors.base,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  archived: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  archivedText: { flexShrink: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
}));

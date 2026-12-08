import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PER_MESSAGE,
  createForumPostSchema,
  FORUM_POST_TAGS_MAX,
  forumPostTitleSchema,
  hasPermission,
  MESSAGE_MAX_LENGTH,
  Permission,
  type Attachment,
  type ForumPost,
  type ForumSettings,
  type ForumTag,
} from '@sisoda/shared';
import * as DocumentPicker from 'expo-document-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { errorText } from '../../api';
import { uploadImage } from '../../chat';
import { TagChip } from '../../components/Forum';
import { Markdown } from '../../components/Markdown';
import { Section, SettingsScreen } from '../../components/SettingsList';
import { Button, EmptyState, ErrorText, Field, Icon, ListSkeleton, launchImageLibrary } from '../../components/ui';
import { formatBytes } from '../../format';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { createPost, managesThreads, updatePost, useForum, usePost } from '../../forums';
import { issueMessage, upper } from '../../i18n';
import { openLocation } from '../../navigation';
import { useMembers, useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

interface PendingFile {
  key: string;
  uri: string;
  name: string;
  type: string;
  attachment?: Attachment;
  error?: string;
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
  const styles = useStyles();
  const { t } = useTranslation();
  const usable = tags.filter((tag) => canModerate || !tag.moderated || selected.includes(tag.id));
  if (usable.length === 0) return null;
  const full = selected.length >= FORUM_POST_TAGS_MAX;
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{upper(t('channelKinds.forum.create.tags'))}</Text>
        <Text style={styles.labelHint}>
          {required ? t('channelKinds.forum.create.tagsRequired') : t('channelKinds.forum.create.tagsOptional', { count: FORUM_POST_TAGS_MAX })}
        </Text>
      </View>
      <View style={styles.tagGrid}>
        {usable.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <TagChip
              key={tag.id}
              tag={tag}
              selected={on}
              disabled={(!on && full) || (tag.moderated && !canModerate)}
              onPress={() => onChange(on ? selected.filter((id) => id !== tag.id) : [...selected, tag.id])}
            />
          );
        })}
      </View>
      {error && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

export default function ForumPostScreen() {
  const { t } = useTranslation();
  const { serverId, channelId, postId } = useLocalSearchParams<{ serverId: string; channelId: string; postId?: string }>();
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const forum = useForum(channelId);
  const post = usePost(channelId, postId);
  const title = postId ? t('channelKinds.forum.post.editTitle') : t('channelKinds.forum.create.title');

  if (!channel || forum.isPending || (postId && post.isPending)) {
    return (
      <SettingsScreen title={title}>
        <ListSkeleton rows={4} />
      </SettingsScreen>
    );
  }
  const failure = forum.error ?? post.error;
  if (failure || !forum.data) {
    return (
      <SettingsScreen title={title}>
        <EmptyState title={errorText(failure)} />
      </SettingsScreen>
    );
  }
  return postId && post.data ? (
    <EditPost forum={forum.data} permissions={channel.permissions} post={post.data} />
  ) : (
    <CreatePost serverId={serverId} forum={forum.data} permissions={channel.permissions} media={channel.type === 'MEDIA'} />
  );
}

// media: a media channel, whose posts need an image or video.
function CreatePost({ serverId, forum, permissions, media }: { serverId: string; forum: ForumSettings; permissions: string; media: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canAttach = hasPermission(permissions, Permission.ATTACH_FILES);
  const canModerate = managesThreads(permissions);
  const required = forum.requireTag && forum.tags.length > 0;
  const uploading = files.some((f) => !f.attachment && !f.error);
  const failed = files.some((f) => f.error);
  const members = useMembers(serverId).data;
  const users = useMemo(() => new Map(members?.map((m) => [m.user.id, m.user])), [members]);

  const addFiles = async (picked: { uri: string; name: string; type: string; size?: number | null }[]) => {
    if (files.length + picked.length > ATTACHMENTS_PER_MESSAGE) {
      setFileError(t('channelKinds.forum.create.tooManyFiles', { count: ATTACHMENTS_PER_MESSAGE }));
      return;
    }
    const tooBig = picked.find((file) => (file.size ?? 0) > ATTACHMENT_MAX_BYTES);
    if (tooBig) {
      setFileError(t('channelKinds.forum.create.fileTooLarge', { name: tooBig.name, size: formatBytes(ATTACHMENT_MAX_BYTES) }));
      return;
    }
    setFileError(null);
    const items = picked.map((file, i) => ({ key: `${Date.now()}-${i}`, uri: file.uri, name: file.name, type: file.type }));
    setFiles((current) => [...current, ...items]);
    await Promise.all(
      items.map(async (item) => {
        try {
          const attachment = await uploadImage(forum.channelId, item);
          setFiles((current) => current.map((f) => (f.key === item.key ? { ...f, attachment } : f)));
        } catch (err) {
          setFiles((current) => current.map((f) => (f.key === item.key ? { ...f, error: errorText(err) } : f)));
        }
      }),
    );
  };

  const pickImages = async () => {
    try {
      const result = await launchImageLibrary({
        mediaTypes: media ? ['images', 'videos'] : ['images'],
        allowsMultipleSelection: true,
        selectionLimit: Math.max(1, ATTACHMENTS_PER_MESSAGE - files.length),
        quality: 0.9,
      });
      if (result.canceled) return;
      await addFiles(
        result.assets.map((asset, i) => ({
          uri: asset.uri,
          name: asset.fileName ?? (asset.type === 'video' ? `video-${i + 1}.mp4` : `image-${i + 1}.jpg`),
          type: asset.mimeType ?? (asset.type === 'video' ? 'video/mp4' : 'image/jpeg'),
          size: asset.fileSize,
        })),
      );
    } catch (err) {
      console.error('Image picker failed', err);
      Alert.alert(t('errors.imagePicker'), errorText(err));
    }
  };

  const pickFiles = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (result.canceled) return;
      await addFiles(result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? 'application/octet-stream', size: asset.size })));
    } catch (err) {
      console.error('Document picker failed', err);
      Alert.alert(t('errors.filePicker'), errorText(err));
    }
  };

  const submit = async () => {
    const attachmentIds = files.flatMap((f) => (f.attachment ? [f.attachment.id] : []));
    const parsed = createForumPostSchema.safeParse({ title: name, content, tagIds, attachmentIds });
    const next: FieldErrors = parsed.success ? {} : issuesByField(parsed.error);
    if (parsed.success && !parsed.data.content && attachmentIds.length === 0 && !media) next.content = t('channelKinds.forum.create.bodyEmpty');
    if (media && !files.some((f) => f.attachment && /^(image|video)\//.test(f.attachment.contentType))) {
      next.attachmentIds = t('channelKinds.forum.create.mediaRequired');
    }
    if (required && tagIds.length === 0) next.tagIds = t('channelKinds.forum.create.tagRequired');
    setErrors(next);
    if (!parsed.success || Object.keys(next).length > 0) return;
    setBusy(true);
    try {
      const post = await createPost(forum.channelId, { title: parsed.data.title, content: parsed.data.content, tagIds: parsed.data.tagIds, attachmentIds });
      openLocation({ serverId, channelId: post.id, parentId: forum.channelId });
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('channelKinds.forum.create.title')}>
      {forum.guidelines && (
        <Section title={t('channelKinds.forum.list.guidelines')}>
          <View style={{ padding: space.md }}>
            <Markdown content={forum.guidelines} users={users} />
          </View>
        </Section>
      )}
      <Field
        label={t('channelKinds.forum.create.postTitle')}
        value={name}
        onChangeText={setName}
        placeholder={t('channelKinds.forum.create.titlePlaceholder')}
        maxLength={100}
        autoFocus
        error={errors.title}
      />
      <TagPicker
        tags={forum.tags}
        selected={tagIds}
        onChange={setTagIds}
        canModerate={canModerate}
        required={required}
        error={errors.tagIds}
      />
      <View style={{ gap: 6 }}>
        <Text style={styles.label}>{upper(t('channelKinds.forum.create.body'))}</Text>
        <TextInput
          value={content}
          onChangeText={setContent}
          multiline
          textAlignVertical="top"
          maxLength={MESSAGE_MAX_LENGTH}
          placeholder={t('channelKinds.forum.create.bodyPlaceholder')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('channelKinds.forum.create.body')}
          style={[styles.body, errors.content !== undefined && { borderColor: colors.danger }]}
        />
        {errors.content && <ErrorText>{errors.content}</ErrorText>}
      </View>
      {canAttach && (
        <View style={{ gap: space.sm }}>
          {files.length > 0 && (
            <View style={styles.files}>
              {files.map((f) => (
                <View key={f.key} style={styles.file}>
                  {f.type.startsWith('image/') ? (
                    <Image source={{ uri: f.uri }} style={[styles.fileBox, f.error !== undefined && { opacity: 0.4 }]} />
                  ) : (
                    <View style={[styles.fileBox, styles.fileDoc, f.error !== undefined && { opacity: 0.4 }]}>
                      <Icon name="file" size={22} color={colors.muted} />
                      <Text numberOfLines={1} style={styles.fileName}>
                        {f.name}
                      </Text>
                    </View>
                  )}
                  {!f.attachment && !f.error && <ActivityIndicator style={styles.uploading} color={colors.white} />}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('chat.removeFile', { name: f.name })}
                    onPress={() => setFiles((current) => current.filter((x) => x.key !== f.key))}
                    hitSlop={8}
                    style={styles.fileRemove}
                  >
                    <Icon name="close" size={12} color={colors.text} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          {files.flatMap((f) => (f.error ? [f] : [])).map((f) => (
            <ErrorText key={f.key}>{t('chat.uploadFailed', { name: f.name, reason: f.error })}</ErrorText>
          ))}
          {media && <Text style={styles.mediaHint}>{t('channelKinds.forum.create.mediaHint')}</Text>}
          <View style={styles.attachRow}>
            <Pressable accessibilityRole="button" onPress={() => void pickImages()} style={({ pressed }) => [styles.attach, pressed && { backgroundColor: colors.hover }]}>
              <Icon name="image" size={18} color={colors.muted} />
              <Text style={styles.attachText}>{t('channelKinds.forum.create.addImages')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => void pickFiles()} style={({ pressed }) => [styles.attach, pressed && { backgroundColor: colors.hover }]}>
              <Icon name="file" size={18} color={colors.muted} />
              <Text style={styles.attachText}>{t('channelKinds.forum.create.addFiles')}</Text>
            </Pressable>
          </View>
          {(fileError ?? errors.attachmentIds) && <ErrorText>{fileError ?? errors.attachmentIds}</ErrorText>}
        </View>
      )}
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={t('channelKinds.forum.create.submit')} busy={busy} disabled={uploading || failed} onPress={() => void submit()} />
    </SettingsScreen>
  );
}

function EditPost({ forum, permissions, post }: { forum: ForumSettings; permissions: string; post: ForumPost }) {
  const { t } = useTranslation();
  const [name, setName] = useState(post.name);
  const [tagIds, setTagIds] = useState(post.tagIds);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = forumPostTitleSchema.safeParse(name);
    if (!parsed.success) return setErrors({ name: issueMessage(parsed.error.issues[0]?.message ?? '') });
    setErrors({});
    setBusy(true);
    try {
      await updatePost(post, { name: parsed.data, tagIds });
      router.back();
    } catch (err) {
      setErrors(requestErrors(err));
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('channelKinds.forum.post.editTitle')} subtitle={post.name}>
      <Field label={t('channelKinds.forum.create.postTitle')} value={name} onChangeText={setName} maxLength={100} error={errors.name} />
      <TagPicker
        tags={forum.tags}
        selected={tagIds}
        onChange={setTagIds}
        canModerate={managesThreads(permissions)}
        required={forum.requireTag && forum.tags.length > 0}
        error={errors.tagIds}
      />
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  labelRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.sm },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  labelHint: { flexShrink: 1, color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, textAlign: 'right' },
  tagGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  body: {
    minHeight: 160,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.xl,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
    lineHeight: 21,
  },
  files: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingTop: space.xs },
  file: { width: 72, height: 72 },
  fileBox: { width: 72, height: 72, borderRadius: radius.xl, backgroundColor: colors.sunken },
  uploading: { ...StyleSheet.absoluteFill, borderRadius: radius.xl, backgroundColor: colors.scrim },
  fileDoc: { alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4 },
  fileName: { color: colors.muted, fontSize: 10, fontFamily: fonts.regular },
  fileRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
    backgroundColor: colors.raised,
    borderRadius: 11,
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  attachRow: { flexDirection: 'row', gap: space.sm },
  attach: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.raised,
  },
  attachText: { color: colors.text, fontSize: font.sm, fontFamily: fonts.semibold },
  mediaHint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
}));

import {
  FORUM_GUIDELINES_MAX,
  FORUM_TAG_NAME_MAX,
  FORUM_TAGS_MAX,
  forumLayouts,
  forumSortOrders,
  hasPermission,
  Permission,
  type ForumLayout,
  type ForumSettings,
  type ForumSortOrder,
  type ForumTag,
} from '@sisoda/shared';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText } from '../../api';
import { EmojiPicker } from '../../components/ComposerExtras';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { Button, EmptyState, ErrorText, Icon, IconButton, ListSkeleton, ToggleRow } from '../../components/ui';
import { requestErrors, type FieldErrors } from '../../forms';
import { saveForum, useForum } from '../../forums';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

interface DraftTag {
  key: string;
  id?: string;
  name: string;
  emoji: string | null;
  moderated: boolean;
}

const toDraft = (tag: ForumTag): DraftTag => ({ key: tag.id, ...tag });

export default function ForumSettingsScreen() {
  const { t } = useTranslation();
  const { serverId, channelId } = useLocalSearchParams<{ serverId: string; channelId: string }>();
  const channel = useServer(serverId).data?.channels.find((c) => c.id === channelId);
  const forum = useForum(channelId);
  const title = t('channelKinds.forum.settings.title');

  if (!channel || forum.isPending) {
    return (
      <SettingsScreen title={title}>
        <ListSkeleton rows={6} />
      </SettingsScreen>
    );
  }
  if (forum.isError) {
    return (
      <SettingsScreen title={title} subtitle={`#${channel.name}`}>
        <EmptyState title={errorText(forum.error)} />
      </SettingsScreen>
    );
  }
  if (!hasPermission(channel.permissions, Permission.MANAGE_CHANNELS)) {
    return (
      <SettingsScreen title={title} subtitle={`#${channel.name}`}>
        <EmptyState title={t('channelKinds.forum.settings.noPermission')} />
      </SettingsScreen>
    );
  }
  return <ForumSettingsForm key={channelId} channelName={channel.name} forum={forum.data} media={channel.type === 'MEDIA'} />;
}

// Media channels are always a gallery, so they have no layout choice.
function ForumSettingsForm({ channelName, forum, media }: { channelName: string; forum: ForumSettings; media: boolean }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [guidelines, setGuidelines] = useState(forum.guidelines ?? '');
  const [defaultSort, setDefaultSort] = useState<ForumSortOrder>(forum.defaultSort);
  const [defaultLayout, setDefaultLayout] = useState<ForumLayout>(forum.defaultLayout);
  const [requireTag, setRequireTag] = useState(forum.requireTag);
  const [tags, setTags] = useState<DraftTag[]>(() => forum.tags.map(toDraft));
  const [tagErrors, setTagErrors] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [emojiFor, setEmojiFor] = useState<string | null>(null);

  const patchTag = (key: string, patch: Partial<DraftTag>) => {
    setSaved(false);
    setTags((current) => current.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };

  const save = async () => {
    setSaved(false);
    const next: Record<string, string> = {};
    const seen = new Set<string>();
    for (const tag of tags) {
      const name = tag.name.trim().toLocaleLowerCase('tr-TR');
      if (!name) next[tag.key] = t('channelKinds.forum.settings.tagNameEmpty');
      else if (seen.has(name)) next[tag.key] = t('channelKinds.forum.settings.tagNameDuplicate');
      seen.add(name);
    }
    setTagErrors(next);
    if (Object.keys(next).length > 0) return;
    setErrors({});
    setBusy(true);
    try {
      const updated = await saveForum(forum.channelId, {
        guidelines,
        defaultSort,
        defaultLayout,
        requireTag,
        tags: tags.map(({ id, name, emoji, moderated }) => ({ ...(id && { id }), name: name.trim(), emoji, moderated })),
      });
      setTags(updated.tags.map(toDraft));
      setSaved(true);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={t('channelKinds.forum.settings.title')} subtitle={`#${channelName}`}>
      <Section title={t('channelKinds.forum.settings.guidelines')} hint={t('channelKinds.forum.settings.guidelinesHint')}>
        <TextInput
          value={guidelines}
          onChangeText={(value) => {
            setSaved(false);
            setGuidelines(value);
          }}
          multiline
          textAlignVertical="top"
          maxLength={FORUM_GUIDELINES_MAX}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('channelKinds.forum.settings.guidelines')}
          style={styles.guidelines}
        />
      </Section>
      {errors.guidelines && <ErrorText>{errors.guidelines}</ErrorText>}
      <Section title={t('channelKinds.forum.settings.defaultSort')} radio>
        {forumSortOrders.map((option) => (
          <Option
            key={option}
            label={t(`channelKinds.forum.list.sorts.${option}`)}
            selected={defaultSort === option}
            onPress={() => {
              setSaved(false);
              setDefaultSort(option);
            }}
          />
        ))}
      </Section>
      {!media && (
      <Section title={t('channelKinds.forum.settings.defaultLayout')} radio>
        {forumLayouts.map((option) => (
          <Option
            key={option}
            label={t(`channelKinds.forum.list.layouts.${option}`)}
            selected={defaultLayout === option}
            onPress={() => {
              setSaved(false);
              setDefaultLayout(option);
            }}
          />
        ))}
      </Section>
      )}
      <Section title={t('channelKinds.forum.settings.tags')} hint={t('channelKinds.forum.settings.tagsHint', { count: FORUM_TAGS_MAX })}>
        {tags.length === 0 && <Text style={[settingsStyles.rowSub, styles.noTags]}>{t('channelKinds.forum.settings.noTags')}</Text>}
        {tags.map((tag) => (
          <View key={tag.key} style={styles.tagRow}>
            <View style={styles.tagLine}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tag.emoji ? t('channelKinds.forum.settings.tagEmojiClear') : t('channelKinds.forum.settings.tagEmoji')}
                onPress={() => (tag.emoji ? patchTag(tag.key, { emoji: null }) : setEmojiFor(tag.key))}
                style={({ pressed }) => [styles.emoji, pressed && { backgroundColor: colors.hover }]}
              >
                {tag.emoji ? <Text style={styles.emojiText}>{tag.emoji}</Text> : <Icon name="smilePlus" size={20} color={colors.muted} />}
              </Pressable>
              <TextInput
                value={tag.name}
                onChangeText={(name) => patchTag(tag.key, { name })}
                maxLength={FORUM_TAG_NAME_MAX}
                placeholder={t('channelKinds.forum.settings.tagName')}
                placeholderTextColor={colors.faint}
                selectionColor={colors.accent}
                cursorColor={colors.accent}
                accessibilityLabel={t('channelKinds.forum.settings.tagName')}
                style={[styles.tagInput, tagErrors[tag.key] !== undefined && { borderColor: colors.danger }]}
              />
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: tag.moderated }}
                accessibilityLabel={t('channelKinds.forum.settings.moderated')}
                onPress={() => patchTag(tag.key, { moderated: !tag.moderated })}
                style={({ pressed }) => [styles.moderated, tag.moderated && styles.moderatedOn, pressed && { opacity: 0.75 }]}
              >
                <Icon name="shield" size={18} color={tag.moderated ? colors.accent : colors.faint} />
              </Pressable>
              <IconButton
                icon="trash"
                size={18}
                color={colors.faint}
                label={t('channelKinds.forum.settings.removeTag')}
                onPress={() => {
                  setSaved(false);
                  setTags((current) => current.filter((d) => d.key !== tag.key));
                }}
              />
            </View>
            {tag.moderated && <Text style={styles.tagNote}>{t('channelKinds.forum.settings.moderated')}</Text>}
            {tagErrors[tag.key] && <ErrorText>{tagErrors[tag.key]}</ErrorText>}
          </View>
        ))}
        {tags.length < FORUM_TAGS_MAX && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setSaved(false);
              setTags((current) => [...current, { key: `new-${Date.now()}`, name: '', emoji: null, moderated: false }]);
            }}
            style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
          >
            <Icon name="plus" size={20} color={colors.accent} />
            <Text style={[settingsStyles.rowText, { color: colors.accent }]}>{t('channelKinds.forum.settings.addTag')}</Text>
          </Pressable>
        )}
      </Section>
      {errors.tags && <ErrorText>{errors.tags}</ErrorText>}
      <Section>
        <ToggleRow
          label={t('channelKinds.forum.settings.requireTag')}
          hint={t('channelKinds.forum.settings.requireTagHint')}
          value={requireTag}
          onChange={(value) => {
            setSaved(false);
            setRequireTag(value);
          }}
        />
      </Section>
      {errors.requireTag && <ErrorText>{errors.requireTag}</ErrorText>}
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      {saved && (
        <Text accessibilityLiveRegion="polite" style={styles.saved}>
          {t('channelKinds.forum.settings.saved')}
        </Text>
      )}
      <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
      <EmojiPicker
        visible={emojiFor !== null}
        onClose={() => setEmojiFor(null)}
        serverEmojis={[]}
        onPick={(emoji) => {
          if (emojiFor) patchTag(emojiFor, { emoji });
          setEmojiFor(null);
        }}
      />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  guidelines: {
    minHeight: 120,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
    lineHeight: 21,
  },
  noTags: { paddingHorizontal: space.lg, paddingVertical: space.md },
  tagRow: { paddingHorizontal: space.md, paddingVertical: space.sm, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  tagLine: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  emoji: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.raised },
  emojiText: { fontSize: 20 },
  tagInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: font.base,
    fontFamily: fonts.regular,
  },
  moderated: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  moderatedOn: { backgroundColor: colors.accentSoft },
  tagNote: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, paddingLeft: 48 },
  saved: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium },
}));

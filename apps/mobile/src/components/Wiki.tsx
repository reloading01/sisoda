import { createWikiPageSchema, displayNameOf, WIKI_BODY_MAX, WIKI_TITLE_MAX, type Message, type PublicUser, type WikiPageResponse } from '@sisoda/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api } from '../api';
import { useEmojis } from '../community';
import { requestErrors, type FieldErrors } from '../forms';
import { issueMessage, upper } from '../i18n';
import { displayName, useMembers } from '../servers';
import { openProfile, openUserMenu } from '../sheets';
import { font, fonts, makeStyles, radius, space, useColors } from '../theme';
import { openWikiPage, storeWikiPage, useWikiPages } from '../wiki';
import { Markdown } from './Markdown';
import { Option, Section } from './SettingsList';
import { Button, ErrorText, Field, Sheet, SheetHeader, sheetScroll } from './ui';

// A page body (or its preview) with the server's members and emoji behind mentions and :emoji:.
export function WikiMarkdown({ serverId, content }: { serverId: string; content: string }) {
  const members = useMembers(serverId).data;
  const emojis = useEmojis(serverId).data;
  const { users, names } = useMemo(() => {
    const users = new Map<string, PublicUser>();
    const names = new Map<string, string>();
    for (const m of members ?? []) {
      users.set(m.user.id, m.user);
      names.set(m.user.id, displayName(m));
    }
    return { users, names };
  }, [members]);
  const emojiMap = useMemo(() => new Map(emojis?.map((e) => [e.id, e.url])), [emojis]);
  return (
    <Markdown
      content={content}
      users={users}
      emojis={emojiMap}
      nameOf={(user) => names.get(user.id) ?? displayNameOf(user)}
      onMention={(user) => openProfile(user.id, serverId)}
      onMentionLongPress={(user) => openUserMenu(user, serverId)}
      serverId={serverId}
      wiki
    />
  );
}

// The plain markdown field every wiki form uses, with its "Önizleme" switch.
export function WikiBodyField({
  serverId,
  label,
  value,
  onChange,
  error,
  minHeight,
}: {
  serverId: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  minHeight: number;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [preview, setPreview] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.bodyHead}>
        <Text style={styles.label}>{upper(label)}</Text>
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: preview }}
          hitSlop={8}
          onPress={() => setPreview(!preview)}
          style={[styles.previewToggle, preview && styles.previewToggleOn]}
        >
          <Text style={[styles.previewText, preview && { color: colors.text }]}>{t('wiki.preview')}</Text>
        </Pressable>
      </View>
      {preview ? (
        <View style={[styles.box, { minHeight }]}>
          {value.trim() ? <WikiMarkdown serverId={serverId} content={value} /> : <Text style={styles.muted}>{t('wiki.emptyBody')}</Text>}
        </View>
      ) : (
        <TextInput
          accessibilityLabel={label}
          value={value}
          onChangeText={onChange}
          multiline
          maxLength={WIKI_BODY_MAX}
          autoCapitalize="sentences"
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[styles.box, styles.input, { minHeight }, focused && { borderColor: colors.accent }, error !== undefined && { borderColor: colors.danger }]}
        />
      )}
      {error !== undefined ? <ErrorText>{error}</ErrorText> : <Text style={styles.hint}>{t('wiki.bodyHint', { length: value.length, max: WIKI_BODY_MAX })}</Text>}
    </View>
  );
}

// The quote "Rehbere ekle" starts from: the message as a blockquote, then its author and a link back.
function quoteOf(message: Message, link: string) {
  const lines = message.content ? message.content.split('\n').map((line) => (line ? `> ${line}` : '>')) : [];
  const author = message.author ? `<@${message.author.id}> · ` : '';
  return [...lines, `> -# ${author}${link}`].join('\n');
}

const titleFrom = (content: string) =>
  content
    .replace(/<[@#&!:a-z0-9_-]+>/gi, '')
    .replace(/[*_~`>|#[\]]/g, '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 60) ?? '';

// "Rehbere ekle" from a message: a new page made from it, or the quote appended to a page the viewer may edit.
// `link` is the web address of the message, which the quote links back to.
export function AddToWikiSheet({
  serverId,
  message,
  link,
  onClose,
}: {
  serverId: string;
  message: Message | null;
  link: string;
  onClose: () => void;
}) {
  return (
    <Sheet visible={message !== null} onClose={onClose} full>
      {message && <AddToWikiForm key={message.id} serverId={serverId} message={message} link={link} onClose={onClose} />}
    </Sheet>
  );
}

function AddToWikiForm({ serverId, message, link, onClose }: { serverId: string; message: Message; link: string; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const wiki = useWikiPages(serverId).data;
  const editable = wiki?.pages.filter((p) => p.canEdit) ?? [];
  const [mode, setMode] = useState<'new' | 'append'>(wiki?.canManage ? 'new' : 'append');
  const [title, setTitle] = useState(() => titleFrom(message.content));
  const [body, setBody] = useState(() => quoteOf(message, link));
  const [targetId, setTargetId] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const target = targetId ?? editable[0]?.id ?? null;

  const submit = async () => {
    if (mode === 'new') {
      const parsed = createWikiPageSchema.shape.title.safeParse(title);
      if (!parsed.success) return setErrors({ title: issueMessage(parsed.error.issues[0]?.message ?? '') });
    }
    setBusy(true);
    setErrors({});
    try {
      const { page } =
        mode === 'new'
          ? await api<WikiPageResponse>(`/api/servers/${serverId}/wiki`, {
              method: 'POST',
              body: { title, body, source: { channelId: message.channelId, messageId: message.id } },
            })
          : await api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${target}/append`, { method: 'POST', body: { text: body } });
      storeWikiPage(page);
      onClose();
      openWikiPage(serverId, page.slug);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SheetHeader title={t('wiki.addTo.action')} />
      <ScrollView showsVerticalScrollIndicator={false} style={sheetScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        {wiki?.canManage && editable.length > 0 && (
          <View accessibilityRole="tablist" style={styles.modes}>
            {(['new', 'append'] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="tab"
                accessibilityState={{ selected: mode === value }}
                onPress={() => {
                  setMode(value);
                  setErrors({});
                }}
                style={[styles.mode, mode === value && styles.modeOn]}
              >
                <Text style={[styles.modeText, mode === value && { color: colors.text }]}>{t(value === 'new' ? 'wiki.addTo.new' : 'wiki.addTo.append')}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {mode === 'new' ? (
          <Field label={t('wiki.pageTitle')} value={title} onChangeText={setTitle} maxLength={WIKI_TITLE_MAX} error={errors.title} />
        ) : (
          <Section title={t('wiki.addTo.page')} radio>
            {editable.map((page) => (
              <Option key={page.id} label={page.title} selected={page.id === target} onPress={() => setTargetId(page.id)} />
            ))}
          </Section>
        )}
        <WikiBodyField
          serverId={serverId}
          label={mode === 'new' ? t('wiki.body') : t('wiki.addTo.text')}
          value={body}
          onChange={setBody}
          error={mode === 'new' ? errors.body : errors.text}
          minHeight={160}
        />
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        <Button
          title={mode === 'new' ? t('wiki.addTo.create') : t('wiki.addTo.appendAction')}
          busy={busy}
          disabled={mode === 'append' && !target}
          onPress={() => void submit()}
        />
      </ScrollView>
    </>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  form: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.lg },
  bodyHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  previewToggle: { minHeight: 28, paddingHorizontal: space.md, borderRadius: 14, justifyContent: 'center' },
  previewToggleOn: { backgroundColor: colors.accentSoft },
  previewText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
  box: {
    backgroundColor: colors.field,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  input: { textAlignVertical: 'top', color: colors.text, fontSize: font.base, fontFamily: fonts.regular, lineHeight: 21 },
  muted: { color: colors.muted, fontSize: font.base, fontFamily: fonts.regular },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  modes: { flexDirection: 'row', gap: space.xs, padding: space.xs, borderRadius: radius.lg, backgroundColor: colors.sunken },
  mode: { flex: 1, minHeight: 36, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  modeOn: { backgroundColor: colors.surface },
  modeText: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.semibold },
}));

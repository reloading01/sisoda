import { createWikiPageSchema, WIKI_SLUG_MAX, WIKI_TITLE_MAX, type WikiPage, type WikiPageResponse, type WikiPageSummary } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../../api';
import { ScreenHeader } from '../../components/ScreenHeader';
import { Option, Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import { WikiBodyField } from '../../components/Wiki';
import { Button, EmptyState, ErrorText, Field, ListSkeleton, ToggleRow } from '../../components/ui';
import { requestErrors, type FieldErrors } from '../../forms';
import { issueMessage } from '../../i18n';
import { useServer } from '../../servers';
import { font, fonts, makeStyles, radius, space } from '../../theme';
import { storeWikiPage, useWikiPage, useWikiPages } from '../../wiki';

// Without a slug: a new page (MANAGE_WIKI). With one: that page, as it was when the editor opened.
export default function WikiEdit() {
  const { serverId, slug } = useLocalSearchParams<{ serverId: string; slug?: string }>();
  const list = useWikiPages(serverId);
  if (!slug) {
    return list.data ? <PageForm serverId={serverId} page={null} latest={null} pages={list.data.pages} canManage={list.data.canManage} /> : <Loading serverId={serverId} />;
  }
  return <EditExisting serverId={serverId} slug={slug} />;
}

function EditExisting({ serverId, slug }: { serverId: string; slug: string }) {
  const list = useWikiPages(serverId);
  const page = useWikiPage(serverId, slug);
  // Kept from the first load: the live copy may move on underneath, which the form points out.
  const [base, setBase] = useState<WikiPage | null>(null);
  if (!base && page.data) setBase(page.data);
  if (!base || !list.data) return <Loading serverId={serverId} error={page.error} />;
  return <PageForm serverId={serverId} page={base} latest={page.data ?? null} pages={list.data.pages} canManage={list.data.canManage} />;
}

function Loading({ serverId, error }: { serverId: string; error?: Error | null }) {
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const server = useServer(serverId).data;
  return (
    <View style={[settingsStyles.root, { paddingTop: insets.top }]}>
      <ScreenHeader title={t('wiki.editTitle')} subtitle={server?.name} close />
      {error ? <EmptyState title={t('wiki.notFound')} text={error.message} /> : <ListSkeleton rows={4} />}
    </View>
  );
}

function PageForm({
  serverId,
  page,
  latest,
  pages,
  canManage,
}: {
  serverId: string;
  page: WikiPage | null;
  latest: WikiPage | null;
  pages: WikiPageSummary[];
  canManage: boolean;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const server = useServer(serverId).data;
  const [title, setTitle] = useState(page?.title ?? '');
  const [body, setBody] = useState(page?.body ?? '');
  const [slug, setSlug] = useState(page?.slug ?? '');
  const [parentId, setParentId] = useState<string | null>(page?.parentId ?? null);
  const [community, setCommunity] = useState(page?.communityEditable ?? false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const hasChildren = !!page && pages.some((p) => p.parentId === page.id);
  const parents = pages.filter((p) => !p.parentId && p.id !== page?.id);
  const changedMeanwhile = !!page && !!latest && latest.updatedAt !== page.updatedAt;

  const save = async () => {
    const parsed = createWikiPageSchema.shape.title.safeParse(title);
    if (!parsed.success) return setErrors({ title: issueMessage(parsed.error.issues[0]?.message ?? '') });
    const settings = {
      ...(slug && slug !== page?.slug && { slug }),
      ...(parentId !== (page?.parentId ?? null) && { parentId }),
      ...(community !== (page?.communityEditable ?? false) && { communityEditable: community }),
    };
    const fields = { title, body, ...(canManage && settings) };
    setBusy(true);
    setErrors({});
    try {
      const { page: saved } = page
        ? await api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${page.id}`, { method: 'PATCH', body: fields })
        : await api<WikiPageResponse>(`/api/servers/${serverId}/wiki`, { method: 'POST', body: fields });
      storeWikiPage(saved);
      if (page) router.back();
      else router.replace({ pathname: '/wiki', params: { serverId, slug: saved.slug } });
    } catch (err) {
      setErrors(requestErrors(err));
      setBusy(false);
    }
  };

  return (
    <SettingsScreen title={page ? t('wiki.editTitle') : t('wiki.newPage')} subtitle={server?.name} close>
      {changedMeanwhile && (
        <Text accessibilityRole="alert" style={styles.notice}>
          {t('wiki.changedMeanwhile')}
        </Text>
      )}
      <Field label={t('wiki.pageTitle')} value={title} onChangeText={setTitle} maxLength={WIKI_TITLE_MAX} autoFocus={!page} error={errors.title} />
      {canManage && (
        <View style={{ gap: space.sm }}>
          <Field
            label={t('wiki.slug')}
            value={slug}
            onChangeText={(value) => setSlug(value.toLowerCase())}
            placeholder={page ? undefined : t('wiki.slugAuto')}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={WIKI_SLUG_MAX}
            error={errors.slug}
          />
          {!errors.slug && <Text style={styles.hint}>{t('wiki.slugHint')}</Text>}
        </View>
      )}
      {canManage && (
        <Section title={t('wiki.parent')} hint={hasChildren ? t('wiki.parentLocked') : undefined} radio>
          <Option label={t('wiki.noParent')} selected={parentId === null} onPress={() => setParentId(null)} />
          {!hasChildren &&
            parents.map((parent) => <Option key={parent.id} label={parent.title} selected={parentId === parent.id} onPress={() => setParentId(parent.id)} />)}
        </Section>
      )}
      {errors.parentId && <ErrorText>{errors.parentId}</ErrorText>}
      {canManage && (
        <Section>
          <ToggleRow label={t('wiki.community')} hint={t('wiki.communityHint')} value={community} onChange={setCommunity} />
        </Section>
      )}
      <WikiBodyField serverId={serverId} label={t('wiki.body')} value={body} onChange={setBody} error={errors.body} minHeight={320} />
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={t('actions.save')} busy={busy} onPress={() => void save()} />
    </SettingsScreen>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  notice: {
    color: colors.muted,
    fontSize: font.sm,
    fontFamily: fonts.regular,
    lineHeight: 19,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16, paddingHorizontal: space.xs },
}));

import { TEMPLATE_DESCRIPTION_MAX, templateDetailsSchema, type ServerDetail, type ServerTemplateInfo, type ServerTemplateResponse } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, copyText, ErrorText, Field, IconButton, ListSkeleton, shareText } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { SettingsGate } from '../../../serverSettings';
import { formatDateTime } from '../../../format';
import { attempt, confirmAction, Hint, useMultilineStyle, QueryError } from '../../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

const templateKey = (serverId: string) => ['template', 'server', serverId];
const templateLink = (code: string) => `${apiUrl}/template/${encodeURIComponent(code)}`;

function TemplateForm({ serverId, template, onDone }: { serverId: string; template: ServerTemplateInfo | null; onDone: (template: ServerTemplateInfo) => void }) {
  const colors = useColors();
  const multilineStyle = useMultilineStyle();
  const { t } = useTranslation();
  const [values, setValues] = useState({ name: template?.name ?? '', description: template?.description ?? '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = templateDetailsSchema.safeParse(values);
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      const { template: saved } = await api<ServerTemplateResponse>(`/api/servers/${serverId}/template`, {
        method: template ? 'PATCH' : 'POST',
        body: parsed.data,
      });
      if (saved) onDone(saved);
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <Field label={t('serverTools.template.name')} value={values.name} onChangeText={(name) => setValues((v) => ({ ...v, name }))} maxLength={60} error={errors.name} />
      <Field
        label={t('serverTools.template.descriptionLabel')}
        value={values.description}
        onChangeText={(description) => setValues((v) => ({ ...v, description }))}
        maxLength={TEMPLATE_DESCRIPTION_MAX}
        multiline
        style={[multilineStyle, { minHeight: 96 }, errors.description !== undefined && { borderColor: colors.danger }]}
        error={errors.description}
      />
      {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      <Button title={template ? t('actions.save') : t('serverTools.template.create')} busy={busy} onPress={() => void save()} />
    </View>
  );
}

function Template({ server }: { server: ServerDetail }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const key = templateKey(server.id);
  const query = useQuery({ queryKey: key, queryFn: async () => (await api<ServerTemplateResponse>(`/api/servers/${server.id}/template`)).template });
  const [editing, setEditing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState(false);
  const [copied, setCopied] = useState(false);
  const set = (template: ServerTemplateInfo | null) => queryClient.setQueryData(key, template);
  const template = query.data;

  const sync = async () => {
    setSyncing(true);
    setSynced(false);
    const ok = await attempt(t('serverTools.template.sync'), async () => {
      set((await api<ServerTemplateResponse>(`/api/servers/${server.id}/template/sync`, { method: 'POST' })).template);
    });
    setSynced(ok);
    setSyncing(false);
  };

  const remove = () =>
    confirmAction(t('serverTools.template.deleteTitle'), t('serverTools.template.deleteMessage'), t('serverTools.template.delete'), () =>
      void attempt(t('serverTools.template.delete'), async () => {
        await api<void>(`/api/servers/${server.id}/template`, { method: 'DELETE' });
        set(null);
        setEditing(false);
        setSynced(false);
      }),
    );

  return (
    <SettingsScreen title={t('serverTools.template.title')} subtitle={server.name}>
      <View style={{ gap: space.sm }}>
        <Hint>{t('serverTools.template.description')}</Hint>
        <Hint>{t('serverTools.template.included')}</Hint>
        <Hint>{t('serverTools.template.excluded')}</Hint>
      </View>
      {query.isPending ? (
        <ListSkeleton rows={3} />
      ) : query.isError ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : !template ? (
        <TemplateForm serverId={server.id} template={null} onDone={set} />
      ) : (
        <>
          <Section>
            <View style={styles.card}>
              <Text numberOfLines={2} style={styles.name}>
                {template.name}
              </Text>
              {template.description && <Text style={settingsStyles.rowSub}>{template.description}</Text>}
              <View style={styles.link}>
                <Text numberOfLines={1} selectable style={styles.linkText}>
                  {templateLink(template.code)}
                </Text>
                <IconButton
                  icon={copied ? 'check' : 'copy'}
                  label={copied ? t('serverTools.copied') : t('serverTools.template.copy')}
                  size={20}
                  color={copied ? colors.success : colors.muted}
                  onPress={() => {
                    void copyText(templateLink(template.code));
                    setCopied(true);
                  }}
                />
              </View>
              <Hint>
                {t('serverTools.template.used', { count: template.usageCount })} · {t('serverTools.template.updatedAt', { date: formatDateTime(template.syncedAt) })}
              </Hint>
            </View>
          </Section>
          {synced && <Text style={styles.success}>{t('serverTools.template.synced')}</Text>}
          <Section>
            <LinkRow icon="refresh" label={t('serverTools.template.sync')} value={syncing ? t('common.loading') : undefined} onPress={() => !syncing && void sync()} />
            <LinkRow icon="eye" label={t('serverTools.template.preview')} onPress={() => router.push({ pathname: '/template/[code]', params: { code: template.code } })} />
            <LinkRow icon="share" label={t('serverTools.share')} onPress={() => void shareText(templateLink(template.code))} />
            <LinkRow icon="pencil" label={t('serverTools.template.edit')} onPress={() => setEditing(!editing)} />
          </Section>
          {editing && (
            <TemplateForm
              key={template.syncedAt + template.name}
              serverId={server.id}
              template={template}
              onDone={(saved) => {
                set(saved);
                setEditing(false);
              }}
            />
          )}
          <Section>
            <LinkRow icon="trash" label={t('serverTools.template.delete')} danger onPress={remove} />
          </Section>
        </>
      )}
    </SettingsScreen>
  );
}

export default function TemplateSettings() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="template" title={t('serverTools.template.title')}>
      {(server) => <Template server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  card: { padding: space.lg, gap: space.sm },
  name: { color: colors.text, fontSize: font.lg, fontFamily: fonts.semibold },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingLeft: space.md,
    minHeight: 48,
    borderRadius: radius.lg,
    backgroundColor: colors.sunken,
  },
  linkText: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.sm, fontFamily: fonts.mono },
  success: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium, paddingHorizontal: space.xs },
}));

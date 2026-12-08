import {
  createWebhookSchema,
  displayNameOf,
  WEBHOOKS_PER_CHANNEL,
  type Channel,
  type ServerDetail,
  type WebhookInfo,
  type WebhookResponse,
  type WebhookSecretResponse,
} from '@sisoda/shared';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { api, queryClient } from '../../api';
import { LinkRow, Section, SettingsScreen } from '../../components/SettingsList';
import {
  Avatar,
  Button,
  copyText,
  EmptyState,
  ErrorText,
  Field,
  Icon,
  IconButton,
  ListSkeleton,
  openWeb,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetItem,
  TextLink,
} from '../../components/ui';
import { apiUrl } from '../../config';
import { issuesByField, requestErrors, type FieldErrors } from '../../forms';
import { formatDateTime } from '../../format';
import { attempt, confirmAction, Hint, QueryError, ToolGate, useWebhooks, webhookChannels, webhookKeys } from '../../serverTools';
import { font, fonts, makeStyles, radius, space, useColors } from '../../theme';

type Panel = { kind: 'menu'; webhook: WebhookInfo } | { kind: 'form'; webhook: WebhookInfo | null } | { kind: 'secret'; name: string; url: string };

function WebhookForm({
  webhook,
  channels,
  fixedChannelId,
  onBack,
  onSaved,
}: {
  webhook: WebhookInfo | null;
  channels: Channel[];
  fixedChannelId: string | undefined;
  onBack: (() => void) | undefined;
  onSaved: (result: WebhookResponse | WebhookSecretResponse) => void;
}) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [name, setName] = useState(webhook?.name ?? '');
  const [channelId, setChannelId] = useState(fixedChannelId ?? webhook?.channelId ?? channels[0]?.id ?? '');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const { height } = useWindowDimensions();

  const save = async () => {
    const parsed = createWebhookSchema.safeParse({ name });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    if (!channelId) return;
    setErrors({});
    setBusy(true);
    try {
      onSaved(
        webhook
          ? await api<WebhookResponse>(`/api/webhooks/${webhook.id}`, {
              method: 'PATCH',
              body: { name: parsed.data.name, ...(channelId !== webhook.channelId && { channelId }) },
            })
          : await api<WebhookSecretResponse>(`/api/channels/${channelId}/webhooks`, { method: 'POST', body: parsed.data }),
      );
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAwareScrollView
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      bottomOffset={space.lg}
      style={{ maxHeight: height * 0.8 }}
      contentContainerStyle={{ paddingBottom: space.sm }}
    >
      <SheetHeader title={webhook ? t('serverTools.webhooks.edit') : t('serverTools.webhooks.create')} onBack={onBack} />
      <View style={styles.formBody}>
        <Field label={t('serverTools.webhooks.name')} value={name} onChangeText={setName} maxLength={80} autoFocus={!webhook} error={errors.name} />
      </View>
      {!fixedChannelId && channels.length > 1 && (
        <>
          <Text style={styles.groupLabel}>{t('serverTools.webhooks.channel')}</Text>
          <SheetGroup>
            {channels.map((c) => (
              <SheetItem key={c.id} icon="hash" label={c.name} selected={channelId === c.id} onPress={() => setChannelId(c.id)} />
            ))}
          </SheetGroup>
        </>
      )}
      <View style={styles.formBody}>
        {(errors[''] ?? errors.channelId) && <ErrorText>{errors[''] ?? errors.channelId}</ErrorText>}
        <Button title={webhook ? t('actions.save') : t('serverTools.webhooks.create')} busy={busy} onPress={() => void save()} />
      </View>
    </KeyboardAwareScrollView>
  );
}

// The URL carries the webhook's secret and comes back only once, after creating or renewing it.
function SecretPanel({ name, url, onDone }: { name: string; url: string; onDone: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <View>
      <SheetHeader title={t('serverTools.webhooks.urlTitle')} subtitle={name} />
      <View style={styles.formBody}>
        <View style={styles.warning}>
          <Icon name="alert" size={18} color={colors.warning} />
          <Text style={styles.warningText}>{t('serverTools.webhooks.urlWarning')}</Text>
        </View>
        <View style={styles.secret}>
          <Text selectable={visible} numberOfLines={visible ? 4 : 1} style={styles.secretText}>
            {visible ? url : '•'.repeat(32)}
          </Text>
          <IconButton
            icon={visible ? 'eyeOff' : 'eye'}
            label={visible ? t('serverTools.webhooks.hide') : t('serverTools.webhooks.show')}
            size={20}
            onPress={() => setVisible(!visible)}
          />
        </View>
        <Button
          title={copied ? t('serverTools.copied') : t('serverTools.copy')}
          onPress={() => {
            void copyText(url);
            setCopied(true);
          }}
        />
        <Button title={t('serverTools.webhooks.done')} variant="secondary" onPress={onDone} />
      </View>
    </View>
  );
}

function Webhooks({ server, channel }: { server: ServerDetail; channel: Channel | undefined }) {
  const colors = useColors();
  const { t } = useTranslation();
  const webhooks = useWebhooks(server.id, channel?.id);
  const [panel, setPanel] = useState<Panel | null>(null);
  const channels = channel ? [channel] : webhookChannels(server);
  const count = webhooks.data?.length ?? 0;
  const full = !!channel && count >= WEBHOOKS_PER_CHANNEL;
  const groups = channels
    .map((c) => ({ channel: c, webhooks: (webhooks.data ?? []).filter((w) => w.channelId === c.id) }))
    .filter((group) => group.webhooks.length > 0);
  const refresh = () => queryClient.invalidateQueries({ queryKey: webhookKeys.server(server.id) });
  const close = () => setPanel(null);

  const renew = (webhook: WebhookInfo) =>
    confirmAction(t('serverTools.webhooks.renewTitle'), t('serverTools.webhooks.renewMessage', { name: webhook.name }), t('serverTools.webhooks.renew'), () =>
      void attempt(t('serverTools.webhooks.renew'), async () => {
        const result = await api<WebhookSecretResponse>(`/api/webhooks/${webhook.id}/token`, { method: 'POST' });
        setPanel({ kind: 'secret', name: result.webhook.name, url: result.url });
      }),
    );

  const remove = (webhook: WebhookInfo) =>
    confirmAction(t('serverTools.webhooks.deleteTitle'), t('serverTools.webhooks.deleteMessage', { name: webhook.name }), t('actions.delete'), () =>
      void attempt(t('serverTools.webhooks.delete'), async () => {
        await api<void>(`/api/webhooks/${webhook.id}`, { method: 'DELETE' });
        close();
        await refresh();
      }),
    );

  const create = () => setPanel({ kind: 'form', webhook: null });
  const editing = panel?.kind === 'form' ? panel.webhook : null;
  const menuChannel = panel?.kind === 'menu' ? channels.find((c) => c.id === panel.webhook.channelId) : undefined;

  return (
    <SettingsScreen title={t('serverTools.webhooks.title')} subtitle={channel ? `#${channel.name}` : server.name}>
      <View style={{ gap: space.md }}>
        <Hint>
          {t(channel ? 'serverTools.webhooks.channelDescription' : 'serverTools.webhooks.description')}{' '}
          <TextLink onPress={() => openWeb(`${apiUrl}/developers/docs#${t('serverTools.webhooks.docsAnchor')}`)}>{t('serverTools.webhooks.howTo')}</TextLink>
        </Hint>
        {count > 0 && <Button title={t('serverTools.webhooks.create')} disabled={full} onPress={create} />}
        {full && <Hint>{t('serverTools.webhooks.full', { max: WEBHOOKS_PER_CHANNEL })}</Hint>}
      </View>
      {webhooks.isPending ? (
        <ListSkeleton avatar rows={4} />
      ) : webhooks.isError ? (
        <QueryError error={webhooks.error} onRetry={() => void webhooks.refetch()} />
      ) : count === 0 ? (
        <EmptyState
          title={t('serverTools.webhooks.empty')}
          text={t('serverTools.webhooks.emptyText')}
          action={<Button title={t('serverTools.webhooks.create')} onPress={create} />}
        />
      ) : (
        groups.map((group) => (
          <Section key={group.channel.id} title={channel ? undefined : `#${group.channel.name}`}>
            {group.webhooks.map((webhook) => (
              <LinkRow
                key={webhook.id}
                leading={<Avatar user={{ username: webhook.name, avatarUrl: null }} size={36} />}
                label={webhook.name}
                hint={
                  webhook.createdBy
                    ? t('serverTools.webhooks.createdBy', { name: displayNameOf(webhook.createdBy), date: formatDateTime(webhook.createdAt) })
                    : formatDateTime(webhook.createdAt)
                }
                onPress={() => setPanel({ kind: 'menu', webhook })}
              />
            ))}
          </Section>
        ))
      )}

      <Sheet visible={panel !== null} onClose={close}>
        {panel?.kind === 'menu' && (
          <>
            <SheetHeader
              leading={<Avatar user={{ username: panel.webhook.name, avatarUrl: null }} size={36} ring={colors.surface} />}
              title={panel.webhook.name}
              subtitle={menuChannel && `#${menuChannel.name}`}
            />
            <SheetGroup>
              <SheetItem icon="pencil" label={t('serverTools.webhooks.edit')} onPress={() => setPanel({ kind: 'form', webhook: panel.webhook })} />
              <SheetItem icon="refresh" label={t('serverTools.webhooks.renew')} onPress={() => renew(panel.webhook)} />
            </SheetGroup>
            <SheetGroup>
              <SheetItem icon="trash" label={t('serverTools.webhooks.delete')} danger onPress={() => remove(panel.webhook)} />
            </SheetGroup>
          </>
        )}
        {panel?.kind === 'form' && (
          <WebhookForm
            webhook={panel.webhook}
            channels={channels}
            fixedChannelId={channel?.id}
            onBack={editing ? () => setPanel({ kind: 'menu', webhook: editing }) : undefined}
            onSaved={(result) => {
              void refresh();
              if ('url' in result) setPanel({ kind: 'secret', name: result.webhook.name, url: result.url });
              else close();
            }}
          />
        )}
        {panel?.kind === 'secret' && <SecretPanel name={panel.name} url={panel.url} onDone={close} />}
      </Sheet>
    </SettingsScreen>
  );
}

export default function WebhooksScreen() {
  const { t } = useTranslation();
  const { channelId } = useLocalSearchParams<{ channelId?: string }>();
  const managed = (server: ServerDetail) => webhookChannels(server).find((c) => c.id === channelId);
  return (
    <ToolGate title={t('serverTools.webhooks.title')} allowed={(server) => (channelId ? !!managed(server) : webhookChannels(server).length > 0)}>
      {(server) => <Webhooks server={server} channel={channelId ? managed(server) : undefined} />}
    </ToolGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  formBody: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.md },
  groupLabel: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5, paddingHorizontal: space.lg, paddingTop: space.md },
  warning: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  warningText: { flex: 1, color: colors.text, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  secret: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    minHeight: 52,
    borderRadius: radius.lg,
    backgroundColor: colors.sunken,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secretText: { flex: 1, minWidth: 0, color: colors.text, fontSize: font.sm, fontFamily: fonts.mono, paddingVertical: space.sm },
}));

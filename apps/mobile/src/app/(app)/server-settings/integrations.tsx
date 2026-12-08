import { addBotSchema, Permission, type ServerDetail } from '@sisoda/shared';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api, queryClient } from '../../../api';
import { LinkRow, Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Avatar, BotBadge, Button, ErrorText, Field, IconButton, ListSkeleton } from '../../../components/ui';
import { issuesByField, requestErrors, type FieldErrors } from '../../../forms';
import { upper } from '../../../i18n';
import { canManageIntegrations } from '../../../serverSettings';
import { openUserMenu } from '../../../sheets';
import { canAny, displayName, serverKeys, useMembers, type Member } from '../../../servers';
import { attempt, confirmAction, Hint, QueryError, ToolGate, useWebhooks, webhookChannels } from '../../../serverTools';
import { font, fonts, makeStyles, space, useColors } from '../../../theme';

function WebhookLinks({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const webhooks = useWebhooks(server.id);
  const open = (channelId?: string) => router.push({ pathname: '/webhooks', params: { serverId: server.id, ...(channelId && { channelId }) } });
  const counts = new Map<string, number>();
  for (const w of webhooks.data ?? []) counts.set(w.channelId, (counts.get(w.channelId) ?? 0) + 1);
  const channels = webhookChannels(server).filter((c) => counts.has(c.id));
  return (
    <Section title={t('serverTools.integrations.webhooks')} hint={webhooks.data?.length === 0 ? t('serverTools.integrations.noWebhooks') : undefined}>
      <LinkRow
        icon="webhook"
        label={t('serverTools.integrations.allWebhooks')}
        value={webhooks.data && t('serverTools.integrations.webhookCount', { count: webhooks.data.length })}
        onPress={() => open()}
      />
      {channels.map((c) => (
        <LinkRow key={c.id} icon="hash" label={c.name} value={String(counts.get(c.id))} onPress={() => open(c.id)} />
      ))}
      {webhooks.isError && <QueryError error={webhooks.error} onRetry={() => void webhooks.refetch()} />}
    </Section>
  );
}

function BotRow({ server, bot, canKick }: { server: ServerDetail; bot: Member; canKick: boolean }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const name = displayName(bot);
  const roles = server.roles.filter((r) => !r.isDefault && bot.roleIds.includes(r.id)).map((r) => r.name);
  const remove = () =>
    confirmAction(t('serverTools.integrations.removeTitle'), t('serverTools.integrations.removeMessage', { name }), t('serverTools.integrations.removeBot'), () =>
      void attempt(t('serverTools.integrations.removeBot'), async () => {
        await api<void>(`/api/servers/${server.id}/members/${bot.user.id}`, { method: 'DELETE' });
        await queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) });
      }),
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={() => openUserMenu(bot.user, server.id)}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}
    >
      <Avatar user={bot.user} size={36} ring={colors.surface} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={styles.nameRow}>
          <Text numberOfLines={1} style={[settingsStyles.rowText, { flexShrink: 1 }]}>
            {name}
          </Text>
          <BotBadge />
        </View>
        <Text numberOfLines={2} style={settingsStyles.rowSub}>
          {roles.length ? roles.join(', ') : t('serverTools.integrations.noRoles')}
        </Text>
      </View>
      {canKick && <IconButton icon="userMinus" label={t('serverTools.integrations.removeBot')} color={colors.danger} size={20} onPress={remove} />}
    </Pressable>
  );
}

function Bots({ server }: { server: ServerDetail }) {
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const members = useMembers(server.id);
  const [botId, setBotId] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [added, setAdded] = useState(false);
  const [busy, setBusy] = useState(false);
  const canKick = canAny(server.permissions, Permission.KICK_MEMBERS | Permission.ADMINISTRATOR);
  const bots = (members.data ?? []).filter((m) => m.user.bot);

  const add = async () => {
    setAdded(false);
    const parsed = addBotSchema.safeParse({ botId: botId.trim() });
    if (!parsed.success) return setErrors(issuesByField(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      await api<void>(`/api/servers/${server.id}/bots`, { method: 'POST', body: { botId: parsed.data.botId } });
      setAdded(true);
      setBotId('');
      await queryClient.invalidateQueries({ queryKey: serverKeys.members(server.id) });
    } catch (err) {
      setErrors(requestErrors(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <View style={{ gap: space.md }}>
        <Text style={settingsStyles.section}>{upper(t('serverTools.integrations.bots'))}</Text>
        <Hint>{t('serverTools.integrations.botsDescription')}</Hint>
        <Field
          label={t('serverTools.integrations.botId')}
          value={botId}
          onChangeText={(value) => {
            setBotId(value);
            setAdded(false);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          error={errors.botId}
        />
        <Hint>{t('serverTools.integrations.botIdHint')}</Hint>
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
        {added && (
          <Text accessibilityLiveRegion="polite" style={styles.success}>
            {t('serverTools.integrations.added')}
          </Text>
        )}
        <Button title={t('serverTools.integrations.addBot')} variant="secondary" busy={busy} onPress={() => void add()} />
      </View>
      {members.isPending ? (
        <ListSkeleton avatar rows={2} />
      ) : members.isError ? (
        <QueryError error={members.error} onRetry={() => void members.refetch()} />
      ) : bots.length === 0 ? (
        <Hint>{t('serverTools.integrations.botsEmpty')}</Hint>
      ) : (
        <Section>
          {bots.map((bot) => (
            <BotRow key={bot.user.id} server={server} bot={bot} canKick={canKick} />
          ))}
        </Section>
      )}
    </View>
  );
}

function Integrations({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  return (
    <SettingsScreen title={t('serverTools.integrations.title')} subtitle={server.name}>
      <Hint>{t('serverTools.integrations.description')}</Hint>
      {webhookChannels(server).length > 0 && <WebhookLinks server={server} />}
      {canAny(server.permissions, Permission.MANAGE_SERVER | Permission.ADMINISTRATOR) && <Bots server={server} />}
    </SettingsScreen>
  );
}

export default function IntegrationSettings() {
  const { t } = useTranslation();
  return (
    <ToolGate title={t('serverTools.integrations.title')} allowed={canManageIntegrations}>
      {(server) => <Integrations server={server} />}
    </ToolGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minWidth: 0 },
  success: { color: colors.success, fontSize: font.sm, fontFamily: fonts.medium },
}));

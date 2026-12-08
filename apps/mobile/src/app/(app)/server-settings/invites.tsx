import {
  createInviteSchema,
  displayNameOf,
  isTextChannelType,
  normalizeVanityCode,
  setVanitySchema,
  VANITY_COOLDOWN_HOURS,
  VANITY_MAX,
  type Invite,
  type InviteResponse,
  type InvitesResponse,
  type ServerDetail,
  type VanityResponse,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, queryClient } from '../../../api';
import { Chip, inviteDurations, inviteLink, inviteMaxUses } from '../../../components/InviteSheet';
import { Section, SettingsScreen, useSettingsStyles } from '../../../components/SettingsList';
import { Button, copyText, ErrorText, Field, Icon, IconButton, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, shareText } from '../../../components/ui';
import { apiUrl } from '../../../config';
import { issueMessage, upper } from '../../../i18n';
import { settingsKeys, SettingsGate } from '../../../serverSettings';
import { formatDateTime } from '../../../format';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function inviteStatus(invite: Invite, now: number) {
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= now) return 'expired';
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return 'usedUp';
  return 'active';
}

function CreateInviteSheet({ server, visible, onClose }: { server: ServerDetail; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [duration, setDuration] = useState(5);
  const [maxUses, setMaxUses] = useState(0);
  const [created, setCreated] = useState<Invite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choice = inviteDurations[duration]!;

  const close = () => {
    setCreated(null);
    setError(null);
    onClose();
  };
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = createInviteSchema.parse({ maxUses: inviteMaxUses[maxUses] ?? null, expiresInMinutes: choice.minutes });
      const { invite } = await api<InviteResponse>(`/api/servers/${server.id}/invites`, { method: 'POST', body });
      setCreated(invite);
      void queryClient.invalidateQueries({ queryKey: settingsKeys.invites(server.id) });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={close}>
      <SheetHeader
        title={created ? t('serverSettings.inviteCreate.linkReady') : t('serverSettings.inviteCreate.title')}
        subtitle={server.name}
        onBack={created ? () => setCreated(null) : undefined}
      />
      <View style={styles.sheetBody}>
        {created ? (
          <>
            <View style={styles.linkBox}>
              <Text selectable numberOfLines={1} style={styles.link}>
                {inviteLink(created.code)}
              </Text>
            </View>
            <Text style={styles.hint}>
              {choice.minutes === null
                ? t('serverSettings.inviteCreate.neverExpires')
                : t('serverSettings.inviteCreate.expiresIn', { duration: t(`serverSettings.durations.${choice.key}`) })}
            </Text>
            <View style={styles.buttons}>
              <View style={{ flex: 1 }}>
                <Button title={t('serverSettings.copy')} variant="secondary" onPress={() => void copyText(inviteLink(created.code))} />
              </View>
              <View style={{ flex: 1 }}>
                <Button title={t('serverSettings.share')} onPress={() => void shareText(inviteLink(created.code))} />
              </View>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.label}>{t('serverSettings.invite.validity')}</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {inviteDurations.map((d, i) => (
                <Chip key={d.key} label={t(`serverSettings.durations.${d.key}`)} selected={duration === i} onPress={() => setDuration(i)} />
              ))}
            </View>
            <Text style={styles.label}>{t('serverSettings.invite.maxUses')}</Text>
            <View accessibilityRole="radiogroup" style={styles.chips}>
              {inviteMaxUses.map((n, i) => (
                <Chip key={n ?? 'none'} label={n === null ? t('serverSettings.invite.unlimited') : String(n)} selected={maxUses === i} onPress={() => setMaxUses(i)} />
              ))}
            </View>
            {error && <ErrorText>{error}</ErrorText>}
            <Button title={t('serverSettings.inviteCreate.create')} busy={busy} onPress={() => void create()} />
          </>
        )}
      </View>
    </Sheet>
  );
}

function InviteSheet({ server, invite, onClose }: { server: ServerDetail; invite: Invite | null; onClose: () => void }) {
  const colors = useColors();
  const { t } = useTranslation();
  const active = invite !== null && inviteStatus(invite, Date.now()) === 'active';
  const remove = (target: Invite) =>
    Alert.alert(t('serverSettings.deleteInvite'), t('serverSettings.deleteInviteMessage', { code: target.code }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/servers/${server.id}/invites/${target.id}`, { method: 'DELETE' }).then(
            () => queryClient.invalidateQueries({ queryKey: settingsKeys.invites(server.id) }),
            (err: unknown) => Alert.alert(t('serverSettings.deleteInvite'), errorText(err)),
          ),
      },
    ]);
  return (
    <Sheet visible={invite !== null} onClose={onClose}>
      {invite && (
        <>
          <SheetHeader
            leading={<Icon name="link" size={22} color={colors.muted} />}
            title={invite.code}
            subtitle={t(`serverSettings.invite.statuses.${inviteStatus(invite, Date.now())}`)}
          />
          {active && (
            <SheetGroup>
              <SheetItem
                icon="link"
                label={t('serverSettings.invite.copyLink')}
                onPress={() => {
                  onClose();
                  void copyText(inviteLink(invite.code));
                }}
              />
              <SheetItem
                icon="share"
                label={t('serverSettings.share')}
                onPress={() => {
                  onClose();
                  void shareText(inviteLink(invite.code));
                }}
              />
            </SheetGroup>
          )}
          <SheetGroup>
            <SheetItem
              icon="trash"
              label={t('serverSettings.deleteInvite')}
              danger
              onPress={() => {
                onClose();
                remove(invite);
              }}
            />
          </SheetGroup>
        </>
      )}
    </Sheet>
  );
}

function InviteRow({ invite, now, onPress }: { invite: Invite; now: number; onPress: () => void }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const status = inviteStatus(invite, now);
  const active = status === 'active';
  const channel = invite.channel && (isTextChannelType(invite.channel.type) ? `#${invite.channel.name}` : invite.channel.name);
  const uses = `${invite.uses} / ${invite.maxUses ?? t('serverSettings.invite.unlimitedLower')}`;
  const expires = invite.expiresAt ? formatDateTime(invite.expiresAt) : t('serverSettings.durations.forever');
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}>
      <Icon name="link" size={20} color={active ? colors.muted : colors.faint} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={styles.codeRow}>
          <Text numberOfLines={1} style={[styles.code, !active && styles.codeInactive]}>
            {invite.code}
          </Text>
          {channel && (
            <Text numberOfLines={1} style={styles.channel}>
              {channel}
            </Text>
          )}
        </View>
        <Text numberOfLines={2} style={settingsStyles.rowSub}>
          {[uses, expires, displayNameOf(invite.createdBy)].join(' · ')}
        </Text>
      </View>
      <Text style={[styles.status, { color: active ? colors.success : colors.faint }]}>{t(`serverSettings.invite.statuses.${status}`)}</Text>
    </Pressable>
  );
}

function Vanity({ serverId }: { serverId: string }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  const vanity = useQuery({
    queryKey: settingsKeys.vanity(serverId),
    queryFn: async () => (await api<VanityResponse>(`/api/servers/${serverId}/vanity`)).vanity,
  });
  const [input, setInput] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const current = vanity.data?.code ?? '';
  const value = input ?? current;
  const normalized = normalizeVanityCode(value);
  const host = apiUrl.replace(/^https?:\/\//, '');

  const save = async () => {
    const parsed = setVanitySchema.safeParse({ code: value });
    if (!parsed.success) return setError(issueMessage(parsed.error.issues[0]?.message ?? ''));
    setError(undefined);
    setBusy(true);
    try {
      const saved = await api<VanityResponse>(`/api/servers/${serverId}/vanity`, { method: 'PUT', body: parsed.data });
      queryClient.setQueryData(settingsKeys.vanity(serverId), saved.vanity);
      setInput(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    Alert.alert(t('serverSettings.vanity.removeTitle'), t('serverSettings.vanity.removeMessage', { hours: VANITY_COOLDOWN_HOURS }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('serverSettings.vanity.remove'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/servers/${serverId}/vanity`, { method: 'DELETE' }).then(
            () => queryClient.setQueryData(settingsKeys.vanity(serverId), null),
            (err: unknown) => Alert.alert(t('serverSettings.vanity.remove'), errorText(err)),
          ),
      },
    ]);

  return (
    <View style={{ gap: space.sm }}>
      <Text style={settingsStyles.section}>{upper(t('serverSettings.vanity.title'))}</Text>
      <View style={[settingsStyles.group, styles.vanity]}>
        {vanity.isError ? (
          <ErrorText>{vanity.error.message}</ErrorText>
        ) : (
          <>
            <Field
              label={t('serverSettings.vanity.label')}
              value={value}
              onChangeText={(text) => {
                setError(undefined);
                setInput(text);
              }}
              editable={!vanity.isPending}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={VANITY_MAX + 8}
              placeholder="sunucum"
              error={error}
            />
            <Text style={styles.hint}>
              {value && normalized !== value.trim() ? t('serverSettings.vanity.normalized', { code: normalized }) : t('serverSettings.vanity.hint')}
            </Text>
            {normalized && <Text numberOfLines={1} style={styles.preview}>{`${host}/invite/${normalized}`}</Text>}
            <Button title={t('serverSettings.vanity.save')} busy={busy} disabled={!value.trim() || normalized === current} onPress={() => void save()} />
            {vanity.data && (
              <View style={styles.vanityFooter}>
                <Text style={[styles.hint, { flex: 1 }]}>{t('serverSettings.vanity.uses', { count: vanity.data.uses })}</Text>
                <IconButton icon="copy" label={t('serverSettings.vanity.copy')} onPress={() => void copyText(inviteLink(vanity.data!.code))} />
                <IconButton icon="share" label={t('serverSettings.share')} onPress={() => void shareText(inviteLink(vanity.data!.code))} />
                <IconButton icon="trash" label={t('serverSettings.vanity.remove')} color={colors.danger} onPress={remove} />
              </View>
            )}
          </>
        )}
      </View>
      <Text style={settingsStyles.sectionHint}>{t('serverSettings.vanity.description', { hours: VANITY_COOLDOWN_HOURS })}</Text>
    </View>
  );
}

function Invites({ server }: { server: ServerDetail }) {
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Invite | null>(null);
  const invites = useQuery({
    queryKey: settingsKeys.invites(server.id),
    queryFn: async () => (await api<InvitesResponse>(`/api/servers/${server.id}/invites`)).invites,
  });
  const now = Date.now();

  return (
    <>
      <SettingsScreen title={t('serverSettings.invites')} subtitle={server.name}>
        <Button title={t('serverSettings.createInvite')} onPress={() => setCreating(true)} />
        {invites.isPending ? (
          <ListSkeleton rows={4} />
        ) : invites.isError ? (
          <View style={styles.error}>
            <ErrorText>{invites.error.message}</ErrorText>
            <Button title={t('actions.retry')} variant="secondary" onPress={() => void invites.refetch()} />
          </View>
        ) : (
          <Section title={t('serverSettings.invites')} hint={t('serverSettings.invitesHint')}>
            {invites.data.length === 0 ? (
              <Text style={[settingsStyles.rowSub, styles.empty]}>{t('serverSettings.noInvites')}</Text>
            ) : (
              invites.data.map((invite) => <InviteRow key={invite.id} invite={invite} now={now} onPress={() => setSelected(invite)} />)
            )}
          </Section>
        )}
        <Vanity serverId={server.id} />
      </SettingsScreen>
      <CreateInviteSheet server={server} visible={creating} onClose={() => setCreating(false)} />
      <InviteSheet server={server} invite={selected} onClose={() => setSelected(null)} />
    </>
  );
}

export default function ServerInvites() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="invites" title={t('serverSettings.invites')}>
      {(server) => <Invites server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  error: { alignItems: 'center', gap: space.md, paddingVertical: space.lg },
  empty: { padding: space.lg, fontSize: font.sm },
  codeRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  code: { flexShrink: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.mono },
  codeInactive: { color: colors.faint, textDecorationLine: 'line-through' },
  channel: { flexShrink: 1, color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  status: { fontSize: font.xs, fontFamily: fonts.semibold },
  sheetBody: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.md },
  label: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.bold, letterSpacing: 0.5 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  linkBox: { backgroundColor: colors.sunken, borderRadius: radius.lg, paddingHorizontal: space.md, minHeight: 48, justifyContent: 'center' },
  link: { color: colors.text, fontSize: font.sm, fontFamily: fonts.mono },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
  buttons: { flexDirection: 'row', gap: space.sm },
  vanity: { padding: space.lg, gap: space.sm },
  preview: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.mono },
  vanityFooter: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
}));

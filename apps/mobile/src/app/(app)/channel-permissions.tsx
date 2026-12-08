import {
  hasPermission,
  Permission,
  type Category,
  type ChannelOverwrite,
  type OverwritesResponse,
  type PublicUser,
  type ServerDetail,
} from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Alert } from '../../dialog';
import { api, errorText, queryClient, useCurrentUser } from '../../api';
import { refreshServer, ScopeFallback } from '../../channelSettings';
import { Section, SettingsScreen, useSettingsStyles } from '../../components/SettingsList';
import {
  Avatar,
  Button,
  ErrorText,
  Icon,
  IconButton,
  ListSkeleton,
  Sheet,
  SheetGroup,
  SheetHeader,
  SheetScroll,
  TextLink,
  ToggleRow,
  type IconName,
} from '../../components/ui';
import { upper } from '../../i18n';
import { channelPermissionGroups } from '../../permissions';
import { displayName, hierarchy, useMembers, useServer } from '../../servers';
import { byRoleRank, RoleDot, SaveBar, saveBarSpace } from '../../serverSettings';
import { font, fonts, makeStyles, radius, space, useColors, type Palette } from '../../theme';

type Scope = { kind: 'channel'; id: string; category: Category | null } | { kind: 'category'; id: string };

const pathOf = (kind: Scope['kind'], id: string) => `/api/${kind === 'channel' ? 'channels' : 'categories'}/${id}/overwrites`;

function useOverwrites(path: string | null) {
  return useQuery({
    queryKey: ['overwrites', path],
    queryFn: () => api<OverwritesResponse>(path!),
    enabled: path !== null,
  });
}

interface Bits {
  allow: bigint;
  deny: bigint;
}
// A removed draft deletes the saved overwrite on save.
type Draft = Bits & { removed?: boolean };

type TargetKey = `role:${string}` | `user:${string}`;
const keyOf = (o: ChannelOverwrite): TargetKey => (o.roleId ? `role:${o.roleId}` : `user:${o.userId ?? ''}`);
const parseKey = (key: TargetKey) => {
  const [kind, id = ''] = key.split(':') as ['role' | 'user', string];
  return { kind, id };
};
const bitsOf = (o: ChannelOverwrite | undefined): Bits => ({ allow: BigInt(o?.allow ?? 0), deny: BigInt(o?.deny ?? 0) });

type TriState = 'deny' | 'inherit' | 'allow';
const states: TriState[] = ['deny', 'inherit', 'allow'];
const stateIcons: Record<TriState, IconName> = { deny: 'close', inherit: 'slash', allow: 'check' };
const stateTone = (colors: Palette, state: TriState) => ({ deny: colors.danger, inherit: colors.hover, allow: colors.success })[state];

const stateOf = (bits: Bits, bit: bigint): TriState =>
  hasPermission(bits.allow, bit) ? 'allow' : hasPermission(bits.deny, bit) ? 'deny' : 'inherit';

function withState(bits: Bits, bit: bigint, state: TriState): Bits {
  return {
    allow: state === 'allow' ? bits.allow | bit : bits.allow & ~bit,
    deny: state === 'deny' ? bits.deny | bit : bits.deny & ~bit,
  };
}

interface TargetOption {
  key: TargetKey;
  label: string;
  detail?: string | undefined;
  user?: PublicUser | undefined;
  color?: string | null;
  lockedReason: string | null;
}

export default function ChannelPermissions() {
  const { t } = useTranslation();
  const { serverId, channelId, categoryId } = useLocalSearchParams<{ serverId: string; channelId?: string; categoryId?: string }>();
  const server = useServer(serverId);
  const data = server.data;
  const channel = channelId ? data?.channels.find((c) => c.id === channelId) : undefined;
  const category = channelId
    ? (data?.categories.find((c) => c.id === channel?.categoryId) ?? null)
    : (data?.categories.find((c) => c.id === categoryId) ?? null);
  const found = channelId ? !!channel : !!category;
  if (!data || !found || !hasPermission(data.permissions, Permission.MANAGE_ROLES)) {
    return <ScopeFallback title={t('channelSettings.permissions')} server={server} gone={t(channelId ? 'channelSettings.gone' : 'channelSettings.categoryGone')} />;
  }
  const scope: Scope = channel ? { kind: 'channel', id: channel.id, category } : { kind: 'category', id: category!.id };
  return <PermissionEditor key={scope.id} server={data} scope={scope} name={channel ? channel.name : category!.name} />;
}

type SheetState = { page: 'add'; mode: 'rule' | 'access' } | { page: 'target'; key: TargetKey } | null;

function PermissionEditor({ server, scope, name }: { server: ServerDetail; scope: Scope; name: string }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t, i18n } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const { outranksRole, outranksMember } = hierarchy(server, members, me.id);
  const [drafts, setDrafts] = useState<Partial<Record<TargetKey, Draft>>>({});
  const [sheet, setSheet] = useState<SheetState>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const path = pathOf(scope.kind, scope.id);
  const category = scope.kind === 'channel' ? scope.category : null;
  const own = useOverwrites(path);
  const parent = useOverwrites(category ? pathOf('category', category.id) : null);
  const isChannel = scope.kind === 'channel';
  const title = t('channelSettings.permissions');
  const subtitle = isChannel ? `#${name}` : name;

  const everyone = server.roles.find((r) => r.isDefault);
  if (own.isPending || own.isError || !everyone) {
    return (
      <SettingsScreen title={title} subtitle={subtitle}>
        {own.isError ? (
          <View style={styles.loadError}>
            <ErrorText>{errorText(own.error)}</ErrorText>
            <Button title={t('actions.retry')} variant="secondary" onPress={() => void own.refetch()} />
          </View>
        ) : (
          <ListSkeleton rows={8} avatar />
        )}
      </SettingsScreen>
    );
  }

  const viewerPermissions = BigInt(own.data.permissions);
  const everyoneKey: TargetKey = `role:${everyone.id}`;
  const saved = new Map(own.data.overwrites.map((o) => [keyOf(o), o]));
  const inheritedFrom = new Map((parent.data?.overwrites ?? []).map((o) => [keyOf(o), bitsOf(o)]));
  const rolesById = new Map(server.roles.map((r) => [r.id, r]));
  const membersById = new Map((members ?? []).map((m) => [m.user.id, m]));

  const current = (key: TargetKey): Bits => drafts[key] ?? bitsOf(saved.get(key));
  const isDirty = (key: TargetKey) => {
    const draft = drafts[key];
    if (!draft) return false;
    if (draft.removed) return saved.has(key);
    const before = bitsOf(saved.get(key));
    return draft.allow !== before.allow || draft.deny !== before.deny;
  };
  const listed = new Set<TargetKey>([everyoneKey, ...saved.keys(), ...(Object.keys(drafts) as TargetKey[])]);
  const keys = [...listed].filter((key) => !drafts[key]?.removed);
  const dirty = (Object.keys(drafts) as TargetKey[]).filter(isDirty);

  function option(key: TargetKey): TargetOption {
    const { kind, id } = parseKey(key);
    if (kind === 'role') {
      const role = rolesById.get(id);
      return {
        key,
        label: role?.isDefault ? t('channelSettings.overwrites.everyone') : (role?.name ?? t('channelSettings.overwrites.someone')),
        color: role?.isDefault ? null : (role?.color ?? null),
        lockedReason: role && (role.isDefault || outranksRole(role)) ? null : t('channelSettings.overwrites.lockedTarget'),
      };
    }
    const member = membersById.get(id);
    return {
      key,
      label: member ? displayName(member) : t('channelSettings.overwrites.someone'),
      detail: member && displayName(member) !== member.user.username ? member.user.username : undefined,
      user: member?.user,
      lockedReason: member && outranksMember(member) ? null : t('channelSettings.overwrites.lockedTarget'),
    };
  }

  const rank = (key: TargetKey) => {
    const { kind, id } = parseKey(key);
    return kind === 'role' ? -(rolesById.get(id)?.position ?? 0) : 0;
  };
  const ordered = keys
    .map(option)
    .sort((a, b) => {
      const kindOrder = Number(a.key.startsWith('user:')) - Number(b.key.startsWith('user:'));
      return kindOrder || rank(a.key) - rank(b.key) || a.label.localeCompare(b.label, i18n.language);
    });

  const addable = [
    ...server.roles
      .filter((r) => !r.isDefault)
      .sort(byRoleRank)
      .map((r) => option(`role:${r.id}`)),
    ...(members ?? []).map((m) => option(`user:${m.user.id}`)).sort((a, b) => a.label.localeCompare(b.label, i18n.language)),
  ];

  const update = (key: TargetKey, bits: Bits) => setDrafts((d) => ({ ...d, [key]: bits }));
  const setBit = (key: TargetKey, bit: bigint, state: TriState) => update(key, withState(current(key), bit, state));

  function pick(key: TargetKey, mode: 'rule' | 'access') {
    const bits = drafts[key]?.removed ? { allow: 0n, deny: 0n } : current(key);
    update(key, mode === 'access' ? withState(bits, Permission.VIEW_CHANNEL, 'allow') : bits);
    setSheet(mode === 'rule' ? { page: 'target', key } : null);
  }

  function removeTarget(key: TargetKey) {
    setDrafts(({ [key]: _dropped, ...rest }) => (saved.has(key) ? { ...rest, [key]: { allow: 0n, deny: 0n, removed: true } } : rest));
    setSheet(null);
  }

  async function save() {
    setBusy(true);
    setSaveError(null);
    try {
      await Promise.all(
        dirty.map((key) => {
          const bits = current(key);
          const savedId = saved.get(key)?.id;
          if (bits.allow === 0n && bits.deny === 0n) return savedId ? api<void>(`${path}/${savedId}`, { method: 'DELETE' }) : null;
          const { kind, id } = parseKey(key);
          return api<unknown>(path, {
            method: 'PUT',
            body: { ...(kind === 'role' ? { roleId: id } : { userId: id }), allow: bits.allow.toString(), deny: bits.deny.toString() },
          });
        }),
      );
      setDrafts({});
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['overwrites', path] }), refreshServer(server.id)]);
      setBusy(false);
    }
  }

  const canView = hasPermission(viewerPermissions, Permission.VIEW_CHANNEL);
  const missingBit = t('channelSettings.overwrites.missingBit');
  const isPrivate = hasPermission(current(everyoneKey).deny, Permission.VIEW_CHANNEL);
  const parentPrivate = hasPermission(inheritedFrom.get(everyoneKey)?.deny ?? 0n, Permission.VIEW_CHANNEL);
  const access = ordered.filter((o) => o.key !== everyoneKey && hasPermission(current(o.key).allow, Permission.VIEW_CHANNEL));
  const active = sheet?.page === 'target' ? ordered.find((o) => o.key === sheet.key) : undefined;
  const pickable =
    sheet?.page === 'add'
      ? sheet.mode === 'rule'
        ? addable.filter((o) => !keys.includes(o.key))
        : addable.filter((o) => !access.some((a) => a.key === o.key))
      : [];

  return (
    <>
      <SettingsScreen title={title} subtitle={subtitle}>
        <Text style={settingsStyles.sectionHint}>
          {t(isChannel ? 'channelSettings.overwrites.channelDescription' : 'channelSettings.overwrites.categoryDescription')}
        </Text>
        {category && (
          <View style={styles.note}>
            <Icon name="info" size={18} color={colors.muted} />
            <Text style={styles.noteText}>
              {t('channelSettings.overwrites.inheritsNote', { category: category.name })}
              {hasPermission(server.permissions, Permission.MANAGE_CHANNELS) && (
                <>
                  {' '}
                  <TextLink onPress={() => router.push({ pathname: '/channel-permissions', params: { serverId: server.id, categoryId: category.id } })}>
                    {t('channelSettings.overwrites.categoryLink')}
                  </TextLink>
                </>
              )}
            </Text>
          </View>
        )}

        <Section hint={!isPrivate && parentPrivate ? t('channelSettings.overwrites.privateFromCategory') : undefined}>
          <ToggleRow
            label={t(isChannel ? 'channelSettings.overwrites.privateChannel' : 'channelSettings.overwrites.privateCategory')}
            hint={t(isChannel ? 'channelSettings.overwrites.privateChannelHint' : 'channelSettings.overwrites.privateCategoryHint')}
            value={isPrivate}
            onChange={(on) => (canView ? setBit(everyoneKey, Permission.VIEW_CHANNEL, on ? 'deny' : 'inherit') : Alert.alert(missingBit))}
          />
        </Section>

        {isPrivate && (
          <Section title={t('channelSettings.overwrites.access')}>
            {access.length === 0 && <Text style={styles.empty}>{t('channelSettings.overwrites.accessEmpty')}</Text>}
            {access.map((o) => (
              <TargetRow
                key={o.key}
                option={o}
                trailing={
                  <IconButton
                    icon="close"
                    size={18}
                    label={t('channelSettings.overwrites.removeAccess', { name: o.label })}
                    disabled={o.lockedReason !== null || !canView}
                    onPress={() => setBit(o.key, Permission.VIEW_CHANNEL, 'inherit')}
                  />
                }
              />
            ))}
            <AddRow disabled={!canView} onPress={() => setSheet({ page: 'add', mode: 'access' })} />
          </Section>
        )}

        <Section title={t('channelSettings.overwrites.advanced')}>
          {ordered.map((o) => (
            <TargetRow
              key={o.key}
              option={o}
              onPress={() => setSheet({ page: 'target', key: o.key })}
              trailing={
                <>
                  {isDirty(o.key) && <View style={styles.dirtyDot} />}
                  <Icon name="chevronRight" size={16} color={colors.faint} />
                </>
              }
            />
          ))}
          <AddRow onPress={() => setSheet({ page: 'add', mode: 'rule' })} />
        </Section>

        {saveError && <ErrorText>{saveError}</ErrorText>}
        {dirty.length > 0 && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar
        visible={dirty.length > 0}
        busy={busy}
        onSave={() => void save()}
        onReset={() => {
          setSaveError(null);
          setDrafts({});
        }}
      />

      <Sheet visible={sheet !== null} onClose={() => setSheet(null)}>
        {sheet?.page === 'add' && <AddTarget options={pickable} onPick={(key) => pick(key, sheet.mode)} />}
        {active && (
          <>
            <SheetHeader
              leading={<TargetIcon option={active} />}
              title={active.label}
              subtitle={active.lockedReason ?? subtitle}
            />
            {active.key !== everyoneKey && (
              <RemoveRule
                bits={bitsOf(saved.get(active.key))}
                viewerPermissions={viewerPermissions}
                lockedReason={active.lockedReason}
                onRemove={() => removeTarget(active.key)}
              />
            )}
            <SheetScroll>
              {channelPermissionGroups.map((group) => (
                <View key={group.key}>
                  <Text style={styles.groupTitle}>{upper(t(`permissions.groups.${group.key}`))}</Text>
                  <SheetGroup>
                    {group.names.map((permission, index) => {
                      const bit = Permission[permission];
                      const value = stateOf(current(active.key), bit);
                      const fromParent =
                        category && value === 'inherit' ? stateOf(inheritedFrom.get(active.key) ?? { allow: 0n, deny: 0n }, bit) : 'inherit';
                      return (
                        <TriStateRow
                          key={permission}
                          first={index === 0}
                          label={t(`permissions.${permission}.label`)}
                          hint={t(`permissions.${permission}.hint`)}
                          inherited={fromParent === 'inherit' ? null : t(`channelSettings.overwrites.fromCategory.${fromParent}`)}
                          value={value}
                          disabledReason={active.lockedReason ?? (hasPermission(viewerPermissions, bit) ? null : missingBit)}
                          onChange={(state) => setBit(active.key, bit, state)}
                        />
                      );
                    })}
                  </SheetGroup>
                </View>
              ))}
            </SheetScroll>
          </>
        )}
      </Sheet>
    </>
  );
}

function TargetIcon({ option }: { option: Pick<TargetOption, 'user' | 'color'> }) {
  const styles = useStyles();
  return <View style={styles.targetIcon}>{option.user ? <Avatar user={option.user} size={28} /> : <RoleDot color={option.color ?? null} />}</View>;
}

function TargetRow({ option, trailing, onPress }: { option: TargetOption; trailing: ReactNode; onPress?: () => void }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const body = (
    <>
      <TargetIcon option={option} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={settingsStyles.rowText}>
          {option.label}
        </Text>
        {option.detail && (
          <Text numberOfLines={1} style={settingsStyles.rowSub}>
            {option.detail}
          </Text>
        )}
      </View>
      {trailing}
    </>
  );
  if (!onPress) return <View style={settingsStyles.row}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }]}>
      {body}
    </Pressable>
  );
}

function AddRow({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  const colors = useColors();
  const settingsStyles = useSettingsStyles();
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }, disabled && { opacity: 0.5 }]}
    >
      <View style={styles.targetIcon}>
        <Icon name="plus" size={20} color={colors.accent} />
      </View>
      <Text style={[settingsStyles.rowText, { color: colors.accent }]}>{t('channelSettings.overwrites.add')}</Text>
    </Pressable>
  );
}

function AddTarget({ options, onPick }: { options: TargetOption[]; onPick: (key: TargetKey) => void }) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const matches = options.filter((o) => !q || `${o.label} ${o.detail ?? ''}`.toLocaleLowerCase(i18n.language).includes(q));
  const groups = [
    { label: t('channelSettings.overwrites.rolesGroup'), items: matches.filter((o) => o.key.startsWith('role:')) },
    { label: t('channelSettings.overwrites.membersGroup'), items: matches.filter((o) => o.key.startsWith('user:')).slice(0, 50) },
  ].filter((g) => g.items.length > 0);
  return (
    <>
      <SheetHeader title={t('channelSettings.overwrites.add')} />
      <View style={styles.searchWrap}>
        <Icon name="search" size={18} color={colors.faint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('channelSettings.overwrites.search')}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          accessibilityLabel={t('channelSettings.overwrites.search')}
          autoCorrect={false}
          autoCapitalize="none"
          style={styles.search}
        />
      </View>
      <SheetScroll>
        {groups.length === 0 && <Text style={styles.noResults}>{t('channelSettings.overwrites.noResults')}</Text>}
        {groups.map((group) => (
          <View key={group.label}>
            <Text style={styles.groupTitle}>{upper(group.label)}</Text>
            <SheetGroup>
              {group.items.map((o) => (
                <Pressable
                  key={o.key}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: o.lockedReason !== null }}
                  accessibilityHint={o.lockedReason ?? undefined}
                  disabled={o.lockedReason !== null}
                  onPress={() => onPick(o.key)}
                  style={({ pressed }) => [settingsStyles.row, pressed && { backgroundColor: colors.hover }, o.lockedReason !== null && { opacity: 0.5 }]}
                >
                  <TargetIcon option={o} />
                  <Text numberOfLines={1} style={[settingsStyles.rowText, { flexShrink: 1 }]}>
                    {o.label}
                  </Text>
                  {o.detail && (
                    <Text numberOfLines={1} style={[settingsStyles.rowSub, { flexShrink: 1 }]}>
                      {o.detail}
                    </Text>
                  )}
                </Pressable>
              ))}
            </SheetGroup>
          </View>
        ))}
      </SheetScroll>
    </>
  );
}

function RemoveRule({ bits, viewerPermissions, lockedReason, onRemove }: { bits: Bits; viewerPermissions: bigint; lockedReason: string | null; onRemove: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  // Deleting a rule changes every bit it sets, so the viewer must hold all of them.
  const reason = lockedReason ?? (((bits.allow | bits.deny) & ~viewerPermissions) !== 0n ? t('channelSettings.overwrites.removeLocked') : null);
  return (
    <View style={styles.remove}>
      <Button title={t('channelSettings.overwrites.remove')} variant="danger" disabled={reason !== null} onPress={onRemove} />
      {reason && reason !== lockedReason && <Text style={styles.removeReason}>{reason}</Text>}
    </View>
  );
}

function TriStateRow({
  label,
  hint,
  inherited,
  value,
  disabledReason,
  first,
  onChange,
}: {
  label: string;
  hint: string;
  inherited: string | null;
  value: TriState;
  disabledReason: string | null;
  first: boolean;
  onChange: (value: TriState) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const settingsStyles = useSettingsStyles();
  const { t } = useTranslation();
  const disabled = disabledReason !== null;
  return (
    <View style={[styles.permRow, !first && styles.permDivider]}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={settingsStyles.rowText}>{label}</Text>
        <Text style={settingsStyles.rowSub}>{hint}</Text>
        {inherited && <Text style={styles.inherited}>{inherited}</Text>}
      </View>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segments, disabled && { opacity: 0.5 }]}>
        {states.map((state, index) => {
          const checked = value === state;
          return (
            <Pressable
              key={state}
              accessibilityRole="radio"
              accessibilityLabel={t(`channelSettings.overwrites.${state}`)}
              accessibilityState={{ checked, disabled }}
              accessibilityHint={disabledReason ?? undefined}
              hitSlop={{ top: 6, bottom: 6 }}
              onPress={() => (disabled ? Alert.alert(label, disabledReason) : onChange(state))}
              style={[styles.segment, index > 0 && styles.segmentDivider, checked && { backgroundColor: stateTone(colors, state) }]}
            >
              <Icon
                name={stateIcons[state]}
                size={state === 'allow' ? 16 : 18}
                color={checked ? (state === 'inherit' ? colors.text : colors.accentFg) : colors.faint}
              />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  loadError: { alignItems: 'center', gap: space.md, paddingVertical: space.xl },
  note: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  noteText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  empty: { color: colors.faint, fontSize: font.sm, fontFamily: fonts.regular, paddingHorizontal: space.lg, paddingTop: space.md },
  targetIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  dirtyDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  groupTitle: {
    color: colors.faint,
    fontSize: font.xs,
    fontFamily: fonts.bold,
    letterSpacing: 0.5,
    paddingHorizontal: space.lg + space.xs,
    paddingTop: space.lg,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: space.lg,
    marginBottom: space.xs,
    paddingHorizontal: space.md,
    minHeight: 44,
    borderRadius: radius.lg,
    backgroundColor: colors.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
  search: { flex: 1, color: colors.text, fontSize: font.base, fontFamily: fonts.regular, paddingVertical: space.sm },
  noResults: { color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, padding: space.lg },
  remove: { paddingHorizontal: space.lg, paddingBottom: space.xs, gap: space.xs },
  removeReason: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular },
  permRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  permDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  inherited: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.medium },
  segments: { flexDirection: 'row', borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  segment: { width: 40, height: 36, alignItems: 'center', justifyContent: 'center' },
  segmentDivider: { borderLeftWidth: 1, borderLeftColor: colors.border },
}));

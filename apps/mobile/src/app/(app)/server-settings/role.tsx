import { ALL_PERMISSIONS, createRoleSchema, hasPermission, Permission, ROLE_ICON_MAX_BYTES, roleColorSchema, type Role, type RoleResponse, type ServerDetail } from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../../dialog';
import { api, errorText, fileForm, upload, useCurrentUser } from '../../../api';
import { ColorSwatches } from '../../../components/ColorSwatches';
import { LinkRow, Section, SettingsScreen } from '../../../components/SettingsList';
import { Button, EmptyState, ErrorText, Field, Icon, RoleIconView, ToggleRow, launchImageLibrary } from '../../../components/ui';
import { issueMessage } from '../../../i18n';
import { permissionGroups } from '../../../permissions';
import { RoleDot, saveBarSpace, SaveBar, setRoles, SettingsGate } from '../../../serverSettings';
import { hierarchy, useMembers } from '../../../servers';
import { font, fonts, makeStyles, radius, space, useColors } from '../../../theme';

function RoleEditor({ server, role }: { server: ServerDetail; role: Role }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const me = useCurrentUser();
  const members = useMembers(server.id).data;
  const editable = role.isDefault || hierarchy(server, members, me.id).outranksRole(role);
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState(role.color);
  const [hex, setHex] = useState(role.color ?? '');
  const [hoist, setHoist] = useState(role.hoist);
  const [mentionable, setMentionable] = useState(role.mentionable);
  const [greeter, setGreeter] = useState(role.greeter);
  const [color2, setColor2] = useState(role.color2);
  const [iconEmoji, setIconEmoji] = useState(role.iconEmoji ?? '');
  const [iconBusy, setIconBusy] = useState(false);
  const [permissions, setPermissions] = useState(BigInt(role.permissions));
  const [errors, setErrors] = useState<{ name?: string; hex?: string; form?: string }>({});
  const [saving, setSaving] = useState(false);
  const viewerPermissions = BigInt(server.permissions);

  const body: Partial<Pick<Role, 'name' | 'color' | 'color2' | 'iconEmoji' | 'hoist' | 'mentionable' | 'greeter' | 'permissions'>> = {};
  if (!role.isDefault) {
    if (name.trim() !== role.name) body.name = name;
    if (color !== role.color) body.color = color;
    if ((color ? color2 : null) !== role.color2) body.color2 = color ? color2 : null;
    if ((iconEmoji.trim() || null) !== role.iconEmoji) body.iconEmoji = iconEmoji.trim() || null;
    if (hoist !== role.hoist) body.hoist = hoist;
    if (mentionable !== role.mentionable) body.mentionable = mentionable;
    if (greeter !== role.greeter) body.greeter = greeter;
  }
  if (permissions.toString() !== role.permissions) body.permissions = permissions.toString();
  const dirty = Object.keys(body).length > 0;

  const pickColor = (next: string | null) => {
    setColor(next);
    setHex(next ?? '');
    setErrors((e) => ({ ...e, hex: undefined }));
  };

  const typeHex = (text: string) => {
    const value = text.startsWith('#') || text === '' ? text : `#${text}`;
    setHex(value);
    const parsed = roleColorSchema.safeParse(value || null);
    setErrors((e) => ({ ...e, hex: parsed.success || value.length < 7 ? undefined : issueMessage(parsed.error.issues[0]?.message ?? '') }));
    if (parsed.success) setColor(parsed.data);
  };

  const reset = () => {
    setName(role.name);
    setColor(role.color);
    setHex(role.color ?? '');
    setHoist(role.hoist);
    setMentionable(role.mentionable);
    setGreeter(role.greeter);
    setColor2(role.color2);
    setIconEmoji(role.iconEmoji ?? '');
    setPermissions(BigInt(role.permissions));
    setErrors({});
  };

  // An uploaded image replaces the emoji; it saves right away, apart from the form.
  const pickIcon = async () => {
    const result = await launchImageLibrary({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.9 });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    if (asset.fileSize && asset.fileSize > ROLE_ICON_MAX_BYTES) return Alert.alert(t('serverAdmin.roleLooks.icon'), t('serverAdmin.roleLooks.tooLarge'));
    setIconBusy(true);
    try {
      const { role: updated } = await upload<RoleResponse>(
        `/api/servers/${server.id}/roles/${role.id}/icon`,
        fileForm('icon', { uri: asset.uri, name: asset.fileName ?? 'icon.png', type: asset.mimeType ?? 'image/png' }),
        'PUT',
      );
      setRoles(server.id, (roles) => roles.map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      Alert.alert(t('serverAdmin.roleLooks.icon'), errorText(err));
    } finally {
      setIconBusy(false);
    }
  };
  const removeIcon = () =>
    api<RoleResponse>(`/api/servers/${server.id}/roles/${role.id}/icon`, { method: 'DELETE' }).then(
      ({ role: updated }) => setRoles(server.id, (roles) => roles.map((r) => (r.id === updated.id ? updated : r))),
      (err: unknown) => Alert.alert(t('serverAdmin.roleLooks.icon'), errorText(err)),
    );

  const save = async () => {
    if (body.name !== undefined) {
      const parsed = createRoleSchema.shape.name.safeParse(body.name);
      if (!parsed.success) return setErrors({ name: issueMessage(parsed.error.issues[0]?.message ?? '') });
      body.name = parsed.data;
    }
    setErrors({});
    setSaving(true);
    try {
      const { role: updated } = await api<RoleResponse>(`/api/servers/${server.id}/roles/${role.id}`, { method: 'PATCH', body });
      setRoles(server.id, (roles) => roles.map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      setErrors({ form: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  const remove = () =>
    Alert.alert(t('serverSettings.role.delete'), t('serverSettings.role.deleteMessage', { name: role.name }), [
      { text: t('actions.cancel'), style: 'cancel' },
      {
        text: t('actions.delete'),
        style: 'destructive',
        onPress: () =>
          api<void>(`/api/servers/${server.id}/roles/${role.id}`, { method: 'DELETE' }).then(
            () => {
              router.back();
              setRoles(server.id, (roles) => roles.filter((r) => r.id !== role.id));
            },
            (err: unknown) => Alert.alert(t('serverSettings.role.delete'), errorText(err)),
          ),
      },
    ]);

  const toggle = (bit: bigint, on: boolean) => setPermissions((current) => (on ? current | bit : current & ~bit & ALL_PERMISSIONS));
  const notes = [
    role.isDefault && t('serverSettings.role.everyoneHint'),
    !editable && t('serverSettings.role.locked'),
    role.botId && t('serverSettings.botRole'),
  ].filter((note): note is string => !!note);
  const title = role.isDefault ? t('serverSettings.role.everyone') : role.name;

  return (
    <View style={{ flex: 1 }}>
      <SettingsScreen title={title} subtitle={server.name}>
        <View style={styles.hero}>
          <RoleDot color={role.isDefault ? null : color} size={20} />
          <Text numberOfLines={2} style={styles.heroName}>
            {role.isDefault ? title : name.trim() || role.name}
          </Text>
        </View>
        {notes.map((note) => (
          <View key={note} style={styles.note}>
            <Icon name="info" size={16} color={colors.muted} />
            <Text style={styles.noteText}>{note}</Text>
          </View>
        ))}

        {!role.isDefault && (
          <View pointerEvents={editable ? 'auto' : 'none'} style={[{ gap: space.xl }, !editable && styles.locked]}>
            <Field label={t('serverSettings.role.name')} value={name} onChangeText={setName} maxLength={64} autoComplete="off" error={errors.name} />
            <Section title={t('serverSettings.role.color')} radio>
              <View style={styles.swatches}>
                <ColorSwatches value={color} onChange={pickColor} />
              </View>
              <View style={styles.custom}>
                <Field
                  label={t('serverSettings.role.customColor')}
                  value={hex}
                  onChangeText={typeHex}
                  placeholder="#7d8894"
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={7}
                  error={errors.hex}
                />
                <Text style={styles.hint}>{t('serverSettings.customColorHint')}</Text>
              </View>
            </Section>
            {color && (
              <Section title={t('serverAdmin.roleLooks.gradient')} hint={t('serverAdmin.roleLooks.gradientHint')} radio>
                <ToggleRow
                  label={t('serverAdmin.roleLooks.gradient')}
                  value={color2 !== null}
                  onChange={(on) => setColor2(on ? (color === '#b0699f' ? '#4a86c5' : '#b0699f') : null)}
                />
                {color2 !== null && (
                  <View style={styles.swatches}>
                    <ColorSwatches value={color2} onChange={(next) => setColor2(next ?? null)} />
                  </View>
                )}
              </Section>
            )}
            <Section title={t('serverAdmin.roleLooks.icon')} hint={t('serverAdmin.roleLooks.iconHint')}>
              <View style={styles.custom}>
                {role.iconUrl ? (
                  <View style={styles.iconRow}>
                    <RoleIconView icon={{ name: role.name, iconUrl: role.iconUrl, iconEmoji: null }} size={28} />
                    <Button title={t('serverAdmin.roleLooks.removeImage')} variant="secondary" onPress={() => void removeIcon()} />
                  </View>
                ) : (
                  <View style={styles.iconRow}>
                    <View style={{ width: 80 }}>
                      <Field label={t('serverAdmin.roleLooks.emoji')} value={iconEmoji} onChangeText={setIconEmoji} maxLength={16} />
                    </View>
                    <Button title={t('serverAdmin.roleLooks.uploadImage')} variant="secondary" busy={iconBusy} onPress={() => void pickIcon()} />
                  </View>
                )}
              </View>
            </Section>
            <Section>
              <ToggleRow label={t('serverSettings.role.hoist')} hint={t('serverSettings.role.hoistHint')} value={hoist} onChange={setHoist} />
              <ToggleRow
                label={t('serverSettings.role.mentionable')}
                hint={t('serverSettings.role.mentionableHint')}
                value={mentionable}
                onChange={setMentionable}
              />
              <ToggleRow label={t('rituals.roles.greeter')} hint={t('rituals.roles.greeterHint')} value={greeter} onChange={setGreeter} />
            </Section>
          </View>
        )}

        {permissionGroups.map((group) => (
          <Section key={group.key} title={t(`permissions.groups.${group.key}`)}>
            {group.names.map((permission) => {
              const bit = Permission[permission];
              const on = hasPermission(permissions, bit);
              // Nobody can grant a permission they don't hold themselves; they can still take it away.
              const locked = !editable || (!hasPermission(viewerPermissions, bit) && !on);
              return (
                <View key={permission} pointerEvents={locked ? 'none' : 'auto'} style={locked && styles.locked}>
                  <ToggleRow
                    label={t(`permissions.${permission}.label`)}
                    hint={t(`permissions.${permission}.hint`)}
                    value={on}
                    onChange={(next) => toggle(bit, next)}
                  />
                </View>
              );
            })}
          </Section>
        ))}

        {errors.form && <ErrorText>{errors.form}</ErrorText>}
        {editable && !role.isDefault && !role.botId && (
          <Section>
            <LinkRow icon="trash" label={t('serverSettings.role.delete')} danger onPress={remove} />
          </Section>
        )}
        {dirty && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar visible={dirty && editable} busy={saving} onSave={() => void save()} onReset={reset} />
    </View>
  );
}

function RolePage({ server }: { server: ServerDetail }) {
  const { t } = useTranslation();
  const { roleId } = useLocalSearchParams<{ roleId: string }>();
  const role = server.roles.find((r) => r.id === roleId);
  if (!role) {
    return (
      <SettingsScreen title={t('serverSettings.roles')} subtitle={server.name}>
        <EmptyState title={t('serverSettings.role.pick')} />
      </SettingsScreen>
    );
  }
  return <RoleEditor key={role.id} server={server} role={role} />;
}

export default function ServerRole() {
  const { t } = useTranslation();
  return (
    <SettingsGate section="roles" title={t('serverSettings.roles')}>
      {(server) => <RolePage server={server} />}
    </SettingsGate>
  );
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  hero: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.xs },
  heroName: { flex: 1, color: colors.text, fontSize: font.xl, fontFamily: fonts.bold },
  note: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    marginTop: -space.md,
  },
  noteText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular, lineHeight: 19 },
  locked: { opacity: 0.45 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, padding: space.lg },
  custom: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.xs },
  iconRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space.md, paddingTop: space.md },
  hint: { color: colors.faint, fontSize: font.xs, fontFamily: fonts.regular, lineHeight: 16 },
}));

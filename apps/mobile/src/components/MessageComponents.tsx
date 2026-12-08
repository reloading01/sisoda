import {
  isTextChannelType,
  type ButtonStyle,
  type CreateInteractionInput,
  type InteractionResponse,
  type ModalInputField,
  type MessageButton,
  type PublicUser,
} from '@sisoda/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../dialog';
import { api, errorText } from '../api';
import { isStored, showInteractionModal, useInteractionModal, type ChatMessage, type OpenInteractionModal } from '../chat';
import { requestErrors, type FieldErrors } from '../forms';
import { useServer } from '../servers';
import { font, fonts, makeStyles, radius, space, useColors, type Palette } from '../theme';
import { Markdown } from './Markdown';
import { Avatar, Button, ErrorText, Field, Icon, openWeb, Sheet, SheetHeader } from './ui';

const buttonColors = (colors: Palette): Record<ButtonStyle, { background: string; text: string; border?: string }> => ({
  primary: { background: colors.accent, text: colors.accentFg },
  secondary: { background: colors.raised, text: colors.text, border: colors.border },
  success: { background: colors.success, text: colors.accentFg },
  danger: { background: colors.danger, text: colors.accentFg },
  link: { background: colors.raised, text: colors.text, border: colors.border },
});

interface SelectOption {
  value: string;
  label: string;
  description?: string | undefined;
}

const noUsers = new Map<string, PublicUser>();

// A select menu of either kind, with the options it offers.
interface PickerSelect {
  customId: string;
  placeholder?: string | undefined;
  minValues: number;
  maxValues: number;
  disabled: boolean;
  options: SelectOption[];
}

function ComponentButton({ button, busy, disabled, onPress }: { button: MessageButton; busy: boolean; disabled: boolean; onPress: () => void }) {
  const styles = useStyles();
  const palette = buttonColors(useColors())[button.style];
  return (
    <Pressable
      accessibilityRole={button.style === 'link' ? 'link' : 'button'}
      accessibilityLabel={button.label ?? button.emoji}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: palette.background },
        palette.border !== undefined && { borderWidth: 1, borderColor: palette.border },
        pressed && { opacity: 0.8 },
        disabled && { opacity: 0.6 },
      ]}
    >
      {busy && <ActivityIndicator size="small" color={palette.text} />}
      {button.emoji && <Text style={styles.buttonEmoji}>{button.emoji}</Text>}
      {button.label && (
        <Text numberOfLines={1} style={[styles.buttonText, { color: palette.text }]}>
          {button.label}
        </Text>
      )}
      {button.style === 'link' && <Icon name="external" size={14} color={palette.text} />}
    </Pressable>
  );
}

function SelectSheet({ select, onSubmit, onClose }: { select: PickerSelect; onSubmit: (values: string[]) => void; onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string[]>([]);
  const single = select.maxValues <= 1;
  const max = Math.min(select.maxValues, select.options.length);
  const valid = chosen.length >= select.minValues && chosen.length <= max;
  return (
    <Sheet visible onClose={onClose}>
      <SheetHeader
        title={select.placeholder ?? t('chatExtras.components.choose')}
        subtitle={single ? undefined : t('chatExtras.components.pickBetween', { min: select.minValues, max })}
      />
      <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={styles.options}>
        {select.options.map((option) => {
          const on = chosen.includes(option.value);
          return (
            <Pressable
              key={option.value}
              accessibilityRole={single ? 'button' : 'checkbox'}
              accessibilityState={single ? undefined : { checked: on, disabled: !on && chosen.length >= max }}
              disabled={!single && !on && chosen.length >= max}
              onPress={() =>
                single ? onSubmit([option.value]) : setChosen((current) => (on ? current.filter((v) => v !== option.value) : [...current, option.value]))
              }
              style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.hover }, !single && !on && chosen.length >= max && { opacity: 0.5 }]}
            >
              {!single && <View style={[styles.check, on && styles.checkOn]}>{on && <Icon name="check" size={12} color={colors.accentFg} />}</View>}
              <View style={styles.optionText}>
                <Text numberOfLines={1} style={styles.optionLabel}>
                  {option.label}
                </Text>
                {option.description && (
                  <Text numberOfLines={2} style={styles.optionHint}>
                    {option.description}
                  </Text>
                )}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
      {!single && (
        <View style={styles.sheetActions}>
          <Button title={t('chatExtras.components.confirm')} disabled={!valid} onPress={() => onSubmit(chosen)} />
        </View>
      )}
    </Sheet>
  );
}

// Buttons and select menus a bot attached; using one starts a component interaction for that bot.
export function MessageComponents({
  message,
  serverId,
  users,
  nameOf,
}: {
  message: ChatMessage;
  serverId: string | null;
  users: Map<string, PublicUser>;
  nameOf: (user: PublicUser) => string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const server = useServer(message.components.length > 0 ? serverId : null).data;
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<PickerSelect | null>(null);
  if (message.components.length === 0) return null;
  const usable = isStored(message);

  const click = (customId: string, values?: string[]) => {
    setBusy(customId);
    const body: CreateInteractionInput = { type: 'component', messageId: message.id, customId, ...(values && { values }) };
    api<InteractionResponse>(`/api/channels/${message.channelId}/interactions`, { method: 'POST', body })
      .catch((err: unknown) => Alert.alert(t('chatExtras.components.failed'), errorText(err)))
      .finally(() => setBusy(null));
  };

  const entityOptions = {
    userSelect: () =>
      [...users.values()].map((user) => ({ value: user.id, label: nameOf(user) })).sort((a, b) => a.label.localeCompare(b.label, 'tr')),
    roleSelect: () => (server?.roles ?? []).map((r) => ({ value: r.id, label: r.isDefault ? '@everyone' : r.name })),
    channelSelect: () => (server?.channels ?? []).map((c) => ({ value: c.id, label: isTextChannelType(c.type) ? `#${c.name}` : c.name })),
    mentionableSelect: () => [...entityOptions.userSelect(), ...entityOptions.roleSelect()],
  };

  const renderSelect = (select: PickerSelect) => {
    const disabled = select.disabled || !usable || busy === select.customId;
    return (
      <Pressable
        key={select.customId}
        accessibilityRole="button"
        accessibilityState={{ disabled, busy: busy === select.customId }}
        disabled={disabled}
        onPress={() => setOpen(select)}
        style={({ pressed }) => [styles.select, pressed && { borderColor: colors.muted }, disabled && { opacity: 0.6 }]}
      >
        <Text numberOfLines={1} style={styles.selectText}>
          {select.placeholder ?? t('chatExtras.components.choose')}
        </Text>
        {busy === select.customId ? <ActivityIndicator size="small" color={colors.muted} /> : <Icon name="chevronDown" size={16} color={colors.muted} />}
      </Pressable>
    );
  };

  return (
    <View style={styles.rows}>
      {message.components.map((row, i) => (
        <View key={i} style={styles.row}>
          {row.components.map((component, j) => {
            if (component.type === 'select') return renderSelect(component);
            if (component.type !== 'button') return renderSelect({ ...component, options: entityOptions[component.type]() });
            if (component.style === 'link') {
              const url = component.url;
              return (
                <ComponentButton key={j} button={component} busy={false} disabled={component.disabled || !url} onPress={() => url && void openWeb(url)} />
              );
            }
            const customId = component.customId ?? '';
            return (
              <ComponentButton
                key={customId || j}
                button={component}
                busy={busy === customId}
                disabled={component.disabled || !usable || busy === customId}
                onPress={() => click(customId)}
              />
            );
          })}
        </View>
      ))}
      {open && (
        <SelectSheet
          select={open}
          onClose={() => setOpen(null)}
          onSubmit={(values) => {
            setOpen(null);
            click(open.customId, values);
          }}
        />
      )}
    </View>
  );
}

function InteractionModalSheet({ id, channelId, bot, modal, onClose }: OpenInteractionModal & { onClose: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { t } = useTranslation();
  const inputs = modal.fields.filter((field): field is ModalInputField => field.type !== 'text');
  const [values, setValues] = useState<Record<string, string | string[]>>(() =>
    Object.fromEntries(
      inputs.map((field) =>
        field.type === 'select'
          ? [field.customId, field.options.filter((o) => o.default).map((o) => o.value)]
          : [field.customId, field.value ?? ''],
      ),
    ),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const set = (customId: string, value: string | string[]) => setValues((current) => ({ ...current, [customId]: value }));

  const submit = () => {
    const next: FieldErrors = {};
    for (const field of inputs) {
      const value = values[field.customId];
      if (field.type === 'select') {
        const picked = Array.isArray(value) ? value.length : 0;
        if (picked < Math.max(field.minValues, field.required ? 1 : 0)) next[field.customId] = t('chatExtras.modal.required');
        continue;
      }
      const text = typeof value === 'string' ? value : '';
      if (!text.trim()) {
        if (field.required) next[field.customId] = t('chatExtras.modal.required');
      } else if (field.minLength !== undefined && text.length < field.minLength) {
        next[field.customId] = t('chatExtras.modal.minLength', { count: field.minLength });
      } else if (field.maxLength !== undefined && text.length > field.maxLength) {
        next[field.customId] = t('chatExtras.modal.maxLength', { count: field.maxLength });
      }
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    const body: CreateInteractionInput = { type: 'modalSubmit', interactionId: id, fields: values };
    api<InteractionResponse>(`/api/channels/${channelId}/interactions`, { method: 'POST', body }).then(onClose, (err: unknown) => {
      setErrors(Object.fromEntries(Object.entries(requestErrors(err)).map(([path, message]) => [path.replace(/^fields\./, ''), message])));
      setBusy(false);
    });
  };

  const firstInput = inputs[0]?.customId;
  return (
    <Sheet visible onClose={onClose}>
      <SheetHeader leading={<Avatar user={bot} size={32} ring={colors.surface} />} title={modal.title} subtitle={t('chatExtras.modal.from', { name: bot.username })} />
      <ScrollView style={{ maxHeight: 460 }} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.form}>
        {modal.fields.map((field, i) => {
          if (field.type === 'text') {
            return <Markdown key={`text-${i}`} content={field.content} users={noUsers} />;
          }
          if (field.type === 'select') {
            const picked = (values[field.customId] as string[] | undefined) ?? [];
            const single = field.maxValues <= 1;
            const max = Math.min(field.maxValues, field.options.length);
            return (
              <View key={field.customId} style={styles.modalSelect}>
                <Text style={styles.modalLabel}>{field.label}</Text>
                <View style={styles.modalOptions}>
                  {field.options.map((option) => {
                    const on = picked.includes(option.value);
                    const blocked = !single && !on && picked.length >= max;
                    return (
                      <Pressable
                        key={option.value}
                        accessibilityRole={single ? 'radio' : 'checkbox'}
                        accessibilityState={{ checked: on, disabled: blocked }}
                        disabled={blocked}
                        onPress={() =>
                          set(field.customId, single ? (on ? [] : [option.value]) : on ? picked.filter((v) => v !== option.value) : [...picked, option.value])
                        }
                        style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.hover }, blocked && { opacity: 0.5 }]}
                      >
                        <View style={[styles.check, single && styles.radio, on && styles.checkOn]}>
                          {on && <Icon name="check" size={12} color={colors.accentFg} />}
                        </View>
                        <View style={styles.optionText}>
                          <Text numberOfLines={1} style={styles.optionLabel}>
                            {option.label}
                          </Text>
                          {option.description && (
                            <Text numberOfLines={2} style={styles.optionHint}>
                              {option.description}
                            </Text>
                          )}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
                {errors[field.customId] && <ErrorText>{errors[field.customId]}</ErrorText>}
              </View>
            );
          }
          return (
            <Field
              key={field.customId}
              label={field.label}
              placeholder={field.placeholder}
              maxLength={field.maxLength}
              autoFocus={field.customId === firstInput}
              multiline={field.style === 'paragraph'}
              numberOfLines={field.style === 'paragraph' ? 4 : 1}
              value={(values[field.customId] as string | undefined) ?? ''}
              error={errors[field.customId]}
              onChangeText={(value) => set(field.customId, value)}
            />
          );
        })}
        {errors[''] && <ErrorText>{errors['']}</ErrorText>}
      </ScrollView>
      <View style={styles.sheetActions}>
        <Button title={t('chatExtras.modal.submit')} busy={busy} onPress={submit} />
      </View>
    </Sheet>
  );
}

// Mounted once in the signed-in layout; interaction:modal opens it.
export function InteractionModalHost() {
  const modal = useInteractionModal();
  if (!modal) return null;
  return <InteractionModalSheet key={modal.id} {...modal} onClose={() => showInteractionModal(null)} />;
}

const useStyles = makeStyles((colors) => StyleSheet.create({
  rows: { marginTop: 6, gap: 6, alignItems: 'flex-start' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignSelf: 'stretch' },
  button: {
    minHeight: 40,
    minWidth: 64,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
  },
  buttonEmoji: { fontSize: 16 },
  buttonText: { flexShrink: 1, fontSize: font.sm, fontFamily: fonts.semibold },
  select: {
    flex: 1,
    maxWidth: 340,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.fieldBorder,
    backgroundColor: colors.field,
    paddingHorizontal: space.md,
  },
  selectText: { flex: 1, color: colors.muted, fontSize: font.sm, fontFamily: fonts.regular },
  options: { paddingHorizontal: space.sm, paddingBottom: space.xs },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 52, paddingHorizontal: space.md, borderRadius: radius.lg },
  optionText: { flex: 1, minWidth: 0 },
  optionLabel: { color: colors.text, fontSize: font.base, fontFamily: fonts.medium },
  optionHint: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.regular },
  check: { width: 20, height: 20, borderRadius: 4, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center' },
  checkOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  radio: { borderRadius: 10 },
  modalSelect: { gap: space.xs },
  modalLabel: { color: colors.muted, fontSize: font.xs, fontFamily: fonts.semibold },
  modalOptions: { borderRadius: radius.lg, backgroundColor: colors.base, paddingVertical: space.xs },
  sheetActions: { paddingHorizontal: space.lg, paddingTop: space.sm },
  form: { paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.sm },
}));

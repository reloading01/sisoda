import {
  AUTOMOD_NOTICE_MAX,
  automodRuleSchema,
  automodRuleTypes,
  type AutoModRule,
  type AutoModRuleInput,
  type AutoModRuleResponse,
  type AutoModRuleType,
  type ServerDetail,
} from '@sisoda/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { api, ApiError, errorText, queryClient } from '../../../api';
import { LinkRow, Section, SettingsScreen } from '../../../components/SettingsList';
import { EmptyState, ErrorText, Field, ListSkeleton, Sheet, SheetGroup, SheetHeader, SheetItem, SheetScroll, ToggleRow } from '../../../components/ui';
import type { FieldErrors } from '../../../forms';
import { issueMessage } from '../../../i18n';
import { byRoleRank, formatRemaining, RoleDot, saveBarSpace, SaveBar, SettingsGate } from '../../../serverSettings';
import { automodKey, confirmAction, attempt, Hint, useMultilineStyle, QueryError, updateList, useAutoModRules } from '../../../serverTools';
import { space, useColors } from '../../../theme';

const timeoutMinutes = [1, 5, 10, 60, 1440, 10080] as const;

// Everything the editor shows, as typed; turned into the API shape on save (web: automod.tsx).
interface Draft {
  type: AutoModRuleType;
  name: string;
  enabled: boolean;
  keywords: string;
  allow: string;
  blockLinks: boolean;
  domains: string;
  blockInvites: boolean;
  maxMentions: string;
  countEveryone: boolean;
  duplicatesOn: boolean;
  duplicatesMax: string;
  duplicatesSeconds: string;
  rateOn: boolean;
  rateMax: string;
  rateSeconds: string;
  block: boolean;
  notice: string;
  alertChannelId: string;
  timeoutOn: boolean;
  timeoutMinutes: string;
  exemptRoleIds: string[];
  exemptChannelIds: string[];
}

// Presets: what a new rule of each type starts with.
function presetDraft(type: AutoModRuleType, name: string): Draft {
  return {
    type,
    name,
    enabled: true,
    keywords: '',
    allow: '',
    blockLinks: true,
    domains: '',
    blockInvites: true,
    maxMentions: '5',
    countEveryone: true,
    duplicatesOn: true,
    duplicatesMax: '3',
    duplicatesSeconds: '30',
    rateOn: true,
    rateMax: '8',
    rateSeconds: '10',
    block: true,
    notice: '',
    alertChannelId: '',
    timeoutOn: type === 'SPAM',
    timeoutMinutes: '5',
    exemptRoleIds: [],
    exemptChannelIds: [],
  };
}

function ruleDraft(rule: AutoModRule): Draft {
  const draft: Draft = {
    ...presetDraft(rule.type, rule.name),
    enabled: rule.enabled,
    block: rule.actions.block,
    notice: rule.actions.notice ?? '',
    alertChannelId: rule.actions.alertChannelId ?? '',
    timeoutOn: rule.actions.timeoutMinutes !== null,
    timeoutMinutes: String(rule.actions.timeoutMinutes ?? 5),
    exemptRoleIds: rule.exemptRoleIds,
    exemptChannelIds: rule.exemptChannelIds,
  };
  switch (rule.type) {
    case 'KEYWORD':
      return { ...draft, keywords: rule.config.keywords.join('\n'), allow: rule.config.allow.join('\n') };
    case 'LINK':
      return { ...draft, blockLinks: rule.config.blockLinks, blockInvites: rule.config.blockInvites, domains: rule.config.allowedDomains.join('\n') };
    case 'MENTION_SPAM':
      return { ...draft, maxMentions: String(rule.config.maxMentions), countEveryone: rule.config.countEveryone };
    case 'SPAM': {
      const { duplicates, rate } = rule.config;
      return {
        ...draft,
        duplicatesOn: !!duplicates,
        duplicatesMax: String(duplicates?.max ?? 3),
        duplicatesSeconds: String(duplicates?.seconds ?? 30),
        rateOn: !!rate,
        rateMax: String(rate?.max ?? 8),
        rateSeconds: String(rate?.seconds ?? 10),
      };
    }
  }
}

const list = (text: string) =>
  text
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);

function toInput(d: Draft): AutoModRuleInput {
  const base = {
    name: d.name,
    enabled: d.enabled,
    actions: {
      block: d.block,
      notice: d.block ? d.notice : null,
      alertChannelId: d.alertChannelId || null,
      timeoutMinutes: d.timeoutOn ? Number(d.timeoutMinutes) : null,
    },
    exemptRoleIds: d.exemptRoleIds,
    exemptChannelIds: d.exemptChannelIds,
  };
  switch (d.type) {
    case 'KEYWORD':
      return { ...base, type: d.type, config: { keywords: list(d.keywords), allow: list(d.allow) } };
    case 'LINK':
      return {
        ...base,
        type: d.type,
        config: { blockLinks: d.blockLinks, allowedDomains: d.blockLinks ? list(d.domains) : [], blockInvites: d.blockInvites },
      };
    case 'MENTION_SPAM':
      return { ...base, type: d.type, config: { maxMentions: Number(d.maxMentions), countEveryone: d.countEveryone } };
    case 'SPAM':
      return {
        ...base,
        type: d.type,
        config: {
          duplicates: d.duplicatesOn ? { max: Number(d.duplicatesMax), seconds: Number(d.duplicatesSeconds) } : null,
          rate: d.rateOn ? { max: Number(d.rateMax), seconds: Number(d.rateSeconds) } : null,
        },
      };
  }
}

// Errors are keyed like "config.keywords" (list item indexes dropped), from the API and from zod alike.
const fieldKey = (path: string) => {
  const parts = path.split('.');
  return parts.slice(0, parts[0] === 'config' || parts[0] === 'actions' ? 2 : 1).join('.');
};

function toFieldErrors(entries: [string, string][]): FieldErrors {
  const fields: FieldErrors = {};
  for (const [path, message] of entries) fields[fieldKey(path)] ??= issueMessage(message);
  return fields;
}

// Keys the form shows next to a field; anything else is shown above the save bar.
const shown = new Set([
  'name',
  'config',
  'config.keywords',
  'config.allow',
  'config.allowedDomains',
  'config.maxMentions',
  'config.duplicates',
  'config.rate',
  'actions',
  'actions.notice',
  'actions.alertChannelId',
  'actions.timeoutMinutes',
]);

type Picker = 'alert' | 'timeout' | 'roles' | 'channels' | null;

function Editor({ server, rule, type }: { server: ServerDetail; rule: AutoModRule | null; type: AutoModRuleType }) {
  const colors = useColors();
  const multilineStyle = useMultilineStyle();
  const { t } = useTranslation();
  const [initial] = useState(() => (rule ? ruleDraft(rule) : presetDraft(type, t(`serverTools.automod.types.${type}`))));
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<Picker>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  const edit = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const toggleIn = (key: 'exemptRoleIds' | 'exemptChannelIds', id: string) =>
    edit(key, draft[key].includes(id) ? draft[key].filter((x) => x !== id) : [...draft[key], id]);

  const save = async () => {
    const parsed = automodRuleSchema.safeParse(toInput(draft));
    if (!parsed.success) return setErrors(toFieldErrors(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
    setErrors({});
    setBusy(true);
    try {
      await (rule
        ? api<AutoModRuleResponse>(`/api/servers/${server.id}/automod/rules/${rule.id}`, { method: 'PUT', body: parsed.data })
        : api<AutoModRuleResponse>(`/api/servers/${server.id}/automod/rules`, { method: 'POST', body: parsed.data }));
      await queryClient.invalidateQueries({ queryKey: automodKey(server.id) });
      router.back();
    } catch (err) {
      setErrors(err instanceof ApiError && err.fields ? toFieldErrors(Object.entries(err.fields)) : { '': errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    if (!rule) return;
    confirmAction(t('serverTools.automod.deleteTitle'), t('serverTools.automod.deleteMessage', { name: rule.name }), t('actions.delete'), () =>
      void attempt(t('serverTools.automod.deleteTitle'), async () => {
        await api<void>(`/api/servers/${server.id}/automod/rules/${rule.id}`, { method: 'DELETE' });
        updateList<AutoModRule>(automodKey(server.id), (rules) => rules.filter((r) => r.id !== rule.id));
        router.back();
      }),
    );
  };

  const textChannels = server.channels.filter((c) => c.type === 'TEXT');
  const roles = server.roles.filter((r) => !r.isDefault).sort(byRoleRank);
  const alertChannel = textChannels.find((c) => c.id === draft.alertChannelId);
  const minutes = Number(draft.timeoutMinutes);
  const durationLabel = (value: number) =>
    (timeoutMinutes as readonly number[]).includes(value) ? t(`userMenu.durations.${value}`) : formatRemaining(value * 60_000);
  const selectedLabel = (count: number) => (count ? t('serverTools.automod.selected', { count }) : t('serverTools.automod.noneSelected'));
  const otherError = errors[''] ?? Object.entries(errors).find(([key]) => !shown.has(key))?.[1];

  return (
    <View style={{ flex: 1 }}>
      <SettingsScreen title={rule ? t('serverTools.automod.editRule') : t('serverTools.automod.newRule')} subtitle={t(`serverTools.automod.types.${type}`)}>
        <Hint>{t(`serverTools.automod.typeHints.${type}`)}</Hint>
        <View style={styles.block}>
          <Field label={t('serverTools.automod.name')} value={draft.name} onChangeText={(v) => edit('name', v)} maxLength={64} error={errors.name} />
          <Section>
            <ToggleRow label={t('serverTools.automod.enabled')} value={draft.enabled} onChange={(v) => edit('enabled', v)} />
          </Section>
        </View>

        {type === 'KEYWORD' && (
          <View style={styles.block}>
            <View style={styles.field}>
              <Field
                label={t('serverTools.automod.keywords')}
                value={draft.keywords}
                onChangeText={(v) => edit('keywords', v)}
                multiline
                autoCapitalize="none"
                style={[multilineStyle, { minHeight: 140 }, errors['config.keywords'] !== undefined && { borderColor: colors.danger }]}
                error={errors['config.keywords']}
              />
              <Hint>{t('serverTools.automod.keywordsHint')}</Hint>
            </View>
            <View style={styles.field}>
              <Field
                label={t('serverTools.automod.allow')}
                value={draft.allow}
                onChangeText={(v) => edit('allow', v)}
                multiline
                autoCapitalize="none"
                style={[multilineStyle, errors['config.allow'] !== undefined && { borderColor: colors.danger }]}
                error={errors['config.allow']}
              />
              <Hint>{t('serverTools.automod.allowHint')}</Hint>
            </View>
          </View>
        )}

        {type === 'LINK' && (
          <View style={styles.block}>
            <Section title={t('serverTools.automod.conditions')}>
              <ToggleRow
                label={t('serverTools.automod.blockLinks')}
                hint={t('serverTools.automod.blockLinksHint')}
                value={draft.blockLinks}
                onChange={(v) => edit('blockLinks', v)}
              />
              <ToggleRow
                label={t('serverTools.automod.blockInvites')}
                hint={t('serverTools.automod.blockInvitesHint')}
                value={draft.blockInvites}
                onChange={(v) => edit('blockInvites', v)}
              />
            </Section>
            {draft.blockLinks && (
              <View style={styles.field}>
                <Field
                  label={t('serverTools.automod.domains')}
                  value={draft.domains}
                  onChangeText={(v) => edit('domains', v)}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  placeholder="ornek.com"
                  style={[multilineStyle, errors['config.allowedDomains'] !== undefined && { borderColor: colors.danger }]}
                  error={errors['config.allowedDomains']}
                />
                <Hint>{t('serverTools.automod.domainsHint')}</Hint>
              </View>
            )}
          </View>
        )}

        {type === 'MENTION_SPAM' && (
          <View style={styles.block}>
            <View style={styles.field}>
              <Field
                label={t('serverTools.automod.maxMentions')}
                value={draft.maxMentions}
                onChangeText={(v) => edit('maxMentions', v)}
                keyboardType="number-pad"
                maxLength={2}
                error={errors['config.maxMentions']}
              />
              <Hint>{t('serverTools.automod.maxMentionsHint')}</Hint>
            </View>
            <Section>
              <ToggleRow label={t('serverTools.automod.countEveryone')} value={draft.countEveryone} onChange={(v) => edit('countEveryone', v)} />
            </Section>
          </View>
        )}

        {type === 'SPAM' && (
          <Section title={t('serverTools.automod.conditions')}>
            <ToggleRow
              label={t('serverTools.automod.duplicates')}
              hint={t('serverTools.automod.duplicatesHint')}
              value={draft.duplicatesOn}
              onChange={(v) => edit('duplicatesOn', v)}
            />
            {draft.duplicatesOn && (
              <View style={styles.pair}>
                <View style={styles.pairItem}>
                  <Field label={t('serverTools.automod.times')} value={draft.duplicatesMax} onChangeText={(v) => edit('duplicatesMax', v)} keyboardType="number-pad" maxLength={2} />
                </View>
                <View style={styles.pairItem}>
                  <Field
                    label={t('serverTools.automod.seconds')}
                    value={draft.duplicatesSeconds}
                    onChangeText={(v) => edit('duplicatesSeconds', v)}
                    keyboardType="number-pad"
                    maxLength={4}
                  />
                </View>
              </View>
            )}
            {errors['config.duplicates'] && (
              <View style={styles.inset}>
                <ErrorText>{errors['config.duplicates']}</ErrorText>
              </View>
            )}
            <ToggleRow label={t('serverTools.automod.rate')} hint={t('serverTools.automod.rateHint')} value={draft.rateOn} onChange={(v) => edit('rateOn', v)} />
            {draft.rateOn && (
              <View style={styles.pair}>
                <View style={styles.pairItem}>
                  <Field label={t('serverTools.automod.messages')} value={draft.rateMax} onChangeText={(v) => edit('rateMax', v)} keyboardType="number-pad" maxLength={2} />
                </View>
                <View style={styles.pairItem}>
                  <Field label={t('serverTools.automod.seconds')} value={draft.rateSeconds} onChangeText={(v) => edit('rateSeconds', v)} keyboardType="number-pad" maxLength={3} />
                </View>
              </View>
            )}
            {errors['config.rate'] && (
              <View style={styles.inset}>
                <ErrorText>{errors['config.rate']}</ErrorText>
              </View>
            )}
          </Section>
        )}
        {errors.config && <ErrorText>{errors.config}</ErrorText>}

        <View style={styles.block}>
          <Section title={t('serverTools.automod.actions')}>
            <ToggleRow label={t('serverTools.automod.block')} hint={t('serverTools.automod.blockHint')} value={draft.block} onChange={(v) => edit('block', v)} />
            <ToggleRow label={t('serverTools.automod.timeout')} hint={t('serverTools.automod.timeoutHint')} value={draft.timeoutOn} onChange={(v) => edit('timeoutOn', v)} />
            {draft.timeoutOn && (
              <LinkRow icon="clock" label={t('serverTools.automod.duration')} value={durationLabel(minutes)} onPress={() => setPicker('timeout')} />
            )}
          </Section>
          {draft.block && (
            <View style={styles.field}>
              <Field
                label={t('serverTools.automod.notice')}
                value={draft.notice}
                onChangeText={(v) => edit('notice', v)}
                multiline
                maxLength={AUTOMOD_NOTICE_MAX}
                style={[multilineStyle, { minHeight: 80 }, errors['actions.notice'] !== undefined && { borderColor: colors.danger }]}
                error={errors['actions.notice']}
              />
              <Hint>{t('serverTools.automod.noticeHint')}</Hint>
            </View>
          )}
          <Section hint={t('serverTools.automod.alertChannelHint')}>
            <LinkRow
              icon="bell"
              label={t('serverTools.automod.alertChannel')}
              value={alertChannel ? `#${alertChannel.name}` : t('serverTools.automod.noAlert')}
              onPress={() => setPicker('alert')}
            />
          </Section>
          {(errors['actions.timeoutMinutes'] ?? errors['actions.alertChannelId'] ?? errors.actions) && (
            <ErrorText>{errors['actions.timeoutMinutes'] ?? errors['actions.alertChannelId'] ?? errors.actions}</ErrorText>
          )}
        </View>

        <Section title={t('serverTools.automod.exempt')} hint={t('serverTools.automod.exemptHint')}>
          <LinkRow icon="shield" label={t('serverTools.automod.exemptRoles')} value={selectedLabel(draft.exemptRoleIds.length)} onPress={() => setPicker('roles')} />
          <LinkRow icon="hash" label={t('serverTools.automod.exemptChannels')} value={selectedLabel(draft.exemptChannelIds.length)} onPress={() => setPicker('channels')} />
        </Section>

        {rule && (
          <Section>
            <LinkRow icon="trash" label={t('serverTools.automod.delete')} danger onPress={remove} />
          </Section>
        )}
        {otherError && <ErrorText>{otherError}</ErrorText>}
        {(dirty || !rule) && <View style={{ height: saveBarSpace }} />}
      </SettingsScreen>
      <SaveBar
        visible={dirty || !rule}
        busy={busy}
        onSave={() => void save()}
        onReset={() => {
          setErrors({});
          setDraft(initial);
        }}
      />

      <Sheet visible={picker !== null} onClose={() => setPicker(null)}>
        {picker === 'alert' && (
          <>
            <SheetHeader title={t('serverTools.automod.alertChannel')} />
            <SheetScroll>
              <SheetGroup>
                <SheetItem
                  icon="bellOff"
                  label={t('serverTools.automod.noAlert')}
                  selected={!draft.alertChannelId}
                  onPress={() => {
                    edit('alertChannelId', '');
                    setPicker(null);
                  }}
                />
                {textChannels.map((c) => (
                  <SheetItem
                    key={c.id}
                    icon="hash"
                    label={c.name}
                    selected={draft.alertChannelId === c.id}
                    onPress={() => {
                      edit('alertChannelId', c.id);
                      setPicker(null);
                    }}
                  />
                ))}
              </SheetGroup>
            </SheetScroll>
          </>
        )}
        {picker === 'timeout' && (
          <>
            <SheetHeader title={t('serverTools.automod.duration')} />
            <SheetGroup>
              {[...((timeoutMinutes as readonly number[]).includes(minutes) ? [] : [minutes]), ...timeoutMinutes].map((value) => (
                <SheetItem
                  key={value}
                  icon="clock"
                  label={durationLabel(value)}
                  selected={minutes === value}
                  onPress={() => {
                    edit('timeoutMinutes', String(value));
                    setPicker(null);
                  }}
                />
              ))}
            </SheetGroup>
          </>
        )}
        {picker === 'roles' && (
          <>
            <SheetHeader title={t('serverTools.automod.exemptRoles')} subtitle={roles.length === 0 ? t('serverTools.automod.noRoles') : undefined} />
            <SheetScroll>
              {roles.length > 0 && (
                <SheetGroup>
                  {roles.map((role) => (
                    <SheetItem
                      key={role.id}
                      leading={
                        <View style={styles.leading}>
                          <RoleDot color={role.color} />
                        </View>
                      }
                      label={role.name}
                      selected={draft.exemptRoleIds.includes(role.id)}
                      onPress={() => toggleIn('exemptRoleIds', role.id)}
                    />
                  ))}
                </SheetGroup>
              )}
            </SheetScroll>
          </>
        )}
        {picker === 'channels' && (
          <>
            <SheetHeader title={t('serverTools.automod.exemptChannels')} />
            <SheetScroll>
              <SheetGroup>
                {server.channels.map((c) => (
                  <SheetItem
                    key={c.id}
                    icon={c.type === 'VOICE' ? 'speaker' : 'hash'}
                    label={c.name}
                    selected={draft.exemptChannelIds.includes(c.id)}
                    onPress={() => toggleIn('exemptChannelIds', c.id)}
                  />
                ))}
              </SheetGroup>
            </SheetScroll>
          </>
        )}
      </Sheet>
    </View>
  );
}

function RuleLoader({ server, ruleId, type }: { server: ServerDetail; ruleId: string | undefined; type: string | undefined }) {
  const { t } = useTranslation();
  const rules = useAutoModRules(server.id);
  const newType = automodRuleTypes.find((x) => x === type);
  if (!ruleId && newType) return <Editor server={server} rule={null} type={newType} />;
  const rule = rules.data?.find((r) => r.id === ruleId);
  if (rule) return <Editor key={rule.id} server={server} rule={rule} type={rule.type} />;
  return (
    <SettingsScreen title={t('serverTools.automod.editRule')} subtitle={server.name}>
      {rules.isPending ? (
        <ListSkeleton rows={6} />
      ) : rules.isError ? (
        <QueryError error={rules.error} onRetry={() => void rules.refetch()} />
      ) : (
        <EmptyState title={t('serverTools.automod.notFound')} />
      )}
    </SettingsScreen>
  );
}

export default function AutoModRuleScreen() {
  const { t } = useTranslation();
  const { ruleId, type } = useLocalSearchParams<{ ruleId?: string; type?: string }>();
  return (
    <SettingsGate section="automod" title={t('serverTools.automod.title')}>
      {(server) => <RuleLoader server={server} ruleId={ruleId} type={type} />}
    </SettingsGate>
  );
}

const styles = StyleSheet.create({
  block: { gap: space.md },
  field: { gap: space.xs },
  pair: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.md },
  pairItem: { flex: 1, minWidth: 0 },
  inset: { paddingHorizontal: space.lg, paddingBottom: space.md },
  leading: { width: 20, alignItems: 'center' },
});

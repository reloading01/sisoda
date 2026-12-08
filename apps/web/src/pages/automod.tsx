import {
  AUTOMOD_NOTICE_MAX,
  AUTOMOD_RULES_PER_SERVER,
  automodRuleSchema,
  automodRuleTypes,
  hasPermission,
  Permission,
  type AutoModRule,
  type AutoModRuleInput,
  type AutoModRuleResponse,
  type AutoModRulesResponse,
  type AutoModRuleType,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { formatRemaining } from '../format';
import { issueMessage } from '../i18n';
import { CheckboxField, ConfirmDialog, dangerGhostButton, Field, FormError, ghostButton, SaveBar, secondaryButton, SelectField, Switch, TextareaField, type FieldErrors } from '../ui';
import { ChevronLeftIcon } from '../icons';
import { timeoutMinutes } from '../components/moderation';
import { Gate, Section } from './settings';

const rulesKey = (serverId: string) => ['automod', serverId];

// Everything the editor shows, as typed; turned into the API shape on save.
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

export function ServerAutoModSettings() {
  return <Gate path="automod">{(server) => <AutoModSettings server={server} />}</Gate>;
}

function AutoModSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation(['automod', 'common']);
  const [editing, setEditing] = useState<{ rule: AutoModRule | null; type: AutoModRuleType } | null>(null);
  const [deleting, setDeleting] = useState<AutoModRule | null>(null);
  const rules = useQuery({
    queryKey: rulesKey(server.id),
    queryFn: async () => (await api<AutoModRulesResponse>(`/api/servers/${server.id}/automod/rules`)).rules,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: rulesKey(server.id) });
  const toggle = useMutation({
    mutationFn: ({ rule, enabled }: { rule: AutoModRule; enabled: boolean }) => {
      const { id, createdAt, updatedAt, ...input } = rule;
      return api<AutoModRuleResponse>(`/api/servers/${server.id}/automod/rules/${id}`, { method: 'PUT', body: { ...input, enabled } });
    },
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (ruleId: string) => api<void>(`/api/servers/${server.id}/automod/rules/${ruleId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await invalidate();
      setDeleting(null);
    },
  });

  if (editing) {
    return (
      <RuleEditor
        server={server}
        rule={editing.rule}
        type={editing.type}
        onDone={() => {
          setEditing(null);
          void invalidate();
        }}
      />
    );
  }

  const count = rules.data?.length ?? 0;
  const full = count >= AUTOMOD_RULES_PER_SERVER;
  const summary = (rule: AutoModRule) => {
    switch (rule.type) {
      case 'KEYWORD':
        return t('summary.keywords', { count: rule.config.keywords.length });
      case 'LINK':
        return [
          rule.config.blockLinks && t(rule.config.allowedDomains.length ? 'summary.unlistedLinks' : 'summary.allLinks'),
          rule.config.blockInvites && t('summary.invites'),
        ]
          .filter(Boolean)
          .join(', ');
      case 'MENTION_SPAM':
        return t('summary.mentions', { count: rule.config.maxMentions });
      case 'SPAM':
        return [
          rule.config.duplicates && t('summary.duplicates', rule.config.duplicates),
          rule.config.rate && t('summary.rate', rule.config.rate),
        ]
          .filter(Boolean)
          .join(', ');
    }
  };

  return (
    <Section title={t('common:serverSettings.automod')} description={t('description')}>
      {hasPermission(server.permissions, Permission.VIEW_AUDIT_LOG) && (
        <Link
          to={`/app/servers/${server.id}/settings/audit-log?action=AUTOMOD_BLOCK`}
          className="w-fit text-sm text-muted underline underline-offset-2 hover:text-text"
        >
          {t('recent')}
        </Link>
      )}
      {rules.isPending && <p className="text-sm text-muted">{t('common:common.loading')}</p>}
      {rules.isError && (
        <div className="flex items-center gap-3">
          <FormError message={rules.error.message} />
          <button type="button" className={secondaryButton} onClick={() => rules.refetch()}>
            {t('common:actions.retry')}
          </button>
        </div>
      )}
      {rules.data?.length === 0 && <p className="text-sm text-muted">{t('empty')}</p>}
      {rules.data && rules.data.length > 0 && (
        <ul className="flex flex-col">
          {rules.data.map((rule) => (
            <li key={rule.id} className="flex flex-col gap-1.5 border-b border-border py-3 last:border-b-0">
              <Switch
                label={rule.name}
                description={`${t(`types.${rule.type}`)} · ${summary(rule)}`}
                checked={rule.enabled}
                disabled={toggle.isPending}
                onChange={(e) => toggle.mutate({ rule, enabled: e.target.checked })}
              />
              <div className="-ml-2 flex gap-1">
                <button type="button" className={ghostButton} onClick={() => setEditing({ rule, type: rule.type })}>
                  {t('edit')}
                </button>
                <button
                  type="button"
                  className={dangerGhostButton}
                  onClick={() => {
                    remove.reset();
                    setDeleting(rule);
                  }}
                >
                  {t('delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <FormError message={toggle.error?.message} />
      <Section sub title={t('add')} description={t('count', { count, max: AUTOMOD_RULES_PER_SERVER })}>
        <div className="grid gap-2 sm:grid-cols-2">
          {automodRuleTypes.map((type) => (
            <button
              key={type}
              type="button"
              disabled={full || !rules.data}
              onClick={() => setEditing({ rule: null, type })}
              className="flex flex-col items-start gap-0.5 rounded-md border border-border bg-raised px-3 py-2.5 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="text-sm font-medium">{t(`types.${type}`)}</span>
              <span className="text-xs text-muted">{t(`typeHints.${type}`)}</span>
            </button>
          ))}
        </div>
      </Section>
      {deleting && (
        <ConfirmDialog
          title={t('deleteTitle')}
          message={t('deleteMessage', { name: deleting.name })}
          confirmLabel={t('delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting.id)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

function NumberField({ label, value, onChange, error, min, max }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  min: number;
  max: number;
}) {
  return (
    <Field
      label={label}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      error={error}
    />
  );
}

function RuleEditor({ server, rule, type, onDone }: { server: ServerDetail; rule: AutoModRule | null; type: AutoModRuleType; onDone: () => void }) {
  const { t } = useTranslation(['automod', 'common']);
  const [current, setCurrent] = useState(rule);
  const [initial, setInitial] = useState(() => (rule ? ruleDraft(rule) : presetDraft(type, t(`types.${type}`))));
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [justSaved, setJustSaved] = useState(false);
  const save = useMutation({
    mutationFn: (body: AutoModRuleInput) =>
      current
        ? api<AutoModRuleResponse>(`/api/servers/${server.id}/automod/rules/${current.id}`, { method: 'PUT', body })
        : api<AutoModRuleResponse>(`/api/servers/${server.id}/automod/rules`, { method: 'POST', body }),
    onSuccess: ({ rule: result }) => {
      setCurrent(result);
      const next = ruleDraft(result);
      setInitial(next);
      setDraft(next);
      setJustSaved(true);
      return queryClient.invalidateQueries({ queryKey: rulesKey(server.id) });
    },
    onError: (err) => setErrors(err instanceof ApiError ? toFieldErrors(Object.entries(err.fields ?? {})) : {}),
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  function edit<K extends keyof Draft>(key: K, value: Draft[K]) {
    setJustSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  }

  const toggleIn = (key: 'exemptRoleIds' | 'exemptChannelIds', id: string, on: boolean) =>
    edit(key, on ? [...draft[key], id] : draft[key].filter((x) => x !== id));

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    setJustSaved(false);
    const parsed = automodRuleSchema.safeParse(toInput(draft));
    setErrors(parsed.success ? {} : toFieldErrors(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
    if (parsed.success) save.mutate(parsed.data);
  }

  const textChannels = server.channels.filter((c) => c.type === 'TEXT');
  const roles = server.roles.filter((r) => !r.isDefault).sort((a, b) => b.position - a.position);
  const timeoutOptions: number[] = [...timeoutMinutes];
  if (!timeoutOptions.includes(Number(draft.timeoutMinutes))) timeoutOptions.unshift(Number(draft.timeoutMinutes));
  // Errors the form shows next to a field; anything else goes to the save bar.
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
  const otherError = Object.entries(errors).find(([key]) => !shown.has(key))?.[1];

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-8">
      <button type="button" onClick={onDone} className="-mb-4 flex w-fit items-center gap-1 text-sm text-muted hover:text-text">
        <ChevronLeftIcon />
        {t('back')}
      </button>
      <Section title={current ? t('editRule') : t('newRule', { type: t(`types.${type}`) })} description={t(`typeHints.${type}`)}>
        <div className="flex max-w-md flex-col gap-4">
          <Field label={t('name')} autoComplete="off" maxLength={64} value={draft.name} onChange={(e) => edit('name', e.target.value)} error={errors.name} />
          <Switch label={t('enabled')} checked={draft.enabled} onChange={(e) => edit('enabled', e.target.checked)} />
          {type === 'KEYWORD' && (
            <>
              <TextareaField
                label={t('keywords')}
                hint={t('keywordsHint')}
                rows={6}
                value={draft.keywords}
                onChange={(e) => edit('keywords', e.target.value)}
                error={errors['config.keywords']}
              />
              <TextareaField
                label={t('allow')}
                hint={t('allowHint')}
                rows={3}
                value={draft.allow}
                onChange={(e) => edit('allow', e.target.value)}
                error={errors['config.allow']}
              />
            </>
          )}
          {type === 'LINK' && (
            <>
              <Switch label={t('blockLinks')} description={t('blockLinksHint')} checked={draft.blockLinks} onChange={(e) => edit('blockLinks', e.target.checked)} />
              {draft.blockLinks && (
                <TextareaField
                  label={t('domains')}
                  hint={t('domainsHint')}
                  rows={3}
                  placeholder="ornek.com"
                  value={draft.domains}
                  onChange={(e) => edit('domains', e.target.value)}
                  error={errors['config.allowedDomains']}
                />
              )}
              <Switch
                label={t('blockInvites')}
                description={t('blockInvitesHint')}
                checked={draft.blockInvites}
                onChange={(e) => edit('blockInvites', e.target.checked)}
              />
            </>
          )}
          {type === 'MENTION_SPAM' && (
            <>
              <div className="max-w-40">
                <NumberField label={t('maxMentions')} min={1} max={50} value={draft.maxMentions} onChange={(v) => edit('maxMentions', v)} error={errors['config.maxMentions']} />
              </div>
              <p className="-mt-2 text-xs text-faint">{t('maxMentionsHint')}</p>
              <Switch label={t('countEveryone')} checked={draft.countEveryone} onChange={(e) => edit('countEveryone', e.target.checked)} />
            </>
          )}
          {type === 'SPAM' && (
            <>
              <Switch label={t('duplicates')} description={t('duplicatesHint')} checked={draft.duplicatesOn} onChange={(e) => edit('duplicatesOn', e.target.checked)} />
              {draft.duplicatesOn && (
                <div className="grid max-w-xs grid-cols-2 gap-3">
                  <NumberField label={t('times')} min={1} max={20} value={draft.duplicatesMax} onChange={(v) => edit('duplicatesMax', v)} />
                  <NumberField label={t('seconds')} min={2} max={3600} value={draft.duplicatesSeconds} onChange={(v) => edit('duplicatesSeconds', v)} />
                </div>
              )}
              <FormError message={errors['config.duplicates']} />
              <Switch label={t('rate')} description={t('rateHint')} checked={draft.rateOn} onChange={(e) => edit('rateOn', e.target.checked)} />
              {draft.rateOn && (
                <div className="grid max-w-xs grid-cols-2 gap-3">
                  <NumberField label={t('messages')} min={1} max={60} value={draft.rateMax} onChange={(v) => edit('rateMax', v)} />
                  <NumberField label={t('seconds')} min={2} max={300} value={draft.rateSeconds} onChange={(v) => edit('rateSeconds', v)} />
                </div>
              )}
              <FormError message={errors['config.rate']} />
            </>
          )}
          <FormError message={errors.config} />
        </div>
      </Section>
      <Section sub title={t('actions')}>
        <div className="flex max-w-md flex-col gap-4">
          <Switch label={t('block')} description={t('blockHint')} checked={draft.block} onChange={(e) => edit('block', e.target.checked)} />
          {draft.block && (
            <TextareaField
              label={t('notice')}
              hint={t('noticeHint')}
              rows={2}
              maxLength={AUTOMOD_NOTICE_MAX}
              value={draft.notice}
              onChange={(e) => edit('notice', e.target.value)}
              error={errors['actions.notice']}
            />
          )}
          <div className="flex flex-col gap-1.5">
            <SelectField label={t('alertChannel')} value={draft.alertChannelId} onChange={(e) => edit('alertChannelId', e.target.value)}>
              <option value="">{t('noAlert')}</option>
              {textChannels.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.name}
                </option>
              ))}
            </SelectField>
            <p className="text-xs text-faint">{t('alertChannelHint')}</p>
            <FormError message={errors['actions.alertChannelId']} />
          </div>
          <Switch label={t('timeout')} description={t('timeoutHint')} checked={draft.timeoutOn} onChange={(e) => edit('timeoutOn', e.target.checked)} />
          {draft.timeoutOn && (
            <div className="max-w-48">
              <SelectField label={t('common:moderation.duration')} value={draft.timeoutMinutes} onChange={(e) => edit('timeoutMinutes', e.target.value)}>
                {timeoutOptions.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {(timeoutMinutes as readonly number[]).includes(minutes)
                      ? t(`common:moderation.durations.${minutes as (typeof timeoutMinutes)[number]}`)
                      : formatRemaining(minutes * 60_000)}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
          <FormError message={errors['actions.timeoutMinutes'] ?? errors.actions} />
        </div>
      </Section>
      <Section sub title={t('exempt')} description={t('exemptHint')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium text-muted">{t('exemptRoles')}</legend>
            {roles.length === 0 && <p className="text-sm text-faint">{t('noRoles')}</p>}
            <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
              {roles.map((role) => (
                <CheckboxField
                  key={role.id}
                  label={role.name}
                  checked={draft.exemptRoleIds.includes(role.id)}
                  onChange={(e) => toggleIn('exemptRoleIds', role.id, e.target.checked)}
                />
              ))}
            </div>
          </fieldset>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium text-muted">{t('exemptChannels')}</legend>
            <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
              {server.channels.map((channel) => (
                <CheckboxField
                  key={channel.id}
                  label={channel.type === 'TEXT' ? `#${channel.name}` : channel.name}
                  checked={draft.exemptChannelIds.includes(channel.id)}
                  onChange={(e) => toggleIn('exemptChannelIds', channel.id, e.target.checked)}
                />
              ))}
            </div>
          </fieldset>
        </div>
      </Section>
      <SaveBar
        dirty={dirty}
        saved={justSaved}
        pending={save.isPending}
        error={otherError ?? (save.error && Object.keys(errors).length === 0 ? save.error.message : null)}
        onReset={() => {
          setErrors({});
          setDraft(initial);
        }}
      />
    </form>
  );
}

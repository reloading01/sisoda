import {
  hasGuide,
  hasPermission,
  isTextChannelType,
  onboardingSchema,
  Permission,
  type GuideItem,
  type OnboardingInput,
  type OnboardingPrompt,
  type OnboardingResponse,
  type ServerDetail,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useNavigate, useParams } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { byRoleRank, serverKeys, useServer } from '../servers';
import { Dialog, DialogActions, Field, FormError, ghostButton, inputClass, optionCard, primaryButton, SaveBar, secondaryButton, Switch, TextareaField, EmptyState } from '../ui';
import { ChannelTypeIcon, CloseIcon, PlusIcon } from '../icons';
import { Gate, Section } from './settings';
import { SidePanelPage } from './server';

const onboardingKey = (serverId: string) => ['onboarding', serverId] as const;

function useOnboarding(serverId: string, enabled = true) {
  return useQuery({
    queryKey: onboardingKey(serverId),
    queryFn: () => api<OnboardingResponse>(`/api/servers/${serverId}/onboarding`),
    enabled,
  });
}

function useSaveAnswers(serverId: string) {
  return useMutation({
    mutationFn: (body: { optionIds: string[]; complete?: boolean }) =>
      api<void>(`/api/servers/${serverId}/onboarding/me`, { method: 'PUT', body }),
    onSuccess: (_, body) => {
      queryClient.setQueryData<OnboardingResponse>(
        onboardingKey(serverId),
        (data) => data && { ...data, optionIds: body.optionIds, completed: data.completed || !!body.complete },
      );
      return queryClient.invalidateQueries({ queryKey: serverKeys.detail(serverId) });
    },
  });
}

// One answer toggled within a prompt: single-choice prompts keep only the new pick.
function toggleAnswer(prompt: OnboardingPrompt, picked: string[], optionId: string) {
  if (picked.includes(optionId)) return picked.filter((id) => id !== optionId);
  const others = prompt.single ? picked.filter((id) => !prompt.options.some((o) => o.id === id)) : picked;
  return [...others, optionId];
}

function PromptOptions({
  prompt,
  picked,
  disabled,
  onToggle,
}: {
  prompt: OnboardingPrompt;
  picked: string[];
  disabled?: boolean;
  onToggle: (optionId: string) => void;
}) {
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2">
      <legend className="sr-only">{prompt.title}</legend>
      {prompt.options.map((option) => (
        <label key={option.id} className={`${optionCard} items-start`}>
          <input
            type={prompt.single ? 'radio' : 'checkbox'}
            name={prompt.id}
            className="sr-only"
            checked={picked.includes(option.id)}
            disabled={disabled}
            onChange={() => onToggle(option.id)}
          />
          {option.emoji && (
            <span aria-hidden className="text-lg leading-none">
              {option.emoji}
            </span>
          )}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium text-text">{option.label}</span>
            {option.description && <span className="text-xs text-faint">{option.description}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

// New members answer the questions one at a time after the rules; required ones block "Bitir".
export function OnboardingDialog({ server, onClose }: { server: ServerDetail; onClose: () => void }) {
  const { t } = useTranslation('serverAdmin');
  const onboarding = useOnboarding(server.id);
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[] | null>(null);
  const save = useSaveAnswers(server.id);
  const data = onboarding.data;
  if (!data) return null;
  const prompts = data.prompts;
  const answers = picked ?? data.optionIds;
  const prompt = prompts[step];
  const last = step >= prompts.length - 1;
  const answered = !prompt || prompt.options.some((o) => answers.includes(o.id));
  const finish = () => save.mutate({ optionIds: answers, complete: true }, { onSuccess: onClose });

  return (
    <Dialog onClose={onClose} title={t('onboarding.dialogTitle', { name: server.name })} wide>
      {prompt && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className="flex flex-1 gap-1" aria-hidden>
              {prompts.map((p, i) => (
                <span key={p.id} className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-accent' : 'bg-raised'}`} />
              ))}
            </div>
            <span className="text-xs text-faint">{t('onboarding.progress', { step: step + 1, total: prompts.length })}</span>
          </div>
          <div className="flex flex-col gap-1">
            <h3 className="text-lg font-semibold">{prompt.title}</h3>
            <p className="text-sm text-muted">
              {t(prompt.single ? 'onboarding.pickOne' : 'onboarding.pickMany')}
              {prompt.required && <> · {t('onboarding.required')}</>}
            </p>
          </div>
          <PromptOptions prompt={prompt} picked={answers} onToggle={(id) => setPicked(toggleAnswer(prompt, answers, id))} />
        </div>
      )}
      <FormError message={save.error?.message} />
      <DialogActions>
        {step > 0 && (
          <button type="button" className={secondaryButton} onClick={() => setStep(step - 1)}>
            {t('onboarding.back')}
          </button>
        )}
        {last ? (
          <button type="button" className={primaryButton} disabled={save.isPending || (prompt?.required && !answered)} onClick={finish}>
            {t('onboarding.finish')}
          </button>
        ) : (
          <button type="button" className={primaryButton} disabled={prompt?.required && !answered} onClick={() => setStep(step + 1)}>
            {answered ? t('onboarding.next') : t('onboarding.skip')}
          </button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function useServerParam() {
  const { serverId = '' } = useParams();
  return serverId;
}

export function ChannelsRolesRoute() {
  const serverId = useServerParam();
  const { t } = useTranslation('serverAdmin');
  const onboarding = useOnboarding(serverId);
  const save = useSaveAnswers(serverId);
  const data = onboarding.data;
  const server = useServer(serverId).data;
  const canSetUp = !!server && hasPermission(server.permissions, Permission.MANAGE_SERVER);
  return (
    <SidePanelPage title={<h1 className="min-w-0 truncate font-semibold">{t('channelsRoles.title')}</h1>}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
          <p className="text-sm text-muted">{t('channelsRoles.intro')}</p>
          <FormError message={onboarding.error?.message ?? save.error?.message} />
          {data && !data.enabled && (
            <EmptyState
              icon={<ChecklistIcon />}
              title={t('channelsRoles.off')}
              action={canSetUp && <SetUpLink serverId={serverId} label={t('channelsRoles.setUp')} />}
            />
          )}
          {data?.enabled &&
            data.prompts.map((prompt) => (
              <section key={prompt.id} className="flex flex-col gap-2">
                <h2 className="font-semibold">{prompt.title}</h2>
                <PromptOptions
                  prompt={prompt}
                  picked={data.optionIds}
                  disabled={save.isPending}
                  onToggle={(id) => save.mutate({ optionIds: toggleAnswer(prompt, data.optionIds, id) })}
                />
              </section>
            ))}
        </div>
      </div>
    </SidePanelPage>
  );
}

function GuideRow({ item, serverId, done, onOpen }: { item: GuideItem; serverId: string; done?: boolean; onOpen?: () => void }) {
  const server = useServer(serverId).data;
  const navigate = useNavigate();
  const channel = server?.channels.find((c) => c.id === item.channelId);
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          onOpen?.();
          navigate(`/app/servers/${serverId}/${item.channelId}`);
        }}
        className="flex w-full items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-left hover:bg-hover"
      >
        {done !== undefined && (
          <span
            aria-hidden
            className={`flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${
              done ? 'border-success bg-success text-canvas' : 'border-field-border'
            }`}
          >
            {done && '✓'}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={`truncate font-medium ${done ? 'text-muted line-through' : 'text-text'}`}>{item.title}</span>
          {item.description && <span className="truncate text-xs text-faint">{item.description}</span>}
        </span>
        {channel && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-faint">
            <ChannelTypeIcon type={channel.type} />
            <span className="max-w-32 truncate">{channel.name}</span>
          </span>
        )}
      </button>
    </li>
  );
}

export function ServerGuideRoute() {
  const serverId = useServerParam();
  const { t } = useTranslation('serverAdmin');
  const server = useServer(serverId).data;
  const onboarding = useOnboarding(serverId);
  const markDone = useMutation({
    mutationFn: (stepId: string) => api<void>(`/api/servers/${serverId}/guide/steps/${stepId}/done`, { method: 'POST' }),
    onSuccess: (_, stepId) =>
      queryClient.setQueryData<OnboardingResponse>(
        onboardingKey(serverId),
        (data) => data && { ...data, stepsDone: [...new Set([...data.stepsDone, stepId])] },
      ),
  });
  const guide = onboarding.data?.guide;
  const canSetUp = !!server && hasPermission(server.permissions, Permission.MANAGE_SERVER);
  const doneCount = guide?.steps.filter((s) => onboarding.data?.stepsDone.includes(s.id)).length ?? 0;
  return (
    <SidePanelPage title={<h1 className="min-w-0 truncate font-semibold">{t('guide.title')}</h1>}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-8">
          <FormError message={onboarding.error?.message} />
          {server && (
            <header className="flex flex-col gap-2">
              <h2 className="text-2xl font-semibold">{t('guide.welcome', { name: server.name })}</h2>
              {guide?.welcome && <p className="whitespace-pre-line text-muted">{guide.welcome}</p>}
            </header>
          )}
          {guide && guide.steps.length > 0 && (
            <section className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-semibold text-faint uppercase">{t('guide.steps')}</h3>
                <span className="text-xs text-faint">{t('guide.stepsDone', { done: doneCount, total: guide.steps.length })}</span>
              </div>
              <ul className="flex flex-col gap-1.5">
                {guide.steps.map((step) => (
                  <GuideRow
                    key={step.id}
                    item={step}
                    serverId={serverId}
                    done={onboarding.data?.stepsDone.includes(step.id)}
                    onOpen={() => markDone.mutate(step.id)}
                  />
                ))}
              </ul>
            </section>
          )}
          {guide && guide.resources.length > 0 && (
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold text-faint uppercase">{t('guide.resources')}</h3>
              <ul className="flex flex-col gap-1.5">
                {guide.resources.map((item) => (
                  <GuideRow key={item.id} item={item} serverId={serverId} />
                ))}
              </ul>
            </section>
          )}
          {guide && !hasGuide(guide) && (
            <EmptyState
              icon={<CompassRoseIcon />}
              title={t('guide.empty')}
              description={canSetUp ? t('guide.emptyHint') : undefined}
              action={canSetUp && <SetUpLink serverId={serverId} label={t('guide.setUp')} />}
            />
          )}
        </div>
      </div>
    </SidePanelPage>
  );
}

function SetUpLink({ serverId, label }: { serverId: string; label: string }) {
  return (
    <Link to={`/app/servers/${serverId}/settings/onboarding`} className={primaryButton}>
      {label}
    </Link>
  );
}

const navRow = ({ isActive }: { isActive: boolean }) =>
  `flex h-8 items-center gap-1.5 rounded-md px-2 pointer-coarse:h-10 ${
    isActive ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'
  }`;

// The server guide and "Kanallar ve Roller" above the channel list, like Discord's.
export function OnboardingLinks({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('serverAdmin');
  const data = useOnboarding(server.id).data;
  if (!data) return null;
  return (
    <>
      {hasGuide(data.guide) && (
        <NavLink to={`/app/servers/${server.id}/guide`} className={navRow}>
          <span className="shrink-0 text-faint">
            <CompassRoseIcon />
          </span>
          <span className="min-w-0 flex-1 truncate">{t('guide.title')}</span>
        </NavLink>
      )}
      {data.enabled && data.prompts.length > 0 && (
        <NavLink to={`/app/servers/${server.id}/channels-roles`} className={navRow}>
          <span className="shrink-0 text-faint">
            <ChecklistIcon />
          </span>
          <span className="min-w-0 flex-1 truncate">{t('channelsRoles.title')}</span>
        </NavLink>
      )}
    </>
  );
}

function CompassRoseIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <circle cx="10" cy="10" r="7.25" />
      <path d="m12.8 7.2-1.6 4-4 1.6 1.6-4z" />
    </svg>
  );
}

export function ChecklistIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3.5 5.5 1.5 1.5 2.5-3M3.5 12.5l1.5 1.5 2.5-3M10 5.5h6.5M10 12.5h6.5" />
    </svg>
  );
}

// Settings ------------------------------------------------------------------------------------

type Draft = OnboardingInput;

const toDraft = (data: OnboardingResponse): Draft => ({ enabled: data.enabled, prompts: data.prompts, guide: data.guide });

// Picked ids as removable chips with a select to add more.
function Picker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; name: string }[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const rest = options.filter((o) => !value.includes(o.id));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((id) => (
        <span key={id} className="inline-flex h-7 items-center gap-1 rounded-md bg-raised pr-1 pl-2 text-sm">
          {options.find((o) => o.id === id)?.name ?? '?'}
          <button
            type="button"
            aria-label={t('onboarding.settings.removeItem', { name: options.find((o) => o.id === id)?.name ?? '' })}
            className="flex size-5 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-text"
            onClick={() => onChange(value.filter((v) => v !== id))}
          >
            <CloseIcon />
          </button>
        </span>
      ))}
      {rest.length > 0 && (
        <select
          aria-label={label}
          className={`${inputClass} h-7 w-auto py-0 text-sm`}
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        >
          <option value="">{label}</option>
          {rest.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function PromptEditor({
  server,
  prompt,
  index,
  onChange,
  onRemove,
}: {
  server: ServerDetail;
  prompt: Draft['prompts'][number];
  index: number;
  onChange: (prompt: Draft['prompts'][number]) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const roles = server.roles.filter((r) => !r.isDefault && !r.botId).sort(byRoleRank);
  const channels = server.channels.map((c) => ({ id: c.id, name: isTextChannelType(c.type) ? `#${c.name}` : c.name }));
  const setOption = (i: number, patch: Partial<Draft['prompts'][number]['options'][number]>) =>
    onChange({ ...prompt, options: prompt.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <Field
            label={t('onboarding.settings.question', { n: index + 1 })}
            value={prompt.title}
            maxLength={100}
            onChange={(e) => onChange({ ...prompt, title: e.target.value })}
          />
        </div>
        <button type="button" className={`${ghostButton} mt-6`} onClick={onRemove}>
          {t('onboarding.settings.removeQuestion')}
        </button>
      </div>
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <div className="min-w-56 flex-1">
          <Switch label={t('onboarding.settings.single')} checked={prompt.single} onChange={(e) => onChange({ ...prompt, single: e.target.checked })} />
        </div>
        <div className="min-w-56 flex-1">
          <Switch label={t('onboarding.settings.required')} checked={prompt.required} onChange={(e) => onChange({ ...prompt, required: e.target.checked })} />
        </div>
      </div>
      <ul className="flex flex-col gap-3">
        {prompt.options.map((option, i) => (
          <li key={option.id ?? `new-${i}`} className="flex flex-col gap-2 border-t border-border pt-3">
            <div className="grid grid-cols-[4rem_1fr_auto] items-end gap-2">
              <Field label={t('onboarding.settings.emoji')} value={option.emoji ?? ''} maxLength={16} onChange={(e) => setOption(i, { emoji: e.target.value })} />
              <Field label={t('onboarding.settings.answer')} value={option.label} maxLength={50} onChange={(e) => setOption(i, { label: e.target.value })} />
              <button
                type="button"
                className={`${ghostButton} mb-1`}
                onClick={() => onChange({ ...prompt, options: prompt.options.filter((_, j) => j !== i) })}
              >
                {t('onboarding.settings.removeAnswer')}
              </button>
            </div>
            <Field
              label={t('onboarding.settings.description')}
              value={option.description ?? ''}
              maxLength={100}
              onChange={(e) => setOption(i, { description: e.target.value })}
            />
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-muted">{t('onboarding.settings.grants')}</span>
              <Picker label={t('onboarding.settings.addRole')} options={roles} value={option.roleIds} onChange={(roleIds) => setOption(i, { roleIds })} />
              <Picker
                label={t('onboarding.settings.addChannel')}
                options={channels}
                value={option.channelIds}
                onChange={(channelIds) => setOption(i, { channelIds })}
              />
            </div>
          </li>
        ))}
      </ul>
      {prompt.options.length < 12 && (
        <button
          type="button"
          className={`${secondaryButton} gap-1.5 self-start`}
          onClick={() =>
            onChange({ ...prompt, options: [...prompt.options, { label: '', description: null, emoji: null, roleIds: [], channelIds: [] }] })
          }
        >
          <PlusIcon />
          {t('onboarding.settings.addAnswer')}
        </button>
      )}
    </div>
  );
}

function GuideItemsEditor({
  server,
  items,
  max,
  title,
  hint,
  onChange,
}: {
  server: ServerDetail;
  items: Draft['guide']['steps'];
  max: number;
  title: string;
  hint: string;
  onChange: (items: Draft['guide']['steps']) => void;
}) {
  const { t } = useTranslation('serverAdmin');
  const first = server.channels.find((c) => isTextChannelType(c.type)) ?? server.channels[0];
  const set = (i: number, patch: Partial<Draft['guide']['steps'][number]>) => onChange(items.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  return (
    <Section title={title} description={hint} sub>
      <ul className="flex flex-col gap-3">
        {items.map((item, i) => (
          <li key={item.id ?? `new-${i}`} className="grid gap-2 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
            <Field label={t('onboarding.settings.itemTitle')} value={item.title} maxLength={60} onChange={(e) => set(i, { title: e.target.value })} />
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-muted">{t('onboarding.settings.itemChannel')}</span>
              <select className={inputClass} value={item.channelId} onChange={(e) => set(i, { channelId: e.target.value })} aria-label={t('onboarding.settings.itemChannel')}>
                {server.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {isTextChannelType(c.type) ? `#${c.name}` : c.name}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className={`${ghostButton} mb-1`} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              {t('onboarding.settings.removeItemShort')}
            </button>
            <div className="sm:col-span-3">
              <Field
                label={t('onboarding.settings.description')}
                value={item.description ?? ''}
                maxLength={100}
                onChange={(e) => set(i, { description: e.target.value })}
              />
            </div>
          </li>
        ))}
      </ul>
      {items.length < max && first && (
        <button
          type="button"
          className={`${secondaryButton} gap-1.5 self-start`}
          onClick={() => onChange([...items, { title: '', description: null, channelId: first.id }])}
        >
          <PlusIcon />
          {t('onboarding.settings.addItem')}
        </button>
      )}
    </Section>
  );
}

export function ServerOnboardingSettings() {
  return <Gate path="onboarding">{(server) => <OnboardingSettings server={server} />}</Gate>;
}

function OnboardingSettings({ server }: { server: ServerDetail }) {
  const onboarding = useOnboarding(server.id);
  if (!onboarding.data) return <FormError message={onboarding.error?.message} />;
  return <OnboardingForm key={JSON.stringify(toDraft(onboarding.data))} server={server} initial={toDraft(onboarding.data)} />;
}

function OnboardingForm({ server, initial }: { server: ServerDetail; initial: Draft }) {
  const { t } = useTranslation('serverAdmin');
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useMutation({
    mutationFn: (body: Draft) => api<OnboardingResponse>(`/api/servers/${server.id}/onboarding`, { method: 'PUT', body }),
    onSuccess: (data) => {
      setSaved(true);
      queryClient.setQueryData(onboardingKey(server.id), data);
    },
    onError: (err) => setError(err instanceof ApiError ? (Object.values(err.fields ?? {})[0] ?? err.message) : err.message),
  });
  const edit = (next: Draft) => {
    setSaved(false);
    setError(null);
    setDraft(next);
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = onboardingSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? null);
      return;
    }
    save.mutate(draft);
  }
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-8">
      <Section title={t('onboarding.settings.title')} description={t('onboarding.settings.intro')}>
        <Switch
          label={t('onboarding.settings.enabled')}
          description={t('onboarding.settings.enabledHint')}
          checked={draft.enabled}
          onChange={(e) => edit({ ...draft, enabled: e.target.checked })}
        />
        {draft.prompts.map((prompt, i) => (
          <PromptEditor
            key={prompt.id ?? `new-${i}`}
            server={server}
            prompt={prompt}
            index={i}
            onChange={(next) => edit({ ...draft, prompts: draft.prompts.map((p, j) => (j === i ? next : p)) })}
            onRemove={() => edit({ ...draft, prompts: draft.prompts.filter((_, j) => j !== i) })}
          />
        ))}
        {draft.prompts.length < 10 && (
          <button
            type="button"
            className={`${secondaryButton} gap-1.5 self-start`}
            onClick={() =>
              edit({
                ...draft,
                prompts: [...draft.prompts, { title: '', single: false, required: false, options: [{ label: '', description: null, emoji: null, roleIds: [], channelIds: [] }] }],
              })
            }
          >
            <PlusIcon />
            {t('onboarding.settings.addQuestion')}
          </button>
        )}
      </Section>
      <Section title={t('guide.title')} description={t('onboarding.settings.guideIntro')}>
        <TextareaField
          label={t('onboarding.settings.welcome')}
          rows={3}
          maxLength={300}
          value={draft.guide.welcome ?? ''}
          onChange={(e) => edit({ ...draft, guide: { ...draft.guide, welcome: e.target.value } })}
        />
        <GuideItemsEditor
          server={server}
          title={t('guide.steps')}
          hint={t('onboarding.settings.stepsHint')}
          max={5}
          items={draft.guide.steps}
          onChange={(steps) => edit({ ...draft, guide: { ...draft.guide, steps } })}
        />
        <GuideItemsEditor
          server={server}
          title={t('guide.resources')}
          hint={t('onboarding.settings.resourcesHint')}
          max={7}
          items={draft.guide.resources}
          onChange={(resources) => edit({ ...draft, guide: { ...draft.guide, resources } })}
        />
      </Section>
      <SaveBar dirty={dirty} saved={saved} pending={save.isPending} error={error} onReset={() => edit(initial)} />
    </form>
  );
}

export function OnboardingNotice({ onOpen }: { onOpen: () => void }): ReactNode {
  const { t } = useTranslation('serverAdmin');
  return (
    <>
      <p className="min-w-0 flex-1 text-muted">{t('onboarding.composer')}</p>
      <button type="button" className={secondaryButton} onClick={onOpen}>
        {t('onboarding.answer')}
      </button>
    </>
  );
}

import {
  DISCOVERY_MAX_TAGS,
  DISCOVERY_MIN_MEMBERS,
  DISCOVERY_OWNER_MIN_DAYS,
  discoveryLanguages,
  discoveryTags,
  normalizeVanityCode,
  setVanitySchema,
  VANITY_COOLDOWN_HOURS,
  VANITY_MAX,
  type DiscoveryLanguage,
  type DiscoveryRequirement,
  type DiscoveryResponse,
  type DiscoveryServer,
  type DiscoverySettingsResponse,
  type DiscoveryTag,
  type ServerDetail,
  type ServerResponse,
  type VanityResponse,
} from '@sisoda/shared';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { issueMessage } from '../i18n';
import { inviteLink, upsertServer } from '../servers';
import { ConfirmDialog, Field, FormError, ghostButton, inputClass, Menu, PresenceDot, primaryButton, SaveBar, secondaryButton, SelectField, ServerIcon, tintOf, Switch, useCopy } from '../ui';
import { MoreIcon, FlagIcon } from '../icons';
import { ReportDialog } from '../components/moderation';
import { Gate, Section } from './settings';
import { MenuButton } from './shell';

export function CompassIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5z" />
    </svg>
  );
}

const discoveryKey = ['discovery'];
const searchDelayMs = 250;

function DiscoveryCard({ server, onReport }: { server: DiscoveryServer; onReport: () => void }) {
  const { t } = useTranslation('discovery');
  const navigate = useNavigate();
  const join = useMutation({
    mutationFn: () => api<ServerResponse>(`/api/discovery/${server.id}/join`, { method: 'POST' }),
    onSuccess: ({ server: joined }) => {
      upsertServer(joined);
      void queryClient.invalidateQueries({ queryKey: discoveryKey });
      navigate(`/app/servers/${joined.id}`);
    },
  });
  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface">
      {server.bannerUrl ? (
        <img src={server.bannerUrl} alt="" className="h-24 w-full object-cover" />
      ) : (
        <div aria-hidden className="h-24 w-full opacity-25" style={{ background: tintOf(server.name) }} />
      )}
      <div className="-mt-7 flex flex-1 flex-col gap-2 px-4 pb-4">
        <div className="flex items-end justify-between gap-2">
          <span className="rounded-xl bg-surface p-1">
            <ServerIcon server={server} />
          </span>
          <Menu label={t('card.more', { name: server.name })} buttonClassName={ghostButton} items={[{ label: t('card.report'), icon: <FlagIcon />, danger: true, onSelect: onReport }]}>
            <MoreIcon />
          </Menu>
        </div>
        <h2 className="truncate font-semibold">{server.name}</h2>
        <p className="line-clamp-3 min-h-[3lh] text-sm break-words text-muted">{server.description}</p>
        <ul aria-label={t('card.tags')} className="flex flex-wrap gap-1">
          {server.tags.map((tag) => (
            <li key={tag} className="rounded-sm bg-raised px-1.5 py-0.5 text-xs text-muted">
              {t(`tags.${tag}`)}
            </li>
          ))}
          <li className="rounded-sm px-1.5 py-0.5 text-xs text-faint">{t(`languages.${server.language}`)}</li>
        </ul>
        <div className="mt-auto flex items-center justify-between gap-3 pt-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span className="flex items-center gap-1.5">
              <PresenceDot presence="ONLINE" />
              {t('card.online', { count: server.onlineCount })}
            </span>
            <span className="flex items-center gap-1.5">
              <PresenceDot presence="OFFLINE" />
              {t('card.members', { count: server.memberCount })}
            </span>
          </p>
          {server.joined ? (
            <Link to={`/app/servers/${server.id}`} className={secondaryButton}>
              {t('card.open')}
            </Link>
          ) : (
            <button type="button" className={primaryButton} disabled={join.isPending} onClick={() => join.mutate()} aria-label={t('card.joinNamed', { name: server.name })}>
              {t('card.join')}
            </button>
          )}
        </div>
        <FormError message={join.error?.message} />
      </div>
    </li>
  );
}

export function DiscoveryPage() {
  const { t } = useTranslation('discovery');
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<DiscoveryTag | null>(null);
  const [language, setLanguage] = useState<DiscoveryLanguage | ''>('');
  const [sort, setSort] = useState<'members' | 'activity'>('members');
  const [reporting, setReporting] = useState<DiscoveryServer | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), searchDelayMs);
    return () => clearTimeout(timer);
  }, [input]);

  const list = useInfiniteQuery({
    queryKey: [...discoveryKey, q, tag, language, sort],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ q, sort, page: String(pageParam) });
      if (tag) params.set('tag', tag);
      if (language) params.set('language', language);
      return api<DiscoveryResponse>(`/api/discovery?${params}`);
    },
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length + 1 : undefined),
  });
  const servers = list.data?.pages.flatMap((page) => page.servers);
  const filtered = !!(q || tag || language);

  const chip = (active: boolean) =>
    `inline-flex h-7 shrink-0 items-center rounded-full border px-3 text-sm ${
      active ? 'border-accent/60 bg-accent-soft text-text' : 'border-border text-muted hover:bg-hover hover:text-text'
    }`;

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <MenuButton />
        <span className="text-muted">
          <CompassIcon />
        </span>
        <h1 className="truncate font-semibold">{t('page.title')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-5">
          <p className="text-sm text-muted">{t('page.description')}</p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Field label={t('page.search')} type="search" placeholder={t('page.searchPlaceholder')} value={input} onChange={(e) => setInput(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:flex">
              <SelectField label={t('page.language')} value={language} onChange={(e) => setLanguage(e.target.value as DiscoveryLanguage | '')}>
                <option value="">{t('page.anyLanguage')}</option>
                {discoveryLanguages.map((code) => (
                  <option key={code} value={code}>
                    {t(`languages.${code}`)}
                  </option>
                ))}
              </SelectField>
              <SelectField label={t('page.sort')} value={sort} onChange={(e) => setSort(e.target.value as 'members' | 'activity')}>
                <option value="members">{t('page.sortMembers')}</option>
                <option value="activity">{t('page.sortActivity')}</option>
              </SelectField>
            </div>
          </div>
          <div role="group" aria-label={t('page.tags')} className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
            <button type="button" aria-pressed={tag === null} className={chip(tag === null)} onClick={() => setTag(null)}>
              {t('page.allTags')}
            </button>
            {discoveryTags.map((value) => (
              <button key={value} type="button" aria-pressed={tag === value} className={chip(tag === value)} onClick={() => setTag(tag === value ? null : value)}>
                {t(`tags.${value}`)}
              </button>
            ))}
          </div>

          {list.isPending && <p className="text-sm text-muted">{t('page.loading')}</p>}
          {list.isError && (
            <div className="flex items-center gap-3">
              <FormError message={list.error.message} />
              <button type="button" className={secondaryButton} onClick={() => list.refetch()}>
                {t('page.retry')}
              </button>
            </div>
          )}
          {servers?.length === 0 && (
            <div className="flex flex-col items-start gap-1 rounded-lg border border-dashed border-border px-4 py-6">
              <p className="font-medium">{filtered ? t('page.noMatch') : t('page.empty')}</p>
              <p className="text-sm text-muted">{filtered ? t('page.noMatchHint') : t('page.emptyHint')}</p>
            </div>
          )}
          {servers && servers.length > 0 && (
            <ul aria-label={t('page.results')} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {servers.map((server) => (
                <DiscoveryCard key={server.id} server={server} onReport={() => setReporting(server)} />
              ))}
            </ul>
          )}
          {list.hasNextPage && (
            <button type="button" className={`${secondaryButton} self-center`} disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
              {t('page.more')}
            </button>
          )}
        </div>
      </div>
      {reporting && (
        <ReportDialog
          target={{ user: reporting.owner }}
          serverId={null}
          subject={t('card.reportSubject', { name: reporting.name, id: reporting.id })}
          onClose={() => setReporting(null)}
        />
      )}
    </>
  );
}

const requirementOrder: DiscoveryRequirement[] = ['members', 'description', 'rules', 'automod', 'ownerAge'];
const requirementLinks: Partial<Record<DiscoveryRequirement, string>> = { description: '', rules: '', automod: 'automod', members: 'invites' };

function DiscoverySettingsForm({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('discovery');
  const key = [...discoveryKey, 'settings', server.id];
  const query = useQuery({ queryKey: key, queryFn: () => api<DiscoverySettingsResponse>(`/api/servers/${server.id}/discovery`) });
  const [draft, setDraft] = useState<{ enabled: boolean; tags: DiscoveryTag[]; language: DiscoveryLanguage } | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (body: NonNullable<typeof draft>) => api<DiscoverySettingsResponse>(`/api/servers/${server.id}/discovery`, { method: 'PUT', body }),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data);
      setDraft(null);
      setSaved(true);
    },
  });
  if (query.isPending) return <p className="text-sm text-muted">{t('page.loading')}</p>;
  if (query.isError) return <FormError message={query.error.message} />;
  const { settings, unmet, memberCount } = query.data;
  const values = draft ?? { enabled: settings.enabled, tags: settings.tags, language: settings.language };
  const edit = (patch: Partial<typeof values>) => {
    setSaved(false);
    save.reset();
    setDraft({ ...values, ...patch });
  };
  const ready = unmet.length === 0;
  const tagsError = values.enabled && values.tags.length === 0 ? t('settings.pickTag') : undefined;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!tagsError) save.mutate(values);
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      {settings.delisted && (
        <p role="alert" className="rounded-md border border-danger/50 px-3 py-2 text-sm text-danger">
          {t('settings.delisted')}
        </p>
      )}
      <section aria-labelledby="discovery-requirements" className="flex flex-col gap-2">
        <h3 id="discovery-requirements" className="text-sm font-semibold">
          {t('settings.requirements')}
        </h3>
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {requirementOrder.map((requirement) => {
            const met = !unmet.includes(requirement);
            const link = requirementLinks[requirement];
            return (
              <li key={requirement} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span aria-hidden className={`flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${met ? 'bg-success/15 text-success' : 'bg-raised text-faint'}`}>
                  {met ? '✓' : '·'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={met ? 'text-muted' : 'text-text'}>
                    {t(`requirements.${requirement}`, { count: DISCOVERY_MIN_MEMBERS, days: DISCOVERY_OWNER_MIN_DAYS, current: memberCount })}
                  </span>
                  <span className="sr-only">{met ? t('settings.met') : t('settings.unmet')}</span>
                </span>
                {!met && link !== undefined && (
                  <Link to={`/app/servers/${server.id}/settings${link ? `/${link}` : ''}`} className="shrink-0 text-sm text-accent hover:underline">
                    {t('settings.fix')}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <Switch
        label={t('settings.enabled')}
        description={ready || values.enabled ? t('settings.enabledHint') : t('settings.enabledBlocked')}
        checked={values.enabled}
        disabled={settings.delisted || (!ready && !values.enabled)}
        onChange={(e) => edit({ enabled: e.target.checked })}
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-1 text-sm font-medium text-muted">{t('settings.tags', { max: DISCOVERY_MAX_TAGS })}</legend>
        <div className="flex flex-wrap gap-1.5">
          {discoveryTags.map((tag) => {
            const checked = values.tags.includes(tag);
            return (
              <label
                key={tag}
                className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border border-border px-3 text-sm text-muted has-checked:border-accent/60 has-checked:bg-accent-soft has-checked:text-text has-disabled:cursor-not-allowed has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-focus"
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={checked}
                  disabled={!checked && values.tags.length >= DISCOVERY_MAX_TAGS}
                  onChange={() => edit({ tags: checked ? values.tags.filter((v) => v !== tag) : [...values.tags, tag] })}
                />
                {t(`tags.${tag}`)}
              </label>
            );
          })}
        </div>
        <FormError message={tagsError} />
      </fieldset>
      <div className="max-w-xs">
        <SelectField label={t('settings.language')} value={values.language} onChange={(e) => edit({ language: e.target.value as DiscoveryLanguage })}>
          {discoveryLanguages.map((code) => (
            <option key={code} value={code}>
              {t(`languages.${code}`)}
            </option>
          ))}
        </SelectField>
      </div>
      <SaveBar dirty={draft !== null} saved={saved} pending={save.isPending} error={save.error?.message ?? null} onReset={() => setDraft(null)} />
    </form>
  );
}

export function ServerDiscoverySettings() {
  const { t } = useTranslation('discovery');
  return (
    <Gate path="discovery">
      {(server) => (
        <Section title={t('settings.title')} description={t('settings.description')}>
          <DiscoverySettingsForm server={server} />
        </Section>
      )}
    </Gate>
  );
}

export function VanitySettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation('discovery');
  const key = ['vanity', serverId];
  const query = useQuery({ queryKey: key, queryFn: async () => (await api<VanityResponse>(`/api/servers/${serverId}/vanity`)).vanity });
  const [input, setInput] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [removing, setRemoving] = useState(false);
  const clipboard = useCopy();
  const save = useMutation({
    mutationFn: (code: string) => api<VanityResponse>(`/api/servers/${serverId}/vanity`, { method: 'PUT', body: { code } }),
    onSuccess: ({ vanity }) => {
      queryClient.setQueryData(key, vanity);
      setInput(null);
    },
    onError: (err) => setError(err instanceof ApiError ? (err.fields?.code ?? err.message) : err.message),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${serverId}/vanity`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.setQueryData(key, null);
      setRemoving(false);
    },
  });
  const current = query.data?.code ?? '';
  const value = input ?? current;
  const normalized = normalizeVanityCode(value);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = setVanitySchema.safeParse({ code: value });
    setError(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) save.mutate(parsed.data.code);
  }

  return (
    <Section sub title={t('vanity.title')} description={t('vanity.description', { hours: VANITY_COOLDOWN_HOURS })}>
      {query.isError ? (
        <FormError message={query.error.message} />
      ) : (
        <form noValidate onSubmit={submit} className="flex max-w-xl flex-col gap-2">
          <label htmlFor="vanity-code" className="text-sm font-medium text-muted">
            {t('vanity.label')}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div
              className={`flex min-w-0 flex-1 items-center rounded-md border bg-field focus-within:outline-2 focus-within:outline-focus ${error ? 'border-danger' : 'border-field-border hover:border-muted'}`}
            >
              <span className="shrink-0 pl-3 text-sm text-faint">{`${location.host}/invite/`}</span>
              <input
                id="vanity-code"
                className={`${inputClass} min-w-0 border-0 bg-transparent pl-0.5 outline-none hover:border-0`}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={VANITY_MAX + 8}
                disabled={query.isPending}
                value={value}
                aria-invalid={error ? true : undefined}
                aria-describedby="vanity-hint"
                onChange={(e) => {
                  setError(undefined);
                  save.reset();
                  setInput(e.target.value);
                }}
              />
            </div>
            <button type="submit" className={primaryButton} disabled={save.isPending || !value.trim() || normalized === current}>
              {t('vanity.save')}
            </button>
          </div>
          <p id="vanity-hint" className="text-xs text-faint">
            {value && normalized !== value.trim() ? t('vanity.normalized', { code: normalized }) : t('vanity.hint')}
          </p>
          <FormError message={error} />
          {query.data && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="text-xs text-faint">{t('vanity.uses', { count: query.data.uses })}</span>
              <button type="button" className={ghostButton} onClick={() => clipboard.copy('vanity', inviteLink(query.data!.code))}>
                {clipboard.copied === 'vanity' ? t('vanity.copied') : t('vanity.copy')}
              </button>
              <button type="button" className={ghostButton} onClick={() => setRemoving(true)}>
                {t('vanity.remove')}
              </button>
            </div>
          )}
          <FormError message={clipboard.error} />
        </form>
      )}
      {removing && query.data && (
        <ConfirmDialog
          title={t('vanity.removeTitle')}
          message={t('vanity.removeMessage', { hours: VANITY_COOLDOWN_HOURS })}
          confirmLabel={t('vanity.remove')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setRemoving(false)}
        />
      )}
    </Section>
  );
}

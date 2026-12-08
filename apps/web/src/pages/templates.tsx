import {
  TEMPLATE_DESCRIPTION_MAX,
  templateDetailsSchema,
  type ServerDetail,
  type ServerTemplateInfo,
  type ServerTemplateResponse,
  type TemplatePreviewResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { formatDateTime } from '../format';
import {
  ConfirmDialog,
  dangerGhostButton,
  Field,
  FormError,
  ghostButton,
  issuesToFields,
  primaryButton,
  secondaryButton,
  TextareaField,
  useCopy,
  type FieldErrors,
} from '../ui';
import { AddServerDialog, OutlineView } from '../components/createServer';
import { Gate, Section } from './settings';
import { MenuButton } from './shell';

export function TemplateIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 9h16M9 9v11" />
    </svg>
  );
}

export const templateLink = (code: string) => `${location.origin}/template/${encodeURIComponent(code)}`;

export function TemplatePage() {
  const { t } = useTranslation('discovery');
  const { code = '' } = useParams();
  const [creating, setCreating] = useState(false);
  const template = useQuery({
    queryKey: ['template', code],
    queryFn: async () => (await api<TemplatePreviewResponse>(`/api/templates/${encodeURIComponent(code)}`)).template,
  });
  const invalid = template.error instanceof ApiError && [400, 404].includes(template.error.status);

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <MenuButton />
        <p className="truncate font-semibold">{t('template.pageTitle')}</p>
      </header>
      <div className="flex min-h-0 flex-1 items-center-safe justify-center overflow-y-auto px-4 py-8">
        <div className="flex w-full max-w-2xl flex-col gap-6 rounded-lg border border-border bg-surface px-6 py-6">
          {template.isPending && <p className="text-sm text-muted">{t('page.loading')}</p>}
          {invalid && (
            <div className="flex flex-col items-center gap-3 text-center">
              <p>{t('template.invalid')}</p>
              <Link to="/app" className={secondaryButton}>
                {t('template.goHome')}
              </Link>
            </div>
          )}
          {template.isError && !invalid && <FormError message={template.error.message} />}
          {template.data && (
            <>
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-semibold tracking-wide text-faint uppercase">{t('template.kicker')}</p>
                <h1 className="text-xl font-semibold break-words">{template.data.name}</h1>
                {template.data.description && <p className="text-sm break-words whitespace-pre-line text-muted">{template.data.description}</p>}
                <p className="text-xs text-faint">
                  {t('template.used', { count: template.data.usageCount })} · {t('template.synced', { date: formatDateTime(template.data.syncedAt) })}
                </p>
              </div>
              <OutlineView outline={template.data.outline} />
              <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-faint">{t('template.notIncluded')}</p>
                <button type="button" className={`${primaryButton} shrink-0`} onClick={() => setCreating(true)}>
                  {t('template.use')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {creating && template.data && <AddServerDialog template={template.data} onClose={() => setCreating(false)} />}
    </>
  );
}

function TemplateForm({
  serverId,
  template,
  onDone,
}: {
  serverId: string;
  template: ServerTemplateInfo | null;
  onDone: (template: ServerTemplateInfo) => void;
}) {
  const { t } = useTranslation('discovery');
  const [values, setValues] = useState({ name: template?.name ?? '', description: template?.description ?? '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useMutation({
    mutationFn: (body: unknown) =>
      api<ServerTemplateResponse>(`/api/servers/${serverId}/template`, { method: template ? 'PATCH' : 'POST', body }),
    onSuccess: ({ template: saved }) => saved && onDone(saved),
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    save.reset();
    const parsed = templateDetailsSchema.safeParse(values);
    setErrors(parsed.success ? {} : issuesToFields(parsed.error.issues));
    if (parsed.success) save.mutate(parsed.data);
  }

  return (
    <form noValidate onSubmit={submit} className="flex max-w-md flex-col gap-3">
      <Field
        label={t('templateSettings.name')}
        autoComplete="off"
        maxLength={60}
        value={values.name}
        onChange={(e) => setValues({ ...values, name: e.target.value })}
        error={errors.name}
      />
      <TextareaField
        label={t('templateSettings.descriptionLabel')}
        rows={3}
        maxLength={TEMPLATE_DESCRIPTION_MAX}
        value={values.description}
        onChange={(e) => setValues({ ...values, description: e.target.value })}
        error={errors.description}
      />
      <FormError message={Object.keys(errors).length === 0 ? save.error?.message : null} />
      <div>
        <button type="submit" className={primaryButton} disabled={save.isPending}>
          {template ? t('templateSettings.save') : t('templateSettings.create')}
        </button>
      </div>
    </form>
  );
}

function TemplateSettings({ server }: { server: ServerDetail }) {
  const { t } = useTranslation('discovery');
  const key = ['template', 'server', server.id];
  const query = useQuery({ queryKey: key, queryFn: async () => (await api<ServerTemplateResponse>(`/api/servers/${server.id}/template`)).template });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const clipboard = useCopy();
  const set = (template: ServerTemplateInfo | null) => queryClient.setQueryData(key, template);
  const sync = useMutation({
    mutationFn: () => api<ServerTemplateResponse>(`/api/servers/${server.id}/template/sync`, { method: 'POST' }),
    onSuccess: ({ template }) => set(template),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${server.id}/template`, { method: 'DELETE' }),
    onSuccess: () => {
      set(null);
      setDeleting(false);
    },
  });
  const template = query.data;

  return (
    <Section title={t('templateSettings.title')} description={t('templateSettings.description')}>
      <ul className="flex flex-col gap-1 text-sm text-muted">
        <li>{t('templateSettings.included')}</li>
        <li>{t('templateSettings.excluded')}</li>
      </ul>
      {query.isPending && <p className="text-sm text-muted">{t('page.loading')}</p>}
      {query.isError && <FormError message={query.error.message} />}
      {query.isSuccess && !template && <TemplateForm serverId={server.id} template={null} onDone={set} />}
      {template && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 rounded-md border border-border px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{template.name}</p>
              {template.description && <p className="text-sm break-words text-muted">{template.description}</p>}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="min-w-0 flex-1 truncate rounded-sm bg-sunken px-2 py-1.5 text-sm">{templateLink(template.code)}</code>
              <button type="button" className={secondaryButton} onClick={() => clipboard.copy('template', templateLink(template.code))}>
                {clipboard.copied === 'template' ? t('vanity.copied') : t('templateSettings.copy')}
              </button>
            </div>
            <p className="text-xs text-faint">
              {t('template.used', { count: template.usageCount })} · {t('template.synced', { date: formatDateTime(template.syncedAt) })}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={primaryButton} disabled={sync.isPending} onClick={() => sync.mutate()}>
                {sync.isPending ? t('templateSettings.syncing') : t('templateSettings.sync')}
              </button>
              <Link to={`/template/${template.code}`} className={secondaryButton}>
                {t('templateSettings.preview')}
              </Link>
              <button type="button" className={ghostButton} onClick={() => setEditing((open) => !open)} aria-expanded={editing}>
                {t('templateSettings.edit')}
              </button>
              <button type="button" className={dangerGhostButton} onClick={() => setDeleting(true)}>
                {t('templateSettings.delete')}
              </button>
            </div>
            <p role="status" className="text-sm text-success">
              {sync.isSuccess && t('templateSettings.synced')}
            </p>
            <FormError message={sync.error?.message ?? clipboard.error} />
          </div>
          {editing && (
            <TemplateForm
              key={template.syncedAt + template.name}
              serverId={server.id}
              template={template}
              onDone={(saved) => {
                set(saved);
                setEditing(false);
              }}
            />
          )}
        </div>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('templateSettings.deleteTitle')}
          message={t('templateSettings.deleteMessage')}
          confirmLabel={t('templateSettings.delete')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDeleting(false)}
        />
      )}
    </Section>
  );
}

export function ServerTemplateSettings() {
  return <Gate path="template">{(server) => <TemplateSettings server={server} />}</Gate>;
}

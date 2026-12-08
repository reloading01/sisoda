import {
  createServerSchema,
  discordTemplateCodeSchema,
  displayNameOf,
  SERVER_DESCRIPTION_MAX,
  SERVER_ICON_MAX_BYTES,
  SERVER_ICON_TYPES,
  serverTemplates,
  type DiscordTemplatePreviewResponse,
  type ServerDetail,
  type ServerDetailResponse,
  type ServerResponse,
  type ServerTemplate,
  type TemplateOutline,
  type TemplatePreview,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { api, queryClient, useCurrentUser } from '../api';
import { serverKeys, upsertServer } from '../servers';
import { Dialog, DialogActions, Field, FormError, groupCard, groupRow, issuesToFields, primaryButton, secondaryButton, ServerIcon, TextareaField, type FieldErrors } from '../ui';
import { ChevronIcon, HashIcon, SpeakerIcon } from '../icons';
import { formValues, InviteDialog, inviteCodeFrom, serverFieldErrors } from './dialogs';
import { CroppedPreview, cropField, useImageCrop, type Crop } from './imageCrop';

type Step = 'template' | 'identity' | 'about' | 'join' | 'templateCode' | 'discord';
type DiscordTemplate = DiscordTemplatePreviewResponse['template'];

function useObjectUrl(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setUrl(null);
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url;
}

function templateCodeFrom(input: string) {
  const value = input.trim();
  const code = /\/template\/([^/?#\s]+)/.exec(value)?.[1] ?? value;
  return /^[A-Za-z0-9]{1,64}$/.test(code) ? code.toLowerCase() : null;
}

// Pasting an invite to join, or a template link to build from it.
function CodeStep({ kind, onBack, onClose }: { kind: 'invite' | 'template'; onBack: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { t: td } = useTranslation('discovery');
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const invite = kind === 'invite';

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const raw = formValues(e.currentTarget).code ?? '';
    const code = invite ? inviteCodeFrom(raw) : templateCodeFrom(raw);
    if (!code) return setError(invite ? t('dialogs.invalidInvite') : td('template.invalidCode'));
    onClose();
    navigate(invite ? `/invite/${code}` : `/template/${code}`);
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-sm text-muted">{invite ? t('createServer.joinHint') : td('template.codeHint')}</p>
      <Field
        label={invite ? t('dialogs.inviteLinkOrCode') : td('template.codeLabel')}
        name="code"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        autoFocus
        error={error ?? undefined}
      />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onBack}>
          {t('createServer.back')}
        </button>
        <button type="submit" className={primaryButton}>
          {invite ? t('dialogs.join') : td('template.open')}
        </button>
      </DialogActions>
    </form>
  );
}

export function OutlineView({ outline }: { outline: TemplateOutline }) {
  const { t } = useTranslation('discovery');
  const channel = (c: TemplateOutline['channels'][number], index: number) => (
    <li key={index} className="flex min-w-0 items-center gap-1.5 py-0.5 text-sm text-muted">
      <span className="shrink-0 text-faint [&>svg]:size-4">{c.type === 'VOICE' ? <SpeakerIcon /> : <HashIcon />}</span>
      <span className="truncate">{c.name}</span>
    </li>
  );
  return (
    <div className="grid gap-6 text-left sm:grid-cols-[3fr_2fr]">
      <section aria-label={t('template.channels')} className="flex min-w-0 flex-col gap-3">
        <h2 className="text-xs font-semibold tracking-wide text-faint uppercase">{t('template.channels')}</h2>
        {outline.channels.length > 0 && <ul>{outline.channels.map(channel)}</ul>}
        {outline.categories.map((category, index) => (
          <div key={index} className="min-w-0">
            <p className="truncate text-xs font-semibold text-muted uppercase">{category.name}</p>
            <ul className="mt-1 pl-1">{category.channels.map(channel)}</ul>
          </div>
        ))}
      </section>
      <section aria-label={t('template.roles')} className="flex min-w-0 flex-col gap-3">
        <h2 className="text-xs font-semibold tracking-wide text-faint uppercase">{t('template.roles')}</h2>
        {outline.roles.length === 0 ? (
          <p className="text-sm text-muted">{t('template.noRoles')}</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {outline.roles.map((role, index) => (
              <li key={index} className="flex max-w-full items-center gap-1.5 rounded-sm bg-raised px-2 py-0.5 text-sm">
                <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: role.color ?? 'var(--color-faint)' }} />
                <span className="truncate">{role.name}</span>
              </li>
            ))}
          </ul>
        )}
        <ul className="flex flex-col gap-1 text-sm text-muted">
          <li>{outline.rulesText ? t('template.hasRules') : t('template.noRules')}</li>
          {outline.automodRuleCount > 0 && <li>{t('template.automod', { count: outline.automodRuleCount })}</li>}
        </ul>
      </section>
    </div>
  );
}

// Discord templates carry the layout only; the preview shows what will come over before the name is chosen.
function DiscordStep({
  imported,
  onPreview,
  onBack,
  onNext,
}: {
  imported: DiscordTemplate | null;
  onPreview: (template: DiscordTemplate | null) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const { t } = useTranslation();
  const { t: td } = useTranslation('discovery');
  const [invalid, setInvalid] = useState(false);
  const preview = useMutation({
    mutationFn: async (code: string) => (await api<DiscordTemplatePreviewResponse>(`/api/discord-templates/${encodeURIComponent(code)}`)).template,
    onSuccess: onPreview,
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = discordTemplateCodeSchema.safeParse(formValues(e.currentTarget).link ?? '');
    setInvalid(!parsed.success);
    preview.reset();
    onPreview(null);
    if (parsed.success) preview.mutate(parsed.data);
  }

  return (
    <div className="flex flex-col gap-4">
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-muted">{td('discordImport.hint')}</p>
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field
              label={td('discordImport.label')}
              name="link"
              placeholder="https://discord.new/…"
              defaultValue={imported ? `https://discord.new/${imported.code}` : undefined}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          </div>
          <button type="submit" className={`${imported ? secondaryButton : primaryButton} shrink-0`} disabled={preview.isPending}>
            {preview.isPending ? td('discordImport.loading') : td('discordImport.preview')}
          </button>
        </div>
        <FormError message={invalid ? td('discordImport.invalid') : preview.error?.message} />
      </form>
      {imported && (
        <section aria-label={td('discordImport.previewLabel')} className="flex flex-col gap-4 border-t border-border pt-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold tracking-wide text-faint uppercase">{td('discordImport.kicker')}</p>
            <p className="truncate font-semibold">{imported.name}</p>
          </div>
          <OutlineView outline={imported.outline} />
        </section>
      )}
      <p className="text-xs text-faint">{td('discordImport.notIncluded')}</p>
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onBack}>
          {t('createServer.back')}
        </button>
        <button type="button" className={primaryButton} disabled={!imported} onClick={onNext}>
          {t('createServer.next')}
        </button>
      </DialogActions>
    </div>
  );
}

// With a shared template the starter step is skipped and its rules are offered as the starting text.
export function AddServerDialog({ onClose, template: shared }: { onClose: () => void; template?: TemplatePreview }) {
  const { t } = useTranslation();
  const { t: td } = useTranslation('discovery');
  const me = useCurrentUser();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(shared ? 'identity' : 'template');
  const [imported, setImported] = useState<DiscordTemplate | null>(null);
  const steps: Step[] = shared
    ? ['identity', 'about']
    : step === 'discord' || imported
      ? ['discord', 'identity', 'about']
      : ['template', 'identity', 'about'];
  const [template, setTemplate] = useState<ServerTemplate>('custom');
  const [name, setName] = useState(() => shared?.name ?? t('createServer.defaultName', { name: displayNameOf(me) }));
  const [description, setDescription] = useState('');
  const [rules, setRules] = useState(shared?.outline.rulesText ?? '');
  const [icon, setIcon] = useState<{ file: File; area: Crop } | null>(null);
  const [crop, cropDialog] = useImageCrop('square');
  const [iconError, setIconError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // Set once the server exists: the wizard hands over to the invite dialog.
  const [created, setCreated] = useState<ServerDetail | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const iconUrl = useObjectUrl(icon?.file ?? null);

  const create = useMutation({
    mutationFn: async () => {
      const body = createServerSchema.parse({ name, description, rulesText: rules, template, templateCode: shared?.code, discordTemplate: imported?.code });
      const { server } = await api<ServerDetailResponse>('/api/servers', { method: 'POST', body });
      queryClient.setQueryData(serverKeys.detail(server.id), server);
      upsertServer(server);
      if (icon) {
        const form = new FormData();
        form.append('crop', cropField(icon.area));
        form.append('icon', icon.file);
        // The server already exists, so a failed upload is reported without undoing it.
        try {
          upsertServer((await api<ServerResponse>(`/api/servers/${server.id}/icon`, { method: 'PUT', body: form })).server);
        } catch (err) {
          setUploadError(err instanceof Error ? err.message : String(err));
        }
      }
      return server;
    },
    onSuccess: (server) => {
      navigate(`/app/servers/${server.id}`);
      setCreated(server);
    },
  });
  const createErrors = create.error ? serverFieldErrors(create.error, ['name', 'description', 'rulesText']) : null;

  async function pickIcon(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!(SERVER_ICON_TYPES as readonly string[]).includes(file.type)) return setIconError(t('serverSettings.iconType'));
    if (file.size > SERVER_ICON_MAX_BYTES) {
      return setIconError(t('serverSettings.iconSize', { mb: SERVER_ICON_MAX_BYTES / 1024 / 1024 }));
    }
    setIconError(null);
    const area = await crop(file);
    if (area) setIcon({ file, area });
  }

  function validate(fields: string[]) {
    const parsed = createServerSchema.safeParse({ name, description, rulesText: rules, template });
    const errors = parsed.success ? {} : issuesToFields(parsed.error.issues);
    const relevant = Object.fromEntries(Object.entries(errors).filter(([key]) => fields.includes(key)));
    setFieldErrors(relevant);
    return Object.keys(relevant).length === 0;
  }

  function submitIdentity(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (validate(['name'])) setStep('about');
  }

  function submitAbout(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    create.reset();
    if (validate(['name', 'description', 'rulesText'])) create.mutate();
  }

  if (created) {
    if (uploadError) {
      return (
        <Dialog onClose={onClose} title={t('createServer.title')}>
          <FormError message={t('createServer.iconFailed', { reason: uploadError })} />
          <DialogActions>
            <button type="button" className={primaryButton} onClick={() => setUploadError(null)}>
              {t('createServer.continue')}
            </button>
          </DialogActions>
        </Dialog>
      );
    }
    return <InviteDialog serverId={created.id} onClose={onClose} />;
  }

  const index = steps.indexOf(step);
  const title =
    step === 'join'
      ? t('dialogs.haveInvite')
      : step === 'templateCode'
        ? td('template.haveCode')
        : step === 'discord'
          ? td('discordImport.title')
          : shared && step === 'identity'
            ? td('template.createTitle')
            : t(`createServer.titles.${step}`);

  return (
    <Dialog onClose={onClose} title={title} wide={step === 'discord'}>
      {index >= 0 && <p className="-mt-1 mb-3 text-xs text-faint">{t('createServer.step', { current: index + 1, total: steps.length })}</p>}

      {step === 'template' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">{t('createServer.templateHint')}</p>
          <ul className={groupCard}>
            {serverTemplates.map((option) => (
              <li key={option}>
                <button
                  type="button"
                  onClick={() => {
                    setTemplate(option);
                    setStep('identity');
                  }}
                  className={`${groupRow} group/row hover:bg-hover`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(`createServer.templates.${option}.name`)}</span>
                    <span className="block text-xs text-faint">{t(`createServer.templates.${option}.hint`)}</span>
                  </span>
                  <span className="-rotate-90 text-faint transition-colors group-hover/row:text-text">
                    <ChevronIcon open />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-col items-center gap-2 border-t border-border pt-4">
            <p className="text-sm text-muted">{t('dialogs.haveInvite')}</p>
            <button type="button" className={secondaryButton} onClick={() => setStep('join')}>
              {t('createServer.joinInstead')}
            </button>
            <button type="button" className="text-sm text-muted hover:text-text hover:underline" onClick={() => setStep('templateCode')}>
              {td('template.haveCode')}
            </button>
            <button type="button" className="text-sm text-muted hover:text-text hover:underline" onClick={() => setStep('discord')}>
              {td('discordImport.open')}
            </button>
          </div>
        </div>
      )}

      {step === 'join' && <CodeStep kind="invite" onBack={() => setStep('template')} onClose={onClose} />}
      {step === 'templateCode' && <CodeStep kind="template" onBack={() => setStep('template')} onClose={onClose} />}
      {step === 'discord' && (
        <DiscordStep
          imported={imported}
          onPreview={(template) => {
            setImported(template);
            if (template) setName(template.name);
          }}
          onBack={() => {
            setImported(null);
            setName(t('createServer.defaultName', { name: displayNameOf(me) }));
            setStep('template');
          }}
          onNext={() => setStep('identity')}
        />
      )}

      {step === 'identity' && (
        <form noValidate onSubmit={submitIdentity} className="flex flex-col gap-4">
          <p className="text-sm text-muted">{t('createServer.identityHint')}</p>
          <div className="flex items-center gap-4">
            {cropDialog}
            {icon && iconUrl ? (
              <CroppedPreview src={iconUrl} crop={icon.area} className="size-16 shrink-0 rounded-xl" />
            ) : (
              <ServerIcon server={{ name: name.trim() || '?', iconUrl }} large />
            )}
            <div className="flex flex-col items-start gap-2">
              <div className="flex flex-wrap gap-2">
                <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus`}>
                  {icon ? t('createServer.changeLogo') : t('createServer.uploadLogo')}
                  <input type="file" accept={SERVER_ICON_TYPES.join(',')} className="sr-only" onChange={(e) => void pickIcon(e)} />
                </label>
                {icon && (
                  <button type="button" className={secondaryButton} onClick={() => setIcon(null)}>
                    {t('createServer.removeLogo')}
                  </button>
                )}
              </div>
              <p className="text-xs text-faint">{t('createServer.logoHint')}</p>
            </div>
          </div>
          <FormError message={iconError} />
          <Field
            label={t('dialogs.serverName')}
            name="name"
            autoComplete="off"
            autoFocus
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={fieldErrors.name}
          />
          <div className="flex items-center gap-2 rounded-lg bg-sunken px-3 py-2">
            <ServerIcon server={{ name: name.trim() || '?', iconUrl }} />
            <span className="min-w-0">
              <span className="block text-xs text-faint">{t('createServer.preview')}</span>
              <span className="block truncate text-sm font-medium">{name.trim() || '…'}</span>
            </span>
          </div>
          <DialogActions>
            <button type="button" className={secondaryButton} onClick={() => (shared ? onClose() : setStep(imported ? 'discord' : 'template'))}>
              {shared ? t('actions.cancel') : t('createServer.back')}
            </button>
            <button type="submit" className={primaryButton}>
              {t('createServer.next')}
            </button>
          </DialogActions>
        </form>
      )}

      {step === 'about' && (
        <form noValidate onSubmit={submitAbout} className="flex flex-col gap-4">
          <TextareaField
            label={t('createServer.description')}
            hint={t('createServer.descriptionHint', { max: SERVER_DESCRIPTION_MAX })}
            name="description"
            rows={3}
            maxLength={SERVER_DESCRIPTION_MAX}
            autoFocus
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            error={fieldErrors.description ?? createErrors?.fields.description}
          />
          <TextareaField
            label={t('createServer.rules')}
            hint={t('createServer.rulesHint')}
            name="rulesText"
            rows={5}
            maxLength={4000}
            value={rules}
            onChange={(e) => setRules(e.target.value)}
            error={fieldErrors.rulesText ?? createErrors?.fields.rulesText}
          />
          {imported && <p className="text-xs text-faint">{td('discordImport.historyLater')}</p>}
          <FormError message={createErrors?.fields.name ?? createErrors?.message} />
          <DialogActions>
            <button type="button" className={secondaryButton} disabled={create.isPending} onClick={() => setStep('identity')}>
              {t('createServer.back')}
            </button>
            <button type="submit" className={primaryButton} disabled={create.isPending}>
              {create.isPending ? t('createServer.creating') : t('createServer.create')}
            </button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

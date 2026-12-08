import {
  BUILTIN_EXPRESSIONS_ID,
  hasPermission,
  Permission,
  STICKER_MAX_BYTES,
  stickerFieldsSchema,
  STICKERS_PER_SERVER,
  type Message,
  type ServerSticker,
} from '@sisoda/shared';
import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaAppearance } from '../appearance';
import { api, ApiError, queryClient } from '../api';
import { EmojiPopover, useExpressions } from '../emoji';
import { serverKeys, useServer, useServers } from '../servers';
import { Link } from 'react-router';
import { AnimatedImage, ConfirmDialog, dangerGhostButton, Dialog, DialogActions, escapeHandledElsewhere, Field, FormError, ghostButton, inputClass, issuesToFields, primaryButton, secondaryButton, ServerIcon, type FieldErrors, EmptyState } from '../ui';
import { UploadIcon } from '../icons';
import { Gate, Section } from './settings';

const stickerTypes = ['image/png', 'image/apng', 'image/webp', 'image/gif'];

const stickersQuery = (serverId: string) => ({
  queryKey: serverKeys.stickers(serverId),
  queryFn: async () => (await api<{ stickers: ServerSticker[] }>(`/api/servers/${serverId}/stickers`)).stickers,
});

const useServerStickers = (serverId: string) => useQuery(stickersQuery(serverId));

export function StickerIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" aria-hidden>
      <path d="M21 12.5V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7.5z" />
      <path d="M21 12.5h-6.5a2 2 0 0 0-2 2V21" />
      <path d="M8.5 14.5s1.2 1.5 3.5 1.5" strokeLinecap="round" />
      <path d="M9 9h.01M15 9h.01" strokeLinecap="round" strokeWidth={2.5} />
    </svg>
  );
}

const matches = (sticker: ServerSticker, query: string) =>
  !query ||
  sticker.emoji === query ||
  [sticker.name, sticker.description ?? ''].some((text) => text.toLocaleLowerCase('tr-TR').includes(query));

// The composer's sticker shelf: this server's stickers to send, then the viewer's other servers'
// stickers, shown dimmed because they can only be sent where they belong.
// Stickers of every server the user is in, the current one (null in DMs) first; all of them can be sent here.
export function StickerPanel({ serverId, disabled, onPick, onClose }: {
  serverId: string | null;
  disabled: boolean;
  onPick: (sticker: ServerSticker) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('expressions');
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase('tr-TR');
  const servers = useServers().data ?? [];
  const ordered = [...servers.filter((s) => s.id === serverId), ...servers.filter((s) => s.id !== serverId)];
  const lists = useQueries({ queries: ordered.map((s) => ({ ...stickersQuery(s.id), staleTime: 60_000 })) });
  const builtIn = useExpressions().data?.find((s) => s.id === BUILTIN_EXPRESSIONS_ID);
  const sections = [
    ...ordered.map((server, i) => ({ server, stickers: (lists[i]?.data ?? []).filter((s) => matches(s, query)) })),
    ...(builtIn ? [{ server: builtIn, stickers: builtIn.stickers.filter((s) => matches(s, query)) }] : []),
  ].filter((section) => section.server.id === serverId || section.stickers.length > 0);
  const own = serverId ? lists[0] : undefined;
  const current = useServer(serverId ?? '', !!serverId).data;
  const canManage = !!current && hasPermission(current.permissions, Permission.MANAGE_EMOJIS);
  const loading = lists.some((list) => list.isPending);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Element;
      if (!panel.current?.contains(target) && !target.closest('[data-sticker-toggle]') && !target.closest('dialog[open]')) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={t('stickers.title')}
      className="absolute right-4 bottom-full z-20 mb-2 flex h-[min(28rem,65dvh)] w-[min(24rem,calc(100%-2rem))] flex-col gap-2 rounded-lg border border-border bg-raised p-2 shadow-pop max-sm:left-4 max-sm:w-auto"
    >
      <input
        type="search"
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={t('stickers.search')}
        aria-label={t('stickers.search')}
        className={inputClass}
      />
      <FormError message={own?.error?.message} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {!serverId && !loading && sections.length === 0 && (
          <EmptyState compact icon={<StickerIcon />} title={query ? t('stickers.noMatch') : t('stickers.noneAnywhere')} />
        )}
        {sections.map(({ server, stickers }) => {
          const current = server.id === serverId;
          return (
            <section key={server.id} aria-label={server.name} className="flex flex-col gap-1.5">
              <h3 className="sticky top-0 z-10 flex items-center gap-2 bg-raised py-1 text-xs font-semibold text-faint">
                <ServerIcon server={server} tiny />
                <span className="min-w-0 truncate">{server.name}</span>
              </h3>
              {current && own?.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
              {current && own?.data && stickers.length === 0 && (
                <EmptyState
                  compact
                  icon={<StickerIcon />}
                  title={query ? t('stickers.noMatch') : t('stickers.empty')}
                  action={
                    !query &&
                    canManage && (
                      <Link to={`/app/servers/${server.id}/settings/stickers`} className={secondaryButton} onClick={onClose}>
                        {t('stickers.upload')}
                      </Link>
                    )
                  }
                />
              )}
              <ul className="grid grid-cols-4 gap-1">
                {stickers.map((sticker) => (
                  <li key={sticker.id}>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={t('stickers.send', { name: sticker.name })}
                      title={sticker.description ? `${sticker.name} · ${sticker.description}` : sticker.name}
                      onClick={() => onPick(sticker)}
                      className="flex aspect-square w-full items-center justify-center rounded-md p-1 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                    >
                      <img src={sticker.url} alt="" loading="lazy" className="size-full object-contain" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

// Drawn without a bubble, like a large emoji; a deleted sticker leaves a quiet placeholder.
export function MessageStickerView({ sticker }: { sticker: NonNullable<Message['sticker']> }) {
  const { autoplayStickers } = useMediaAppearance();
  const { t } = useTranslation('expressions');
  const [broken, setBroken] = useState(false);
  if (!sticker.url || broken) {
    return (
      <p className="mt-1 inline-flex items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 text-sm text-faint italic">
        <StickerIcon />
        {t('stickers.deleted')}
      </p>
    );
  }
  return (
    <AnimatedImage
      still={!autoplayStickers}
      src={sticker.url}
      alt={sticker.name}
      title={sticker.name}
      width={160}
      height={160}
      loading="lazy"
      onError={() => setBroken(true)}
      className="mt-1 block size-40 object-contain"
    />
  );
}

// A button showing the chosen emoji that opens the emoji picker; unicode emoji only.
export function EmojiField({ label, value, placeholder, error, onChange }: {
  label: string;
  value: string | null;
  placeholder: string;
  error?: string | undefined;
  onChange: (emoji: string) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-muted">{label}</span>
      <button
        type="button"
        aria-label={value ? `${label}: ${value}` : `${label}: ${placeholder}`}
        aria-invalid={error ? true : undefined}
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        className={`${inputClass} flex w-auto min-w-24 items-center gap-2 text-left`}
      >
        {value ? <span className="text-lg leading-none">{value}</span> : <span className="text-sm text-faint">{placeholder}</span>}
      </button>
      {error && <p className="text-sm text-danger">{error}</p>}
      {anchor && <EmojiPopover anchor={anchor} onClose={() => setAnchor(null)} onSelect={onChange} />}
    </div>
  );
}

function setStickers(serverId: string, update: (stickers: ServerSticker[]) => ServerSticker[]) {
  queryClient.setQueryData<ServerSticker[]>(serverKeys.stickers(serverId), (stickers) => stickers && update(stickers));
}

function StickerFields({ values, errors, onChange }: {
  values: { name: string; emoji: string; description: string };
  errors: FieldErrors;
  onChange: (patch: Partial<{ name: string; emoji: string; description: string }>) => void;
}) {
  const { t } = useTranslation('expressions');
  return (
    <>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Field
            label={t('stickerSettings.name')}
            autoComplete="off"
            maxLength={30}
            value={values.name}
            error={errors.name}
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </div>
        <EmojiField
          label={t('stickerSettings.emoji')}
          value={values.emoji || null}
          placeholder={t('stickerSettings.pickEmoji')}
          error={errors.emoji}
          onChange={(emoji) => onChange({ emoji })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Field
          label={t('stickerSettings.about')}
          autoComplete="off"
          maxLength={100}
          value={values.description}
          error={errors.description}
          onChange={(e) => onChange({ description: e.target.value })}
        />
        <p className="text-xs text-faint">{t('stickerSettings.aboutHint')}</p>
      </div>
    </>
  );
}

function validate(values: { name: string; emoji: string; description: string }, emojiMissing: string) {
  const parsed = stickerFieldsSchema.safeParse(values);
  const errors = parsed.success ? {} : issuesToFields(parsed.error.issues);
  if (!values.emoji) errors.emoji = emojiMissing;
  return { parsed, errors };
}

function EditStickerDialog({ serverId, sticker, onClose }: { serverId: string; sticker: ServerSticker; onClose: () => void }) {
  const { t } = useTranslation('expressions');
  const [values, setValues] = useState({ name: sticker.name, emoji: sticker.emoji, description: sticker.description ?? '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useMutation({
    mutationFn: (body: unknown) =>
      api<{ sticker: ServerSticker }>(`/api/servers/${serverId}/stickers/${sticker.id}`, { method: 'PATCH', body }),
    onSuccess: ({ sticker: saved }) => {
      setStickers(serverId, (list) => list.map((s) => (s.id === saved.id ? saved : s)));
      onClose();
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });
  return (
    <Dialog onClose={onClose} title={t('stickerSettings.editTitle')}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.reset();
          const { parsed, errors: next } = validate(values, t('stickerSettings.emojiRequired'));
          setErrors(next);
          if (parsed.success) save.mutate(values);
        }}
      >
        <div className="flex justify-center rounded-md bg-sunken p-3">
          <img src={sticker.url} alt="" className="size-32 object-contain" />
        </div>
        <StickerFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
        <FormError message={save.error && Object.keys(errors).length === 0 ? save.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button type="submit" className={primaryButton} disabled={save.isPending}>
            {t('actions.save', { ns: 'common' })}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const emptyValues = { name: '', emoji: '', description: '' };

function StickerSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation('expressions');
  const stickers = useServerStickers(serverId);
  const [file, setFile] = useState<File | null>(null);
  const [values, setValues] = useState(emptyValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState<ServerSticker | null>(null);
  const [deleting, setDeleting] = useState<ServerSticker | null>(null);
  const kb = STICKER_MAX_BYTES / 1024;
  const preview = useMemo(() => file && URL.createObjectURL(file), [file]);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  const upload = useMutation({
    mutationFn: (image: File) => {
      const body = new FormData();
      body.append('name', values.name.trim());
      body.append('emoji', values.emoji);
      body.append('description', values.description.trim());
      body.append('sticker', image);
      return api<{ sticker: ServerSticker }>(`/api/servers/${serverId}/stickers`, { method: 'POST', body });
    },
    onSuccess: ({ sticker }) => {
      setStickers(serverId, (list) => (list.some((s) => s.id === sticker.id) ? list : [...list, sticker]));
      setFile(null);
      setValues(emptyValues);
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields ?? {}) : {}),
  });
  const remove = useMutation({
    mutationFn: (sticker: ServerSticker) => api<void>(`/api/servers/${serverId}/stickers/${sticker.id}`, { method: 'DELETE' }),
    onSuccess: (_data, sticker) => {
      setStickers(serverId, (list) => list.filter((s) => s.id !== sticker.id));
      setDeleting(null);
    },
  });

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    upload.reset();
    const problem = !stickerTypes.includes(picked.type)
      ? t('stickerSettings.fileType')
      : picked.size > STICKER_MAX_BYTES
        ? t('stickerSettings.fileTooLarge', { kb })
        : null;
    setFile(problem ? null : picked);
    setErrors(problem ? { sticker: problem } : {});
    if (!problem && !values.name) setValues((v) => ({ ...v, name: picked.name.replace(/\.[^.]+$/, '').slice(0, 30) }));
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    upload.reset();
    const { parsed, errors: next } = validate(values, t('stickerSettings.emojiRequired'));
    if (!file) next.sticker = t('stickerSettings.fileRequired');
    setErrors(next);
    if (file && parsed.success) upload.mutate(file);
  }

  const count = stickers.data?.length ?? 0;
  return (
    <Section title={t('serverSettings.stickers', { ns: 'common' })} description={t('stickerSettings.description')}>
      <form noValidate onSubmit={submit} className="flex max-w-xl flex-col gap-3 sm:flex-row sm:items-start">
        <label
          title={t('stickerSettings.upload')}
          className="flex size-32 shrink-0 cursor-pointer items-center justify-center rounded-md border border-dashed border-field-border bg-field text-faint hover:border-muted hover:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus max-sm:self-center"
        >
          {preview ? <img src={preview} alt="" className="size-28 object-contain" /> : <UploadIcon />}
          <input type="file" accept={stickerTypes.join(',')} className="sr-only" aria-label={t('stickerSettings.upload')} onChange={pick} />
        </label>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <StickerFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} />
          <FormError message={errors.sticker ?? (upload.error && Object.keys(errors).length === 0 ? upload.error.message : null)} />
          <div className="flex items-center gap-3">
            <button type="submit" className={primaryButton} disabled={upload.isPending || count >= STICKERS_PER_SERVER}>
              {t('stickerSettings.add')}
            </button>
            <p className="text-xs text-faint">{t('stickerSettings.fileHint', { kb, max: STICKERS_PER_SERVER })}</p>
          </div>
        </div>
      </form>
      {stickers.isPending && <p className="text-sm text-muted">{t('common.loading', { ns: 'common' })}</p>}
      <FormError message={stickers.error?.message ?? remove.error?.message} />
      {stickers.data?.length === 0 && <EmptyState icon={<StickerIcon />} title={t('stickerSettings.empty')} description={t('stickerSettings.emptyHint')} />}
      {count > 0 && (
        <h3 className="-mb-3 text-xs font-semibold text-faint">{t('stickerSettings.count', { count, max: STICKERS_PER_SERVER })}</h3>
      )}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {[...(stickers.data ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((sticker) => (
            <li key={sticker.id} className="flex flex-col rounded-md border border-border bg-surface">
              <div className="flex aspect-square items-center justify-center p-3">
                <img src={sticker.url} alt="" loading="lazy" className="size-full object-contain" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 border-t border-border px-2 py-1.5">
                <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                  <span aria-hidden>{sticker.emoji}</span>
                  <span className="truncate">{sticker.name}</span>
                </p>
                {sticker.description && <p className="truncate text-xs text-muted">{sticker.description}</p>}
                <div className="-mx-1 mt-auto flex justify-between pt-0.5">
                  <button type="button" className={ghostButton} onClick={() => setEditing(sticker)}>
                    {t('stickerSettings.edit')}
                  </button>
                  <button
                    type="button"
                    className={dangerGhostButton}
                    onClick={() => {
                      remove.reset();
                      setDeleting(sticker);
                    }}
                  >
                    {t('actions.delete', { ns: 'common' })}
                  </button>
                </div>
              </div>
            </li>
          ))}
      </ul>
      {editing && <EditStickerDialog serverId={serverId} sticker={editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDialog
          title={t('stickerSettings.deleteTitle')}
          message={t('stickerSettings.deleteMessage', { name: deleting.name })}
          confirmLabel={t('actions.delete', { ns: 'common' })}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </Section>
  );
}

export function ServerStickerSettings() {
  return <Gate path="stickers">{(server) => <StickerSettings serverId={server.id} />}</Gate>;
}

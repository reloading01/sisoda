import {
  isTextChannelType,
  ATTACHMENT_MAX_BYTES,
  commandPath,
  displayNameOf,
  OPTION_STRING_MAX,
  localize,
  type AttachmentResponse,
  type BotCommandOption,
  type ChannelType,
  type AutocompleteInput,
  type AutocompleteResponse,
  type CommandChoice,
  type CommandLeaf,
  type CommandValueOption,
  type CreateInteractionInput,
  type InteractionResponse,
  type ServerCommandsResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, upload, useMe } from '../api';
import { showInteractionNotice } from '../chat';
import { formatBytes } from '../format';
import { useServer } from '../servers';
import { Field, FormError, primaryButton, secondaryButton, SelectField, type FieldErrors, type MenuItem } from '../ui';
import { CloseIcon, PlugIcon } from '../icons';
import { nameOf, useChat } from './messageContent';

export type ServerCommand = ServerCommandsResponse['commands'][number];

// Commands Sisoda handles itself in every channel; `text` says what may follow the name.
export const builtinCommands = [
  { name: 'ban', text: 'required' },
  { name: 'clear', text: 'required' },
  { name: 'gif', text: 'optional' },
  { name: 'invite', text: 'none' },
  { name: 'kick', text: 'required' },
  { name: 'me', text: 'required' },
  { name: 'nick', text: 'optional' },
  { name: 'poll', text: 'none' },
  { name: 'shrug', text: 'optional' },
  { name: 'slowmode', text: 'required' },
  { name: 'spoiler', text: 'required' },
  { name: 'tableflip', text: 'optional' },
  { name: 'thread', text: 'none' },
  { name: 'timeout', text: 'required' },
  { name: 'tts', text: 'required' },
  { name: 'unflip', text: 'optional' },
] as const;
export type BuiltinCommand = (typeof builtinCommands)[number];

type ServerCommandList = ServerCommandsResponse['commands'];

// Names and descriptions in the interface language where the bot gave them. Subcommand and option names
// stay as registered: the API takes those. The command itself is run by id, so its name may change.
function localizeCommands(commands: ServerCommandList, locale: string): ServerCommandList {
  const option = <T extends BotCommandOption>(o: T): T => ({
    ...o,
    description: localize(o.description, o.descriptionLocalizations, locale),
    ...('choices' in o && o.choices && { choices: o.choices.map((c) => ({ ...c, name: localize(c.name, c.nameLocalizations, locale) })) }),
    ...(o.type === 'subcommand' && { options: o.options.map(option) }),
    ...(o.type === 'subcommandGroup' && { options: o.options.map(option) }),
  });
  return commands.map((c) => ({
    ...c,
    name: localize(c.name, c.nameLocalizations, locale),
    description: localize(c.description, c.descriptionLocalizations, locale),
    options: c.options.map(option),
  }));
}

// type: the slash list (chatInput), or the person and message commands of the right-click menus.
export function useServerCommands(serverId: string | null, channelId: string, type: 'chatInput' | 'user' | 'message' = 'chatInput') {
  const { i18n } = useTranslation();
  return useQuery({
    queryKey: ['commands', serverId, channelId, type],
    queryFn: async () => (await api<ServerCommandsResponse>(`/api/servers/${serverId}/commands?channelId=${channelId}&type=${type}`)).commands,
    select: (commands) => localizeCommands(commands, i18n.language),
    enabled: serverId !== null && channelId !== '',
  });
}

// "Apps" in the right-click menu of a person or a message: the user or message commands of the server's
// bots, run on that target in the current channel.
export function useAppMenuItems(type: 'user' | 'message', serverId: string | null, channelId: string, targetId: string, onError: (message: string) => void): MenuItem[] {
  const { t } = useTranslation('developers');
  const commands = useServerCommands(serverId, channelId, type).data ?? [];
  const run = useMutation({
    mutationFn: (commandId: string) =>
      api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
        method: 'POST',
        body: { type: 'command', commandId, targetId } satisfies CreateInteractionInput,
      }),
    onError: (err) => onError(err.message),
  });
  if (commands.length === 0) return [];
  return [
    {
      label: t('apps.menu'),
      icon: <PlugIcon />,
      separatorBefore: true,
      submenu: commands.map((command) => ({ label: command.name, onSelect: () => run.mutate(command.id) })),
    },
  ];
}

interface EntityChoice {
  value: string;
  label: string;
  // Channels only.
  channelType?: ChannelType;
}

// Members, channels and roles of the current server, as pickers list them.
export function useEntityChoices() {
  const chat = useChat();
  const server = useServer(chat.serverId ?? '', chat.serverId !== null).data;
  const users: EntityChoice[] = [...chat.users.values()]
    .map((user) => ({ value: user.id, label: nameOf(chat, user) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'tr'));
  const channels: EntityChoice[] = (server?.channels ?? []).map((c) => ({
    value: c.id,
    label: isTextChannelType(c.type) ? `#${c.name}` : c.name,
    channelType: c.type,
  }));
  const roles: EntityChoice[] = (server?.roles ?? []).map((r) => ({ value: r.id, label: r.isDefault ? '@everyone' : r.name }));
  return { users, channels, roles };
}

type OptionValue = string | number | boolean;

// Form values are strings; the API wants each option in its own type, within the option's limits.
function toValue(option: CommandValueOption, raw: string, t: TFunction<'developers'>): OptionValue | { error: string } {
  if (option.type === 'boolean') return raw === 'true';
  if (option.type === 'integer' || option.type === 'number') {
    const value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value) || (option.type === 'integer' && !Number.isInteger(value))) {
      return { error: t(option.type === 'integer' ? 'commands.integer' : 'commands.number') };
    }
    const { minValue: min, maxValue: max } = option;
    if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
      if (min !== undefined && max !== undefined) return { error: t('commands.between', { min, max }) };
      return { error: min !== undefined ? t('commands.atLeast', { min }) : t('commands.atMost', { max }) };
    }
    return value;
  }
  if (option.type === 'string') {
    const { minLength: min, maxLength: max } = option;
    if (min !== undefined && raw.length < min) return { error: t('commands.minLength', { count: min }) };
    if (max !== undefined && raw.length > max) return { error: t('commands.maxLength', { count: max }) };
  }
  return raw;
}

interface UploadState {
  name: string;
  size: number;
  progress: number;
  done: boolean;
  error?: string;
}

function AttachmentField({ channelId, label, description, error, autoFocus, onChange, onUploading }: {
  channelId: string;
  label: string;
  description: string;
  error: string | undefined;
  autoFocus: boolean;
  onChange: (attachmentId: string) => void;
  onUploading: (uploading: boolean) => void;
}) {
  const { t } = useTranslation(['developers', 'common']);
  const id = useId();
  const [file, setFile] = useState<UploadState | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function reset() {
    controller.current?.abort();
    controller.current = null;
    setFile(null);
    onChange('');
    onUploading(false);
  }

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    reset();
    const base = { name: picked.name, size: picked.size, progress: 0, done: false };
    if (picked.size > ATTACHMENT_MAX_BYTES) {
      setFile({ ...base, error: t('common:chat.fileTooLarge', { name: picked.name, size: formatBytes(ATTACHMENT_MAX_BYTES) }) });
      return;
    }
    const current = new AbortController();
    controller.current = current;
    setFile(base);
    onUploading(true);
    const body = new FormData();
    body.append('file', picked);
    upload<AttachmentResponse>(`/api/channels/${channelId}/attachments`, body, {
      onProgress: (progress) => setFile((f) => f && { ...f, progress }),
      signal: current.signal,
    }).then(
      ({ attachment }) => {
        if (current.signal.aborted) return;
        setFile((f) => f && { ...f, progress: 1, done: true });
        onChange(attachment.id);
        onUploading(false);
      },
      (err: unknown) => {
        if (current.signal.aborted) return;
        setFile((f) => f && { ...f, error: err instanceof Error ? err.message : String(err) });
        onUploading(false);
      },
    );
  }

  const shownError = file?.error ?? error;
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="text-sm font-medium text-muted" title={description}>
        {label}
      </span>
      {file ? (
        <div className={`flex h-9 items-center gap-2 rounded-md border bg-canvas px-2 text-xs ${shownError ? 'border-danger' : 'border-border'}`}>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-text">{file.name}</span>
            {file.done || file.error ? (
              <span className="block text-faint">{formatBytes(file.size)}</span>
            ) : (
              <progress value={file.progress} max={1} aria-label={t('common:chat.uploading', { name: file.name })} className="block h-1 w-full accent-accent" />
            )}
          </span>
          <button
            type="button"
            aria-label={t('common:chat.removeFile', { name: file.name })}
            onClick={reset}
            className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-text"
          >
            <CloseIcon />
          </button>
        </div>
      ) : (
        <label className={`${secondaryButton} w-fit cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-focus`}>
          {t('commands.pickFile')}
          <input type="file" aria-labelledby={id} aria-invalid={error ? true : undefined} autoFocus={autoFocus} className="sr-only" onChange={pick} />
        </label>
      )}
      {shownError && <p className="text-sm text-danger">{shownError}</p>}
    </div>
  );
}

// A text box whose suggestions come from the bot as the member types; picking one stores its value.
function AutocompleteField({ option, label, error, autoFocus, suggest, onChange }: {
  option: CommandValueOption;
  label: string;
  error: string | undefined;
  autoFocus: boolean;
  suggest: (text: string) => Promise<CommandChoice[]>;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('developers');
  const listId = useId();
  const [text, setText] = useState('');
  // The text to ask the bot about; null while nothing new was typed.
  const [query, setQuery] = useState<string | null>(null);
  const [choices, setChoices] = useState<CommandChoice[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const suggestRef = useRef(suggest);
  useEffect(() => {
    suggestRef.current = suggest;
  });

  useEffect(() => {
    if (query === null) return;
    let stale = false;
    const timer = setTimeout(() => {
      suggestRef.current(query).then(
        (next) => {
          if (stale) return;
          setSuggestError(null);
          setChoices(next);
          setActive(0);
          setOpen(next.length > 0);
        },
        (err: unknown) => {
          if (!stale) setSuggestError(err instanceof Error ? err.message : String(err));
        },
      );
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query]);

  function choose(choice: CommandChoice) {
    setText(choice.name);
    onChange(String(choice.value));
    setQuery(null);
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowDown' && choices.length > 0) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const choice = choices[active];
      if (choice) choose(choice);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div className="relative">
      <Field
        label={label}
        title={option.description}
        placeholder={option.description}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        inputMode={option.type === 'string' ? undefined : 'decimal'}
        maxLength={OPTION_STRING_MAX}
        autoComplete="off"
        autoFocus={autoFocus}
        value={text}
        error={error ?? suggestError ?? undefined}
        onFocus={() => setQuery((q) => q ?? text)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value);
          setQuery(e.target.value);
        }}
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={t('commands.autocomplete', { name: option.name })}
        hidden={!open}
        className="absolute right-0 bottom-full left-0 z-10 mb-1 max-h-56 overflow-y-auto rounded-lg border border-border bg-raised p-1 shadow-pop"
      >
        {choices.map((choice, i) => (
          <li
            key={`${choice.value}`}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            onPointerDown={(e) => {
              e.preventDefault();
              choose(choice);
            }}
            onPointerMove={() => setActive(i)}
            className="cursor-pointer truncate rounded-md px-2 py-1.5 text-sm text-text aria-selected:bg-hover"
          >
            {choice.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function OptionField({ option, channelId, value, error, autoFocus, suggest, onChange, onUploading }: {
  option: CommandValueOption;
  channelId: string;
  value: string;
  error: string | undefined;
  autoFocus: boolean;
  suggest: (text: string) => Promise<CommandChoice[]>;
  onChange: (value: string) => void;
  onUploading: (uploading: boolean) => void;
}) {
  const { t } = useTranslation('developers');
  const entities = useEntityChoices();
  const label = option.required ? option.name : t('commands.optional', { name: option.name });

  if (option.type === 'attachment') {
    return (
      <AttachmentField
        channelId={channelId}
        label={label}
        description={option.description}
        error={error}
        autoFocus={autoFocus}
        onChange={onChange}
        onUploading={onUploading}
      />
    );
  }
  if (option.autocomplete) {
    return <AutocompleteField option={option} label={label} error={error} autoFocus={autoFocus} suggest={suggest} onChange={onChange} />;
  }

  const listOf = (choices: EntityChoice[]) =>
    choices.map((choice) => (
      <option key={choice.value} value={choice.value}>
        {choice.label}
      </option>
    ));
  let choices: EntityChoice[] | null = null;
  if (option.choices) choices = option.choices.map((c) => ({ value: String(c.value), label: c.name }));
  else if (option.type === 'boolean') choices = [{ value: 'true', label: t('commands.yes') }, { value: 'false', label: t('commands.no') }];
  else if (option.type === 'user') choices = entities.users;
  else if (option.type === 'channel') choices = entities.channels.filter((c) => !option.channelTypes || option.channelTypes.includes(c.channelType!));
  else if (option.type === 'role') choices = entities.roles;

  if (!choices && option.type !== 'mentionable') {
    return (
      <Field
        label={label}
        title={option.description}
        placeholder={option.description}
        inputMode={option.type === 'string' ? undefined : 'decimal'}
        maxLength={option.type === 'string' ? (option.maxLength ?? OPTION_STRING_MAX) : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        error={error}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <SelectField label={label} title={option.description} autoFocus={autoFocus} value={value} aria-invalid={error ? true : undefined} onChange={(e) => onChange(e.target.value)}>
        <option value="">{option.description}</option>
        {choices ? (
          listOf(choices)
        ) : (
          <>
            <optgroup label={t('commands.members')}>{listOf(entities.users)}</optgroup>
            <optgroup label={t('commands.roles')}>{listOf(entities.roles)}</optgroup>
          </>
        )}
      </SelectField>
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}

// Shown in place of the text box once a command is picked: one field per option, Enter runs it.
// Typed text for an option; one with choices takes a choice's name or value, else nothing.
function typedValue(option: BotCommandOption, text: string) {
  if (!('choices' in option) || !option.choices) return text;
  const wanted = text.toLocaleLowerCase('tr-TR');
  const choice = option.choices.find((c) => [c.name, String(c.value)].some((v) => v.toLocaleLowerCase('tr-TR') === wanted));
  return choice ? String(choice.value) : '';
}

// typed: the text after a command typed out in full; it fills the first option, and the command
// runs at once when nothing required is left empty.
export function CommandForm({ command, leaf, typed, channelId, onCancel, onDone }: {
  command: ServerCommand;
  leaf: CommandLeaf;
  typed?: string | undefined;
  channelId: string;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('developers');
  const first = leaf.options[0];
  const [values, setValues] = useState<Record<string, string>>(() => (first && typed ? { [first.name]: typedValue(first, typed) } : {}));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [uploading, setUploading] = useState<Set<string>>(new Set());
  const me = useMe().data;
  const target = { commandId: command.id, group: leaf.group, subcommand: leaf.subcommand };
  const path = commandPath(command.name, leaf);
  const run = useMutation({
    mutationFn: (options: Record<string, OptionValue>) =>
      api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
        method: 'POST',
        body: { type: 'command', ...target, options } satisfies CreateInteractionInput,
      }),
    onSuccess: ({ interaction }) => {
      showInteractionNotice(interaction.id, channelId, command.bot, 'thinking', false, { commandName: path, user: me ?? null });
      onDone();
    },
    onError: (err) => {
      const fields = err instanceof ApiError ? err.fields : undefined;
      if (fields) setErrors(Object.fromEntries(Object.entries(fields).map(([path, message]) => [path.replace(/^options\./, ''), message])));
    },
  });

  async function suggest(focused: string, text: string) {
    const options = Object.fromEntries(Object.entries({ ...values, [focused]: text }).filter(([, v]) => v !== ''));
    const result = await api<AutocompleteResponse>(`/api/channels/${channelId}/autocomplete`, {
      method: 'POST',
      body: { ...target, options, focused } satisfies AutocompleteInput,
    });
    return result.choices;
  }

  const ranTyped = useRef(false);
  useEffect(() => {
    if (typed === undefined || ranTyped.current) return;
    ranTyped.current = true;
    const used = !typed || (first !== undefined && values[first.name] !== '');
    if (used && leaf.options.every((o) => !o.required || values[o.name])) submit();
  });

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (uploading.size > 0) return;
    run.reset();
    const next: FieldErrors = {};
    const options: Record<string, OptionValue> = {};
    for (const option of leaf.options) {
      const raw = (values[option.name] ?? '').trim();
      if (!raw) {
        if (option.required) next[option.name] = t('commands.required');
        continue;
      }
      const value = toValue(option, raw, t);
      if (typeof value === 'object') next[option.name] = value.error;
      else options[option.name] = value;
    }
    setErrors(next);
    if (Object.keys(next).length === 0) run.mutate(options);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  }

  const fieldErrors = Object.keys(errors).length > 0;
  return (
    <form noValidate onSubmit={submit} onKeyDown={onKeyDown} aria-label={t('commands.formLabel', { name: path })} className="flex flex-col gap-2 p-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-sm font-medium">/{path}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-muted">{leaf.description}</span>
        <span className="shrink-0 text-xs text-faint max-sm:hidden">{displayNameOf(command.bot)}</span>
        <button
          type="button"
          aria-label={t('commands.cancel')}
          title={t('commands.cancel')}
          onClick={onCancel}
          className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-text pointer-coarse:size-9"
        >
          <CloseIcon />
        </button>
      </div>
      {leaf.options.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {leaf.options.map((option, i) => (
            <OptionField
              key={option.name}
              option={option}
              channelId={channelId}
              value={values[option.name] ?? ''}
              error={errors[option.name]}
              autoFocus={i === 0}
              suggest={(text) => suggest(option.name, text)}
              onChange={(value) => setValues((current) => ({ ...current, [option.name]: value }))}
              onUploading={(busy) =>
                setUploading((current) => {
                  const next = new Set(current);
                  if (busy) next.add(option.name);
                  else next.delete(option.name);
                  return next;
                })
              }
            />
          ))}
        </div>
      )}
      <div className="flex items-center justify-end gap-3">
        <FormError message={run.error && !fieldErrors ? run.error.message : null} />
        <button type="submit" className={primaryButton} disabled={run.isPending || uploading.size > 0} autoFocus={leaf.options.length === 0}>
          {t('commands.run')}
        </button>
      </div>
    </form>
  );
}

import type {
  ButtonStyle,
  CreateInteractionInput,
  InteractionResponse,
  MessageButton,
  MessageEntitySelect,
  ModalInputField,
} from '@sisoda/shared';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api';
import { showInteractionModal, useInteractionModal, type ChatMessage, type OpenInteractionModal } from '../chat';
import { Avatar, CheckboxField, Dialog, DialogActions, Field, FormError, Menu, primaryButton, secondaryButton, SelectField, TextareaField, type FieldErrors } from '../ui';
import { ChevronIcon, LinkIcon } from '../icons';
import { MessageMarkdown } from './messageContent';
import { useEntityChoices } from './slashCommands';

const buttonBase =
  'inline-flex h-8 min-w-16 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:h-10';
const buttonStyles: Record<ButtonStyle, string> = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover',
  secondary: 'border border-border bg-raised text-text hover:bg-hover',
  success: 'bg-success text-accent-fg hover:opacity-90',
  danger: 'bg-danger text-accent-fg hover:opacity-90',
  link: 'border border-border bg-raised text-text hover:bg-hover',
};
const selectButton =
  'flex h-9 w-full max-w-sm items-center justify-between gap-2 rounded-md border border-field-border bg-field px-3 text-left text-sm text-text hover:border-muted disabled:cursor-not-allowed disabled:opacity-60';

function ButtonContent({ button }: { button: MessageButton }) {
  return (
    <>
      {button.emoji && <span aria-hidden={!!button.label}>{button.emoji}</span>}
      {button.label}
      {button.style === 'link' && <LinkIcon />}
    </>
  );
}

interface SelectOption {
  value: string;
  label: string;
  description?: string | undefined;
}

// A select menu of either kind, with the options it offers.
interface PickerSelect {
  customId: string;
  placeholder?: string | undefined;
  minValues: number;
  maxValues: number;
  disabled: boolean;
  options: SelectOption[];
  // Picked when the menu opens.
  initial: string[];
}

function MultiSelectDialog({ select, onSubmit, onClose }: { select: PickerSelect; onSubmit: (values: string[]) => void; onClose: () => void }) {
  const { t } = useTranslation(['developers', 'common']);
  const [chosen, setChosen] = useState<string[]>(select.initial);
  const max = Math.min(select.maxValues, select.options.length);
  const valid = chosen.length >= select.minValues && chosen.length <= max;
  return (
    <Dialog title={select.placeholder ?? t('components.choose')} onClose={onClose}>
      <p className="text-sm text-muted">{t('components.pickBetween', { min: select.minValues, max })}</p>
      <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
        {select.options.map((option) => (
          <CheckboxField
            key={option.value}
            label={
              <>
                <span className="text-text">{option.label}</span>
                {option.description && <> · {option.description}</>}
              </>
            }
            checked={chosen.includes(option.value)}
            onChange={(e) => setChosen((current) => (e.target.checked ? [...current, option.value] : current.filter((v) => v !== option.value)))}
          />
        ))}
      </div>
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('common:actions.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={!valid} onClick={() => onSubmit(chosen)}>
          {t('components.confirm')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

// Members, roles (both for mentionableSelect) or channels of the current server, as a select offers them.
function EntitySelect({ select, render }: { select: MessageEntitySelect; render: (select: PickerSelect) => ReactNode }) {
  const entities = useEntityChoices();
  const channels = entities.channels.filter((c) => !select.channelTypes || select.channelTypes.includes(c.channelType!));
  const options = {
    userSelect: entities.users,
    roleSelect: entities.roles,
    mentionableSelect: [...entities.users, ...entities.roles],
    channelSelect: channels,
  }[select.type];
  const initial = (select.defaultValues ?? []).map((d) => d.id).filter((id) => options.some((o) => o.value === id));
  return render({ ...select, options, initial });
}

// Buttons and select menus a bot attached; using one starts a component interaction for that bot.
export function MessageComponents({ message, onError }: { message: ChatMessage; onError: (message: string) => void }) {
  const { t } = useTranslation('developers');
  const [multi, setMulti] = useState<PickerSelect | null>(null);
  const run = useMutation({
    mutationFn: (body: CreateInteractionInput) =>
      api<InteractionResponse>(`/api/channels/${message.channelId}/interactions`, { method: 'POST', body }),
    onError: (err) => onError(err.message),
  });
  if (message.components.length === 0) return null;
  // Ephemeral answers keep working while their interaction lives; local copies and notices don't.
  const usable = !message.localState && !message.localNotice;
  const click = (customId: string, values?: string[]) => run.mutate({ type: 'component', messageId: message.id, customId, values });
  const busy = (customId: string) => run.isPending && run.variables.type === 'component' && run.variables.customId === customId;

  function renderSelect(select: PickerSelect) {
    const disabled = select.disabled || !usable || busy(select.customId);
    const placeholder = select.placeholder ?? t('components.choose');
    if (select.maxValues > 1 || select.initial.length > 0 || disabled) {
      return (
        <button key={select.customId} type="button" className={selectButton} disabled={disabled} onClick={() => setMulti(select)}>
          <span className="truncate text-muted">{placeholder}</span>
          <ChevronIcon open />
        </button>
      );
    }
    return (
      <Menu
        key={select.customId}
        label={placeholder}
        buttonClassName={selectButton}
        className="w-full max-w-sm"
        items={select.options.map((option) => ({
          label: option.description ? `${option.label} · ${option.description}` : option.label,
          onSelect: () => click(select.customId, [option.value]),
        }))}
      >
        <span className="truncate text-muted">{placeholder}</span>
        <ChevronIcon open />
      </Menu>
    );
  }

  return (
    <div className="mt-1.5 flex flex-col items-start gap-1.5">
      {message.components.map((row, i) => (
        <div key={i} className="flex w-full flex-wrap gap-1.5">
          {row.components.map((component, j) => {
            if (component.type === 'select') {
              return renderSelect({ ...component, initial: component.options.flatMap((o) => (o.default ? [o.value] : [])) });
            }
            if (component.type !== 'button') return <EntitySelect key={component.customId} select={component} render={renderSelect} />;
            const className = `${buttonBase} ${buttonStyles[component.style]}`;
            if (component.style === 'link') {
              return component.disabled ? (
                <button key={j} type="button" disabled className={className}>
                  <ButtonContent button={component} />
                </button>
              ) : (
                <a key={j} href={component.url} target="_blank" rel="noopener noreferrer nofollow ugc" className={className}>
                  <ButtonContent button={component} />
                </a>
              );
            }
            const customId = component.customId ?? '';
            return (
              <button
                key={customId}
                type="button"
                className={className}
                disabled={component.disabled || !usable || busy(customId)}
                aria-busy={busy(customId) || undefined}
                onClick={() => click(customId)}
              >
                <ButtonContent button={component} />
              </button>
            );
          })}
        </div>
      ))}
      {multi && (
        <MultiSelectDialog
          select={multi}
          onClose={() => setMulti(null)}
          onSubmit={(values) => {
            setMulti(null);
            click(multi.customId, values);
          }}
        />
      )}
    </div>
  );
}

function InteractionModalDialog({ id, channelId, bot, modal, onClose }: OpenInteractionModal & { onClose: () => void }) {
  const { t } = useTranslation(['developers', 'common']);
  const inputs = modal.fields.filter((field): field is ModalInputField => field.type !== 'text');
  const [values, setValues] = useState<Record<string, string | string[]>>(() =>
    Object.fromEntries(
      inputs.map((field) => [field.customId, field.type === 'select' ? field.options.flatMap((o) => (o.default ? [o.value] : [])) : (field.value ?? '')]),
    ),
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const submit = useMutation({
    mutationFn: (fields: Record<string, string | string[]>) =>
      api<InteractionResponse>(`/api/channels/${channelId}/interactions`, {
        method: 'POST',
        body: { type: 'modalSubmit', interactionId: id, fields } satisfies CreateInteractionInput,
      }),
    onSuccess: onClose,
    onError: (err) => {
      const fields = err instanceof ApiError ? err.fields : undefined;
      if (fields) setErrors(Object.fromEntries(Object.entries(fields).map(([path, message]) => [path.replace(/^fields\./, ''), message])));
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    submit.reset();
    const next: FieldErrors = {};
    for (const field of inputs) {
      const value = values[field.customId] ?? '';
      if (field.type === 'select') {
        const picked = value as string[];
        if (picked.length === 0 && field.required) next[field.customId] = t('modal.required');
        else if (picked.length > 0 && (picked.length < field.minValues || picked.length > field.maxValues)) {
          next[field.customId] = t('components.pickBetween', { min: field.minValues, max: field.maxValues });
        }
      } else if (!(value as string).trim()) {
        if (field.required) next[field.customId] = t('modal.required');
      } else if (field.minLength !== undefined && value.length < field.minLength) {
        next[field.customId] = t('commands.minLength', { count: field.minLength });
      } else if (field.maxLength !== undefined && value.length > field.maxLength) {
        next[field.customId] = t('commands.maxLength', { count: field.maxLength });
      }
    }
    setErrors(next);
    if (Object.keys(next).length === 0) submit.mutate(values);
  }

  const fieldErrors = Object.keys(errors).length > 0;
  return (
    <Dialog title={modal.title} onClose={onClose}>
      <p className="-mt-3 flex items-center gap-2 text-sm text-muted">
        <Avatar user={bot} size="sm" />
        {t('modal.from', { name: bot.username })}
      </p>
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {modal.fields.map((field, i) => {
          if (field.type === 'text') {
            return (
              <div key={`text:${i}`} className="text-sm text-text">
                <MessageMarkdown content={field.content} />
              </div>
            );
          }
          const change = (value: string | string[]) => setValues((current) => ({ ...current, [field.customId]: value }));
          const error = errors[field.customId];
          if (field.type === 'select') {
            const picked = (values[field.customId] ?? []) as string[];
            if (field.maxValues === 1) {
              return (
                <div key={field.customId} className="flex flex-col gap-1">
                  <SelectField label={field.label} value={picked[0] ?? ''} aria-invalid={error ? true : undefined} onChange={(e) => change(e.target.value ? [e.target.value] : [])}>
                    <option value="">{field.placeholder ?? t('components.choose')}</option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.description ? `${option.label} · ${option.description}` : option.label}
                      </option>
                    ))}
                  </SelectField>
                  {error && <p className="text-sm text-danger">{error}</p>}
                </div>
              );
            }
            return (
              <fieldset key={field.customId} className="flex flex-col gap-2">
                <legend className="mb-1.5 text-sm font-medium text-muted">{field.label}</legend>
                {field.options.map((option) => (
                  <CheckboxField
                    key={option.value}
                    label={option.description ? `${option.label} · ${option.description}` : option.label}
                    checked={picked.includes(option.value)}
                    onChange={(e) => change(e.target.checked ? [...picked, option.value] : picked.filter((v) => v !== option.value))}
                  />
                ))}
                {error && <p className="text-sm text-danger">{error}</p>}
              </fieldset>
            );
          }
          const props = {
            label: field.label,
            placeholder: field.placeholder,
            required: field.required,
            maxLength: field.maxLength,
            autoFocus: i === modal.fields.findIndex((f) => f.type !== 'text'),
            value: (values[field.customId] ?? '') as string,
            error,
          };
          return field.style === 'paragraph' ? (
            <TextareaField key={field.customId} {...props} onChange={(e) => change(e.target.value)} />
          ) : (
            <Field key={field.customId} {...props} autoComplete="off" onChange={(e) => change(e.target.value)} />
          );
        })}
        <FormError message={submit.error && !fieldErrors ? submit.error.message : null} />
        <DialogActions>
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t('common:actions.cancel')}
          </button>
          <button type="submit" className={primaryButton} disabled={submit.isPending}>
            {t('modal.submit')}
          </button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function InteractionModalHost() {
  const modal = useInteractionModal();
  if (!modal) return null;
  return <InteractionModalDialog key={modal.id} {...modal} onClose={() => showInteractionModal(null)} />;
}

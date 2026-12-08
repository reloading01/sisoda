import {
  Fragment,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import type { Presence, PublicUser } from '@sisoda/shared';
import { useLowData } from './appearance';
import { issueMessage } from './i18n';
import { AlertIcon, CloseIcon } from './icons';

export type FieldErrors = Record<string, string>;

export function lazyNamed<K extends string, M extends Record<K, ComponentType<any>>>(load: () => Promise<M>, name: K) {
  return lazy(async () => ({ default: (await load())[name] }));
}

export function issuesToFields(issues: { path: PropertyKey[]; message: string }[]): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? '');
    fields[key] ??= issueMessage(issue.message);
  }
  return fields;
}

export const inputClass =
  'h-9 w-full rounded-md border border-field-border bg-field px-3 text-base text-text placeholder:text-faint hover:border-muted aria-invalid:border-danger disabled:opacity-60';

// Color changes ease in; a pressed button gives a little (not with reduced motion).
const press = 'transition-[background-color,border-color,color,opacity,scale] duration-(--sis-duration-fast) ease-sis motion:not-disabled:active:scale-[0.97]';

export const primaryButton = `inline-flex h-9 items-center justify-center rounded-md bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60 ${press}`;

// A soft fill instead of a raised tone, so it still shows on raised cards and dialogs.
export const secondaryButton = `inline-flex h-9 items-center justify-center rounded-md border border-transparent bg-text/7 px-4 text-sm font-medium text-text hover:bg-text/12 disabled:cursor-not-allowed disabled:opacity-60 ${press}`;

export const dangerButton = `inline-flex h-9 items-center justify-center rounded-md bg-danger px-4 text-sm font-medium text-accent-fg hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 ${press}`;

export const dangerOutlineButton = `inline-flex h-9 items-center justify-center rounded-md border border-danger px-4 text-sm font-medium text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-60 ${press}`;

// A radio or checkbox label drawn as a selectable card.
export const optionCard =
  'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg border border-transparent bg-raised px-3 py-2 text-sm leading-tight text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text has-checked:border-accent/60 has-checked:bg-accent-soft has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus';

export const ghostButton =
  'inline-flex h-7 items-center justify-center rounded-sm px-2 text-sm text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-60';

export const dangerGhostButton =
  'inline-flex h-7 items-center justify-center rounded-sm px-2 text-sm text-muted transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-danger disabled:cursor-not-allowed disabled:opacity-60';

// A round icon-only button on a soft fill (row actions, header actions, call controls); needs an aria-label.
// `size-10` makes it larger; a hover color needs `!` (`hover:text-danger!`) to win over hover:text-text.
export const roundIconButton = `inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-text/7 text-muted hover:bg-text/12 hover:text-text aria-expanded:bg-text/12 aria-expanded:text-text aria-pressed:bg-text aria-pressed:text-sunken disabled:cursor-not-allowed disabled:opacity-60 ${press}`;

// Grouped rows on one raised card with thin dividers between them, like a settings section. Put
// `groupRow` (or your own padding) on each direct child; add `hover:bg-hover` to rows that are buttons or links.
export const groupCard = 'flex flex-col overflow-hidden rounded-lg bg-raised divide-y divide-field-border/30';
export const groupRow = 'flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors duration-(--sis-duration-fast)';

export function Field({
  label,
  hint,
  error,
  className,
  ...input
}: { label: string; hint?: string; error?: string | undefined } & ComponentProps<'input'>) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={className ? `${inputClass} ${className}` : inputClass}
        {...input}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-faint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextareaField({
  label,
  hint,
  error,
  ...textarea
}: { label: string; hint?: string; error?: string | undefined } & ComponentProps<'textarea'>) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {label}
      </label>
      <textarea
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className="min-h-20 w-full resize-y rounded-md border border-field-border bg-field px-3 py-2 text-base text-text placeholder:text-faint hover:border-muted aria-invalid:border-danger disabled:opacity-60"
        {...textarea}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-faint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export function CheckboxField({
  label,
  error,
  ...input
}: { label: ReactNode; error?: string | undefined } & ComponentProps<'input'>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-start gap-2">
        <input
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 size-4 shrink-0 accent-accent"
          {...input}
        />
        <label htmlFor={id} className="text-sm text-muted">
          {label}
        </label>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

// An on/off setting: label and description on the left, the switch on the right.
export function Switch({
  label,
  description,
  ...input
}: { label: string; description?: ReactNode } & Omit<ComponentProps<'input'>, 'type' | 'role' | 'id'>) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium text-text">
          {label}
        </label>
        {description && (
          <div id={`${id}-description`} className="mt-0.5 text-xs text-faint">
            {description}
          </div>
        )}
      </div>
      <span className="group/switch relative flex h-5 w-9 shrink-0">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-describedby={description ? `${id}-description` : undefined}
          className="absolute inset-0 z-10 cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-not-allowed"
          {...input}
        />
        <span
          aria-hidden
          className="pointer-events-none flex size-full items-center rounded-full bg-field-border p-0.5 group-has-checked/switch:bg-text group-has-focus-visible/switch:outline-2 group-has-focus-visible/switch:outline-offset-2 group-has-focus-visible/switch:outline-focus group-has-disabled/switch:opacity-60"
        >
          <span className="size-4 rounded-full bg-text transition-transform duration-150 group-has-checked/switch:translate-x-4 group-has-checked/switch:bg-sunken" />
        </span>
      </span>
    </div>
  );
}

export function SelectField({ label, children, ...select }: { label: string } & ComponentProps<'select'>) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {label}
      </label>
      <select id={id} className={inputClass} {...select}>
        {children}
      </select>
    </div>
  );
}

export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {message}
    </p>
  );
}

// Settings forms show this bar only while something is unsaved, as Discord does: leaving the page is
// blocked until the changes are saved or reset. With `onSave` the save button is not a form submit.
export function SaveBar({
  dirty,
  saved,
  pending,
  error,
  onReset,
  onSave,
}: {
  dirty: boolean;
  saved: boolean;
  pending: boolean;
  error: string | null | undefined;
  onReset: () => void;
  onSave?: () => void;
}) {
  const { t } = useTranslation();
  const [nudged, setNudged] = useState(false);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    blocker.reset();
    setNudged(true);
  }, [blocker]);
  useEffect(() => {
    if (!dirty) {
      setNudged(false);
      return;
    }
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!dirty && !error) {
    return saved ? (
      <p role="status" className="text-sm text-success">
        {t('actions.saved')}
      </p>
    ) : null;
  }
  return (
    <div
      role="region"
      aria-label={t('settings.unsavedRegion')}
      className={`sticky bottom-4 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-raised px-4 py-2.5 shadow-pop ${
        nudged ? 'border-danger' : 'border-border'
      }`}
    >
      <div className="min-w-0 flex-1 basis-48">
        <p role="status" className={`text-sm font-medium ${nudged ? 'text-danger' : ''}`}>
          {dirty ? t(nudged ? 'settings.unsavedBlocked' : 'settings.unsaved') : null}
        </p>
        <FormError message={error} />
      </div>
      <div className="ml-auto flex items-center gap-3">
        <button type="button" className={ghostButton} disabled={pending} onClick={onReset}>
          {t('settings.reset')}
        </button>
        <button type={onSave ? 'button' : 'submit'} className={primaryButton} disabled={!dirty || pending} onClick={onSave}>
          {t('settings.saveChanges')}
        </button>
      </div>
    </div>
  );
}

const formSnapshot = (form: HTMLFormElement) =>
  JSON.stringify([...new FormData(form)].map(([name, value]) => [name, typeof value === 'string' ? value : value.name]));

// Unsaved-change tracking for forms whose fields keep their own values (defaultValue): dirty while
// the fields, plus any state passed as `extra`, differ from the last save. Spread `bind` on the form.
export function useFormDirty(extra: unknown = null) {
  const form = useRef<HTMLFormElement | null>(null);
  const extraJson = JSON.stringify(extra);
  const extraRef = useRef(extraJson);
  extraRef.current = extraJson;
  const [baseline, setBaseline] = useState<string | null>(null);
  const [current, setCurrent] = useState('');
  const read = (extraState = extraRef.current) => (form.current ? `${formSnapshot(form.current)}|${extraState}` : '');
  // A new form element (keyed by the thing it edits) starts a new baseline.
  const attach = useCallback((node: HTMLFormElement | null) => {
    form.current = node;
    if (!node) return;
    const now = `${formSnapshot(node)}|${extraRef.current}`;
    setBaseline(now);
    setCurrent(now);
  }, []);
  useLayoutEffect(() => {
    if (form.current) setCurrent(`${formSnapshot(form.current)}|${extraJson}`);
  }, [extraJson]);
  return {
    dirty: baseline !== null && current !== baseline,
    // onInput too: after form.reset() React's change tracking misses typing the earlier value again.
    bind: { ref: attach, onInput: () => setCurrent(read()), onChange: () => setCurrent(read()) },
    // What the fields hold now (and `nextExtra`, for state the save replaces) counts as saved.
    commit: (nextExtra: unknown = extra) => {
      const now = read(JSON.stringify(nextExtra));
      setBaseline(now);
      setCurrent(now);
    },
    // Puts the fields back to their defaults; state in `extra` is the caller's to restore.
    reset: () => {
      form.current?.reset();
      setCurrent(read());
    },
  };
}

// A list or page with nothing in it: centered, with a drawn icon, a line or two and, when the viewer
// can change that, the action that would.
export function EmptyState({
  icon,
  title,
  description,
  action,
  compact,
}: {
  icon: ReactNode;
  title: string;
  description?: string | undefined;
  action?: ReactNode;
  // Inside small popovers and panels.
  compact?: boolean;
}) {
  return (
    <div className={`m-auto flex max-w-sm flex-col items-center text-center ${compact ? 'gap-2 py-4' : 'gap-3 py-10'}`}>
      <span
        aria-hidden
        className={`flex items-center justify-center rounded-full bg-hover text-faint ${compact ? 'size-10 [&_svg]:size-5' : 'size-14 [&_svg]:size-7'}`}
      >
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <p className={`font-semibold text-text ${compact ? 'text-sm' : ''}`}>{title}</p>
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

// A load that failed, with the way to try it again.
export function ErrorState({ message, pending, onRetry }: { message: string; pending: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 py-10 text-center">
      <span aria-hidden className="flex size-14 items-center justify-center rounded-full bg-danger/15 text-danger [&_svg]:size-7">
        <AlertIcon />
      </span>
      <div className="flex flex-col gap-1">
        <p className="font-semibold text-text">{t('states.loadFailed')}</p>
        <p className="text-sm text-muted">{message}</p>
      </div>
      <button type="button" className={secondaryButton} disabled={pending} onClick={onRetry}>
        {pending ? t('common.loading') : t('actions.retry')}
      </button>
    </div>
  );
}

const skeletonWidths = [['w-24', 'w-3/5'], ['w-16', 'w-4/5'], ['w-28', 'w-2/5'], ['w-20', 'w-3/4'], ['w-24', 'w-1/2'], ['w-14', 'w-2/3']];

// Stand-in for messages while the first page loads.
export function MessageSkeleton() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-label={t('common.loading')} className="flex flex-col gap-5 px-4 py-3">
      {skeletonWidths.map(([name, line], i) => (
        <div key={i} aria-hidden className="flex gap-4">
          <span className="sis-shimmer size-10 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
            <span className={`sis-shimmer h-3 rounded-full ${name}`} />
            <span className={`sis-shimmer h-3 rounded-full opacity-70 ${line}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function tabListKeyDown<T extends string>(
  e: ReactKeyboardEvent,
  tabs: readonly T[],
  current: T,
  select: (tab: T) => void,
  idOf: (tab: T) => string,
) {
  const index = tabs.indexOf(current);
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  const tab = tabs[(next + tabs.length) % tabs.length]!;
  select(tab);
  document.getElementById(idOf(tab))?.focus();
}

// Esc belongs to an open dialog or menu first; page-level Esc handlers check this.
export function escapeHandledElsewhere(e: KeyboardEvent) {
  return e.defaultPrevented || document.querySelector('dialog[open]') !== null;
}

// Mount it to open it; unmount to close. Esc and backdrop clicks call onClose.
// A sheet lays out its own content under a hidden title and fills the screen on phones.
export function Dialog({
  onClose,
  title,
  wide,
  sheet,
  children,
}: {
  onClose: () => void;
  title: string;
  wide?: boolean;
  sheet?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [opener] = useState(() => document.activeElement);
  // Children mount only once the dialog is open: React's autoFocus can't focus inside a closed
  // dialog, and showModal() would otherwise move focus to the first button (the close button).
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
    setOpen(true);
  }, []);

  useEffect(() => {
    return () => {
      // Runs after the dialog left the DOM; the opener may be gone too (a menu item, a deleted message).
      // The last fallback wins: the message box when there is one, else the server menu.
      const fallbacks = document.querySelectorAll('[data-focus-fallback]');
      const target = opener?.isConnected ? opener : fallbacks[fallbacks.length - 1];
      if (target instanceof HTMLElement) target.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      // A dialog opened from a message or member sits inside it in the React tree; its menu must not open from here.
      // Stopping the event also skips the shell's document listener, so the browser menu is suppressed here too.
      onContextMenu={(e) => {
        e.stopPropagation();
        if (!keepsNativeMenu(e.target)) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (opensMenu(e)) e.stopPropagation();
      }}
      className={`sis-dialog m-auto border border-border bg-surface text-text shadow-pop backdrop:bg-sunken/75 ${
        sheet
          ? 'h-[min(40rem,calc(100dvh-2rem))] max-h-none w-[min(56rem,calc(100vw-2rem))] max-w-none overflow-hidden rounded-xl max-sm:h-dvh max-sm:w-screen max-sm:rounded-none max-sm:border-0'
          : `max-h-[calc(100dvh-2rem)] rounded-xl ${wide ? 'w-[min(40rem,calc(100vw-1rem))]' : 'w-[min(28rem,calc(100vw-2rem))]'}`
      }`}
    >
      {!open ? null : sheet ? (
        <>
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
          {children}
        </>
      ) : (
        <div className="flex flex-col gap-5 p-6">
          <div className="-mt-1 -mr-2 flex items-start justify-between gap-3">
            <h2 id={titleId} className="pt-1 text-lg leading-snug font-semibold">
              {title}
            </h2>
            <button
              type="button"
              aria-label={t('actions.close')}
              title={t('actions.close')}
              className="flex size-8 shrink-0 items-center justify-center rounded-full text-faint transition-colors duration-(--sis-duration-fast) hover:bg-hover hover:text-text"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

// On a phone a long dialog scrolls under its buttons, which stay at the bottom edge.
export function DialogActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-end gap-2 pt-1 max-sm:sticky max-sm:-bottom-6 max-sm:z-10 max-sm:-mx-6 max-sm:-mb-6 max-sm:border-t max-sm:border-border max-sm:bg-surface max-sm:px-6 max-sm:py-3">
      {children}
    </div>
  );
}

export function ConfirmDialog({
  onClose,
  title,
  message,
  confirmLabel,
  onConfirm,
  pending,
  error,
  children,
}: {
  onClose: () => void;
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  pending: boolean;
  error: string | null | undefined;
  // What is about to go, shown under the message.
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onClose={onClose} title={title}>
      <p className="text-muted">{message}</p>
      {children}
      <FormError message={error} />
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('actions.cancel')}
        </button>
        <button type="button" className={dangerButton} disabled={pending} autoFocus onClick={onConfirm}>
          {confirmLabel}
        </button>
      </DialogActions>
    </Dialog>
  );
}

// A menu action that failed after its menu closed, so its row has nowhere to show the reason.
export function ErrorDialog({ message, onClose }: { message: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog onClose={onClose} title={t('errors.actionFailed')}>
      <FormError message={message} />
      <DialogActions>
        <button type="button" className={secondaryButton} autoFocus onClick={onClose}>
          {t('actions.close')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

export interface MenuItem {
  label: string;
  // Absent on items that only open a submenu or hold a slider.
  onSelect?: () => void;
  danger?: boolean;
  icon?: ReactNode;
  // Set for single-choice items (menuitemradio), or with `toggle` for on/off items (menuitemcheckbox).
  checked?: boolean;
  toggle?: boolean;
  // Draws a divider above this item, grouping the menu like the sections of a context menu.
  separatorBefore?: boolean;
  submenu?: MenuItem[];
  // A slider row named by `label`, such as a person's volume; it changes live and keeps the menu open.
  range?: { value: number; min: number; max: number; step: number; format: (value: number) => string; onChange: (value: number) => void };
}

// A row of square shortcuts above a menu's items, such as quick reactions; arrow keys reach them too.
interface MenuHeader {
  label: string;
  items: { label: string; content: ReactNode; pressed?: boolean; onSelect: () => void }[];
}

const menuWidth = 220;
const menuItemHeight = 32;
const rangeItemHeight = 52;

function RangeItem({ id, item }: { id: string; item: MenuItem & { range: NonNullable<MenuItem['range']> } }) {
  const [value, setValue] = useState(item.range.value);
  return (
    <label className="flex flex-col gap-1 rounded-sm px-2 py-1.5 text-sm text-text">
      <span className="flex items-center justify-between gap-2">
        {item.label}
        <span className="font-mono text-xs text-muted">{item.range.format(value)}</span>
      </span>
      <input
        type="range"
        data-menu-item={id}
        tabIndex={-1}
        aria-label={item.label}
        aria-valuetext={item.range.format(value)}
        min={item.range.min}
        max={item.range.max}
        step={item.range.step}
        value={value}
        onChange={(e) => {
          const next = Number(e.target.value);
          setValue(next);
          item.range.onChange(next);
        }}
        className="w-full accent-accent"
      />
    </label>
  );
}

// The open list shared by button menus and right-click menus: fixed position (so scroll containers
// can't clip it), arrow keys, Home/End, Escape, submenus, and closing on outside clicks, scrolls and resizes.
// A submenu renders inside its parent's element, so the parent's outside-click check covers it.
function MenuList({
  id,
  label,
  items,
  header,
  position,
  anchor,
  anchorClickCloses = false,
  autoFocus = true,
  nested = false,
  onClose,
  onCloseAll = onClose,
}: {
  id?: string;
  label: string;
  items: MenuItem[];
  header?: MenuHeader | undefined;
  position: CSSProperties;
  // Clicks on the element that opened the menu don't count as outside clicks, unless anchorClickCloses
  // (a right-clicked row, where only the menu button toggles itself).
  anchor?: HTMLElement | null;
  anchorClickCloses?: boolean;
  // False for a submenu opened by hovering its item; focus stays on the item.
  autoFocus?: boolean;
  nested?: boolean;
  onClose: (restoreFocus: boolean) => void;
  onCloseAll?: (restoreFocus: boolean) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemsId = useId();
  const [sub, setSub] = useState<{ index: number; button: HTMLElement; position: CSSProperties; focus: boolean } | null>(null);
  // On/off items keep the menu open, so the box flips here at once; the items were read when it opened.
  const [flipped, setFlipped] = useState<Record<number, boolean>>({});
  const checkedAt = (i: number, item: MenuItem) => (item.toggle && i in flipped ? flipped[i] : item.checked);
  const closeSub = useCallback((restoreFocus: boolean) => {
    setSub((current) => {
      if (restoreFocus) current?.button.focus();
      return null;
    });
  }, []);

  useEffect(() => {
    if (autoFocus) menuRef.current?.querySelector<HTMLElement>(`[data-menu-item="${itemsId}"]`)?.focus();
    if (nested) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && (anchorClickCloses || !anchor?.contains(target))) onClose(false);
    }
    // Only a scroll that moves the anchor detaches the menu from it; chat scrolling elsewhere doesn't.
    // The scroll event of the opening click's own scroll-into-view arrives after this, so the anchor's
    // position is compared rather than closing on any scroll around it.
    const opened = anchor?.getBoundingClientRect();
    function onScroll(e: Event) {
      const scrolled = e.target as Node;
      if (menuRef.current?.contains(scrolled)) return;
      if (!anchor || !opened) return onClose(false);
      if (scrolled !== document && !scrolled.contains(anchor)) return;
      const now = anchor.getBoundingClientRect();
      if (now.top !== opened.top || now.left !== opened.left) onClose(false);
    }
    const onResize = () => onClose(false);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, anchorClickCloses, autoFocus, itemsId, nested, onClose]);

  // On the way to an open submenu the pointer crosses other items; they take over only once it rests.
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  function hover(index: number, button: HTMLElement) {
    clearTimeout(hoverTimer.current);
    if (sub?.index === index) return;
    const apply = () => (items[index]?.submenu ? openSub(index, button, false) : setSub(null));
    if (sub) hoverTimer.current = setTimeout(apply, 250);
    else apply();
  }

  function openSub(index: number, button: HTMLElement, focus: boolean) {
    const submenu = items[index]?.submenu ?? [];
    const rect = button.getBoundingClientRect();
    const left = rect.right + 4 + menuWidth > window.innerWidth - 8 ? Math.max(8, rect.left - menuWidth - 4) : rect.right + 4;
    const top = Math.max(8, Math.min(rect.top - 4, window.innerHeight - menuHeight(submenu) - 8));
    setSub({ index, button, position: { left, top }, focus });
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const menuItems = [...(menuRef.current?.querySelectorAll<HTMLElement>(`[data-menu-item="${itemsId}"]`) ?? [])];
    const index = menuItems.indexOf(document.activeElement as HTMLElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const current = document.activeElement as HTMLElement | null;
    if (e.key === 'Escape' || (nested && e.key === 'ArrowLeft' && current?.getAttribute('type') !== 'range')) {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    } else if (step) {
      e.preventDefault();
      menuItems[(index + step + menuItems.length) % menuItems.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      menuItems.at(e.key === 'Home' ? 0 : -1)?.focus();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && current?.dataset.menuTile !== undefined) {
      e.preventDefault();
      const tiles = menuItems.filter((el) => el.dataset.menuTile !== undefined);
      tiles[(tiles.indexOf(current) + (e.key === 'ArrowRight' ? 1 : -1) + tiles.length) % tiles.length]?.focus();
    } else if (e.key === 'ArrowRight' && current?.dataset.submenu !== undefined) {
      e.preventDefault();
      openSub(Number(current.dataset.submenu), current, true);
    } else if (e.key === 'Tab') {
      onCloseAll(false);
    }
    // A submenu's keys stay in it.
    if (nested) e.stopPropagation();
  }

  const list = (
    <div
      ref={menuRef}
      id={id}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ ...position, width: menuWidth, '--sis-pop-origin': position.bottom === undefined ? 'top' : 'bottom' } as CSSProperties}
      className="sis-pop-in fixed z-40 flex max-h-[calc(100dvh-1rem)] flex-col overflow-y-auto rounded-lg border border-border bg-raised p-1.5 shadow-pop"
    >
      {header && (
        <div role="group" aria-label={header.label} className="flex shrink-0 gap-1 p-0.5">
          {header.items.map((tile) => (
            <button
              key={tile.label}
              type="button"
              data-menu-item={itemsId}
              data-menu-tile
              role={tile.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={tile.pressed}
              aria-label={tile.label}
              title={tile.label}
              tabIndex={-1}
              className="flex h-9 flex-1 items-center justify-center rounded-md border border-transparent bg-text/7 text-xl leading-none transition-colors duration-100 hover:bg-text/12 focus-visible:bg-text/12 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus aria-checked:border-accent/70 aria-checked:bg-accent-soft"
              onPointerEnter={(e) => hover(-1, e.currentTarget)}
              onClick={() => {
                onCloseAll(true);
                tile.onSelect();
              }}
            >
              {tile.content}
            </button>
          ))}
        </div>
      )}
      {header && items.length > 0 && <div role="separator" className="mx-1.5 my-1 h-px shrink-0 bg-field-border/30" />}
      {items.map((item, i) => (
        <Fragment key={`${i}:${item.label}`}>
          {item.separatorBefore && i > 0 && <div role="separator" className="mx-1.5 my-1 h-px shrink-0 bg-field-border/30" />}
          {item.range ? (
            <RangeItem id={itemsId} item={item as MenuItem & { range: NonNullable<MenuItem['range']> }} />
          ) : (
            <button
              type="button"
              data-menu-item={itemsId}
              data-submenu={item.submenu ? i : undefined}
              role={item.checked === undefined ? 'menuitem' : item.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
              aria-checked={checkedAt(i, item)}
              aria-haspopup={item.submenu ? 'menu' : undefined}
              aria-expanded={item.submenu ? sub?.index === i : undefined}
              tabIndex={-1}
              className={`group/item flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-left text-sm font-medium transition-colors duration-100 focus-visible:outline-none ${
                item.danger
                  ? 'text-danger hover:bg-danger/12 focus-visible:bg-danger/12'
                  : 'text-text hover:bg-hover focus-visible:bg-hover aria-expanded:bg-hover'
              }`}
              onPointerEnter={(e) => hover(i, e.currentTarget)}
              onClick={(e) => {
                if (item.submenu) return openSub(i, e.currentTarget, true);
                if (item.toggle) setFlipped((current) => ({ ...current, [i]: !checkedAt(i, item) }));
                else onCloseAll(true);
                item.onSelect?.();
              }}
            >
              {item.icon && (
                <span
                  aria-hidden
                  className={`flex size-[18px] shrink-0 items-center justify-center ${
                    item.danger ? '' : 'text-muted group-hover/item:text-text group-focus-visible/item:text-text'
                  }`}
                >
                  {item.icon}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.checked !== undefined && !item.toggle && (
                <span
                  aria-hidden
                  className={`flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${
                    item.checked ? 'border-accent' : 'border-field-border'
                  }`}
                >
                  {item.checked && <span className="size-2 rounded-full bg-accent" />}
                </span>
              )}
              {item.toggle && (
                <span
                  aria-hidden
                  className={`flex size-4 shrink-0 items-center justify-center rounded-sm border ${
                    checkedAt(i, item) ? 'border-accent bg-accent text-accent-fg' : 'border-field-border'
                  }`}
                >
                  {checkedAt(i, item) && (
                    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                      <path d="m5 12 5 5 9-10" />
                    </svg>
                  )}
                </span>
              )}
              {item.submenu && (
                <svg aria-hidden width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-faint">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              )}
            </button>
          )}
        </Fragment>
      ))}
      {sub && (
        <div className="contents" onPointerEnter={() => clearTimeout(hoverTimer.current)}>
          <MenuList
            label={items[sub.index]?.label ?? label}
            items={items[sub.index]?.submenu ?? []}
            position={sub.position}
            autoFocus={sub.focus}
            nested
            onClose={closeSub}
            onCloseAll={onCloseAll}
          />
        </div>
      )}
    </div>
  );
  // Portaled out of transformed or layered ancestors (a sidebar row, the drawer) that would trap or cover
  // it; inside a dialog or popover card it stays in it, so their outside-click and focus checks see it inside.
  return nested ? list : createPortal(list, anchor?.closest('dialog, [role=dialog]') ?? document.body);
}

const menuHeight = (items: MenuItem[], header?: MenuHeader) =>
  items.reduce((sum, item) => sum + (item.range ? rangeItemHeight : menuItemHeight), 0) +
  items.filter((item, i) => item.separatorBefore && i > 0).length * 9 +
  (header ? 49 : 0) +
  14;

export function Menu({
  label,
  items,
  buttonClassName,
  focusFallback,
  up,
  className,
  children,
}: {
  label: string;
  // A function is read when the menu renders, for items built on demand.
  items: MenuItem[] | (() => MenuItem[]);
  buttonClassName: string;
  focusFallback?: boolean;
  up?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const open = position !== null;
  const list = typeof items === 'function' ? items() : items;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = useCallback((restoreFocus: boolean) => {
    setPosition(null);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  function toggle() {
    const button = buttonRef.current;
    if (open || !button) return setPosition(null);
    const rect = button.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const openUp = up || (menuHeight(list) > below && rect.top > below);
    const left = Math.min(
      Math.max(8, up ? rect.left : rect.right - menuWidth),
      window.innerWidth - menuWidth - 8,
    );
    // A long menu scrolls inside the room on its side of the button instead of running off screen.
    setPosition(
      openUp
        ? { left, bottom: window.innerHeight - rect.top + 4, maxHeight: rect.top - 12 }
        : { left, top: rect.bottom + 4, maxHeight: below },
    );
  }

  return (
    <div className={className}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-focus-fallback={focusFallback || undefined}
        className={buttonClassName}
        onClick={toggle}
      >
        {children}
      </button>
      {position && (
        <MenuList id={menuId} label={label} items={list} position={position} anchor={buttonRef.current} onClose={close} />
      )}
    </div>
  );
}

// Shown above a round button on hover and keyboard focus; the button's aria-label carries the name.
// `end` lines it up with the button's right edge, for buttons at the right edge of the screen.
export function Tooltip({ label, align = 'center', children }: { label: string; align?: 'center' | 'end'; children: ReactNode }) {
  return (
    <span className="group/tip relative flex">
      {children}
      <span
        aria-hidden
        className={`sis-tip-in pointer-events-none absolute bottom-full z-20 mb-2 ${align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2'} hidden rounded-lg border border-border bg-raised px-2.5 py-1.5 text-sm font-medium whitespace-nowrap text-text shadow-pop group-hover/tip:block group-has-[:focus-visible]/tip:block pointer-coarse:hidden!`}
      >
        {label}
        <span
          className={`absolute top-full -mt-1 size-2 rotate-45 border-r border-b border-border bg-raised ${align === 'end' ? 'right-3' : 'left-1/2 -ml-1'}`}
        />
      </span>
    </span>
  );
}

// Text fields and a right click on selected text keep the browser's own menu (cut, copy, paste, spelling).
export function keepsNativeMenu(target: EventTarget | null) {
  if (!(target instanceof Node)) return false;
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input:not([type=range]), textarea, select'))) return true;
  const selection = window.getSelection();
  return !!selection?.toString() && selection.containsNode(target, true);
}

const opensMenu = (e: ReactKeyboardEvent) => e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');

// A right-click menu: spread `handlers` on the target and render `menu` next to it. The context menu
// key and Shift+F10 open it from the focused element inside the target; macOS has neither as a native
// shortcut, so the keydown is handled here rather than relying on the browser's contextmenu event.
export function useContextMenu(label: string, items: () => MenuItem[], header?: () => MenuHeader | undefined) {
  const [state, setState] = useState<{
    position: CSSProperties;
    items: MenuItem[];
    header: MenuHeader | undefined;
    target: HTMLElement;
    focus: HTMLElement;
  } | null>(null);
  const openedByKey = useRef(-Infinity);
  const close = useCallback((restoreFocus: boolean) => {
    setState((current) => {
      if (restoreFocus && current?.focus.isConnected) current.focus.focus();
      return null;
    });
  }, []);

  function open(target: HTMLElement, focus: HTMLElement, x: number, y: number, list: MenuItem[]) {
    const left = Math.min(Math.max(8, x), window.innerWidth - menuWidth - 8);
    const shortcuts = header?.();
    const height = menuHeight(list, shortcuts);
    const top = y + height + 8 > window.innerHeight ? Math.max(8, y - height) : y;
    setState({ position: { left, top }, items: list, header: shortcuts, target, focus });
  }

  function onContextMenu(e: ReactMouseEvent<HTMLElement>) {
    // A nested target (a voice participant) handled it, or it bubbled out of a portal (a profile card).
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node) || keepsNativeMenu(e.target)) return;
    // The context menu key also fires this event after the keydown that already opened the menu.
    if (performance.now() - openedByKey.current < 1000) return e.preventDefault();
    const list = items();
    if (list.length === 0) return;
    e.preventDefault();
    const focus = (e.target as HTMLElement).closest<HTMLElement>('a, button, [tabindex]') ?? e.currentTarget;
    open(e.currentTarget, focus, e.clientX, e.clientY, list);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLElement>) {
    if (!opensMenu(e) || e.defaultPrevented || !(e.target instanceof HTMLElement) || keepsNativeMenu(e.target)) return;
    if (!e.currentTarget.contains(e.target)) return;
    const list = items();
    if (list.length === 0) return;
    e.preventDefault();
    openedByKey.current = performance.now();
    const rect = e.target.getBoundingClientRect();
    open(e.currentTarget, e.target, rect.left + 16, rect.bottom, list);
  }

  const menu = state && (
    <MenuList
      label={label}
      items={state.items}
      header={state.header}
      position={state.position}
      anchor={state.target}
      anchorClickCloses
      onClose={close}
    />
  );
  return { handlers: { onContextMenu, onKeyDown }, menu };
}

export function useCopy() {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy(key: string, text: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), 2000);
    } catch (err) {
      console.error('Clipboard write failed', err);
      setError(t('errors.clipboard', { text }));
    }
  }

  return { copied, error, copy, reset: () => setError(null) };
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join('')
    .toLocaleUpperCase('tr-TR');
}

// Same name, same tint: a stable fallback color for avatars and server icons without an image.
export function tintOf(name: string) {
  // FNV-1a: a multiplier of 31 would leave hash % 6 depending on little more than the letter sum.
  let hash = 0x811c9dc5;
  for (const char of name) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  return `var(--sis-tint-${(hash >>> 0) % 6})`;
}

const avatarSizes = {
  sm: 'size-5 text-[10px]',
  md: 'size-8 text-sm',
  chat: 'size-10 text-base',
  lg: 'size-20 text-2xl',
  xl: 'size-22 text-3xl sm:size-28 sm:text-4xl',
};

// The presence dot grows with the avatar, so on a profile it still reads from across the card.
const presenceSizes: Record<keyof typeof avatarSizes, string> = {
  sm: '-right-0.5 -bottom-0.5 size-3.5 ring-[3px]',
  md: '-right-0.5 -bottom-0.5 size-3.5 ring-[3px]',
  chat: '-right-0.5 -bottom-0.5 size-3.5 ring-[3px]',
  lg: 'right-0.5 bottom-0.5 size-5 ring-4',
  xl: 'right-1 bottom-1 size-6 ring-4',
};

const presenceDot: Record<Presence, string> = {
  ONLINE: 'bg-success',
  IDLE: 'bg-warning',
  DND: 'bg-danger',
  OFFLINE: 'border-2 border-faint bg-transparent',
};

export function PresenceDot({ presence }: { presence: Presence }) {
  return <span aria-hidden className={`inline-block size-2.5 shrink-0 rounded-full ${presenceDot[presence]}`} />;
}

// `ring` is the background the avatar sits on, so the presence dot gets a cut-out edge.
const ringColors = { surface: 'ring-surface', sunken: 'ring-sunken', base: 'ring-canvas', raised: 'ring-raised' };

// Shown next to the names of bot accounts and webhook messages.
export function BotBadge({ webhook, imported }: { webhook?: boolean; imported?: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      title={imported ? t('common.importedTitle') : undefined}
      className="inline-flex h-4 shrink-0 items-center rounded-sm border border-field-border px-1 text-[10px] font-bold tracking-wide text-muted"
    >
      {t(imported ? 'common.importedBadge' : webhook ? 'common.webhookBadge' : 'common.botBadge')}
    </span>
  );
}

// The server tag a user picked to show next to their name.
export function ServerTagBadge({ tag }: { tag: PublicUser['tag'] }) {
  const { t } = useTranslation('serverAdmin');
  if (!tag) return null;
  return (
    <span
      title={t('tag.badgeTitle', { tag: tag.text })}
      className="inline-flex h-4 shrink-0 items-center rounded-sm bg-raised px-1 font-mono text-[10px] font-semibold tracking-wide text-muted"
    >
      {tag.text}
    </span>
  );
}

// The icon of a member's highest role that has one: an uploaded image or a unicode emoji.
export function RoleIcon({ icon }: { icon: { name: string; iconUrl: string | null; iconEmoji: string | null } | null | undefined }) {
  if (!icon) return null;
  if (icon.iconUrl) return <img src={icon.iconUrl} alt={icon.name} title={icon.name} className="inline-block size-4 shrink-0 object-contain" />;
  return (
    <span role="img" aria-label={icon.name} title={icon.name} className="shrink-0 text-sm leading-none">
      {icon.iconEmoji}
    </span>
  );
}

// With autoplay off an image shows its first frame and only moves while the pointer is on it.
export function AnimatedImage({ still, onLoad, ...img }: { still: boolean } & ComponentProps<'img'>) {
  const [hovered, setHovered] = useState(false);
  const [frame, setFrame] = useState<string | null>(null);
  if (!still) return <img onLoad={onLoad} {...img} />;
  return (
    <img
      {...img}
      src={hovered || !frame ? img.src : frame}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onLoad={(e) => {
        onLoad?.(e);
        const el = e.currentTarget;
        if (frame || !el.naturalWidth) return;
        const scale = Math.min(1, 640 / el.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(el.naturalWidth * scale);
        canvas.height = Math.round(el.naturalHeight * scale);
        canvas.getContext('2d')?.drawImage(el, 0, 0, canvas.width, canvas.height);
        try {
          setFrame(canvas.toDataURL('image/png'));
        } catch (err) {
          // A cross-origin image can't be read back; it keeps playing rather than vanish.
          console.warn('First frame of an image unavailable', err);
        }
      }}
    />
  );
}

export function Avatar({
  user,
  size = 'md',
  presence,
  ring = 'surface',
}: {
  user: { username: string; avatarUrl: string | null };
  size?: keyof typeof avatarSizes;
  presence?: Presence | undefined;
  ring?: keyof typeof ringColors;
}) {
  const { t } = useTranslation();
  const lowData = useLowData();
  // Avatars of imported Discord messages can be gone at Discord; initials stand in.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  return (
    <span className={`relative inline-flex shrink-0 ${avatarSizes[size]}`}>
      {user.avatarUrl && user.avatarUrl !== brokenUrl ? (
        <AnimatedImage
          still={lowData}
          src={user.avatarUrl}
          alt=""
          className="size-full rounded-full object-cover"
          onError={() => setBrokenUrl(user.avatarUrl)}
        />
      ) : (
        <span
          aria-hidden
          className="flex size-full items-center justify-center rounded-full font-semibold text-white"
          style={{ background: tintOf(user.username) }}
        >
          {user.username.charAt(0).toLocaleUpperCase('tr-TR')}
        </span>
      )}
      {presence && (
        <span
          role="img"
          aria-label={t(`presence.${presence}`)}
          title={t(`presence.${presence}`)}
          className={`absolute rounded-full ${presenceSizes[size]} ${ringColors[ring]} ${presenceDot[presence]}`}
        />
      )}
    </span>
  );
}

export function ServerIcon({
  server,
  large,
  small,
  tiny,
  rail,
}: {
  // The tint follows the id when there is one, so two servers with the same name still look different.
  server: { id?: string; name: string; iconUrl: string | null };
  large?: boolean;
  small?: boolean;
  // A quarter of a rail icon, for the grid of a closed server folder.
  tiny?: boolean;
  // Server rail size; the rail item clips the corners.
  rail?: boolean;
}) {
  const size = large
    ? 'size-16 rounded-xl text-xl'
    : small
      ? 'size-6 rounded-md text-[10px]'
      : tiny
        ? 'size-4 rounded-[4px] text-[7px]'
        : rail
          ? 'size-12 text-[15px]'
          : 'size-11 rounded-lg text-sm';
  if (server.iconUrl) return <img src={server.iconUrl} alt="" className={`${size} shrink-0 object-cover`} />;
  return (
    <span
      aria-hidden
      className={`${size} flex shrink-0 items-center justify-center font-semibold text-white`}
      style={{ background: tintOf(server.id ?? server.name) }}
    >
      {initials(server.name)}
    </span>
  );
}

export function Fog({ tint = 0, lantern }: { tint?: number; lantern: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <span
        className="sis-drift absolute top-1/4 -left-1/4 h-3/4 w-[85%] rounded-full opacity-40 blur-3xl"
        style={{ background: `var(--sis-tint-${tint})` }}
      />
      <span
        className="sis-drift absolute -right-1/4 bottom-[-10%] h-2/3 w-3/4 rounded-full bg-hover opacity-70 blur-3xl"
        style={{ animationDelay: '-17s' }}
      />
      <span className={`absolute rounded-full bg-accent/30 blur-3xl ${lantern}`} />
    </div>
  );
}

// Public pages name themselves in the tab and in search results; the app sets its own title.
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}

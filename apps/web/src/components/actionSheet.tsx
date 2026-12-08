import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { secondaryButton, type MenuItem } from '../ui';

const narrowQuery = window.matchMedia('(max-width: 639px)');

function subscribeNarrow(onChange: () => void) {
  narrowQuery.addEventListener('change', onChange);
  return () => narrowQuery.removeEventListener('change', onChange);
}

export const useNarrowScreen = () => useSyncExternalStore(subscribeNarrow, () => narrowQuery.matches);

// A menu as a sheet along the bottom edge with finger-sized rows; phones get it instead of a dropdown.
// A submenu replaces the list in place, with a way back.
export function ActionSheet({
  label,
  items: rootItems,
  header,
  onClose,
}: {
  label: string;
  items: MenuItem[];
  // Shown above the root list only, e.g. the message sheet's reaction row.
  header?: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const [submenu, setSubmenu] = useState<MenuItem | null>(null);
  const items = submenu?.submenu ?? rootItems;

  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.showModal();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      // Rendered inside the row that opened it; clicks here must not reach that row's own handlers.
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      className="mt-auto mb-0 max-h-[85dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border-t border-border bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-text backdrop:bg-sunken/75"
    >
      {!submenu && header}
      <div role="menu" aria-label={submenu?.label ?? label} className="flex flex-col">
        {items.map((item, i) => (
          <Fragment key={`${i}:${item.label}`}>
            {item.separatorBefore && i > 0 && <div role="separator" className="mx-3 my-1 h-px bg-border" />}
            {item.range ? (
              <SheetRange item={item as MenuItem & { range: NonNullable<MenuItem['range']> }} />
            ) : (
              <button
                type="button"
                role={item.checked === undefined ? 'menuitem' : item.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                aria-checked={item.checked}
                aria-haspopup={item.submenu ? 'menu' : undefined}
                className={`flex h-11 shrink-0 items-center gap-3 rounded-md px-3 text-left hover:bg-hover aria-checked:font-semibold ${
                  item.danger ? 'text-danger' : 'text-text'
                }`}
                onClick={() => {
                  if (item.submenu) return setSubmenu(item);
                  onClose();
                  item.onSelect?.();
                }}
              >
                {item.icon}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.toggle && item.checked && <span aria-hidden>✓</span>}
                {item.submenu && <span aria-hidden className="text-faint">›</span>}
              </button>
            )}
          </Fragment>
        ))}
      </div>
      <button type="button" className={`${secondaryButton} mt-2 h-11! w-full`} onClick={() => (submenu ? setSubmenu(null) : onClose())}>
        {submenu ? t('actions.back') : t('actions.cancel')}
      </button>
    </dialog>
  );
}

function SheetRange({ item }: { item: MenuItem & { range: NonNullable<MenuItem['range']> } }) {
  const [value, setValue] = useState(item.range.value);
  return (
    <label className="flex flex-col gap-2 px-3 py-2 text-text">
      <span className="flex items-center justify-between">
        {item.label}
        <span className="font-mono text-sm text-muted">{item.range.format(value)}</span>
      </span>
      <input
        type="range"
        aria-label={item.label}
        aria-valuetext={item.range.format(value)}
        min={item.range.min}
        max={item.range.max}
        step={item.range.step}
        value={value}
        onChange={(e) => {
          setValue(Number(e.target.value));
          item.range.onChange(Number(e.target.value));
        }}
        className="w-full accent-accent"
      />
    </label>
  );
}

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { escapeHandledElsewhere } from '../ui';
import { ChevronLeftIcon, CloseIcon } from '../icons';

// One panel at a time opens beside the page (search, inbox, threads, a thread, pins, channel info):
// inline from lg up, a full-screen sheet with Back below it.
export const wideQuery = '(min-width: 64rem)';
export const isWide = () => window.matchMedia(wideQuery).matches;

interface OpenPanel {
  id: string;
  // The panel Back returns to on phones, e.g. search results after opening a thread from them.
  back?: string | undefined;
  // Owner-specific: which tab the inbox opens on.
  detail?: string | undefined;
}

interface Host {
  current: OpenPanel | null;
  open: (id: string, options?: { back?: string | undefined; detail?: string | undefined }) => void;
  close: () => void;
  back: () => void;
  slot: HTMLElement | null;
  register: (id: string) => () => void;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
}

const HostContext = createContext<Host | null>(null);

const widthKey = 'sisoda-side-panel-width';
const minWidth = 320;
const defaultWidth = 440;
const maxWidth = () => Math.max(minWidth, Math.min(800, window.innerWidth - 640));

function storedWidth() {
  const value = Number(localStorage.getItem(widthKey));
  return Number.isFinite(value) && value >= minWidth ? value : defaultWidth;
}

const editable = 'input, textarea, select, [contenteditable]';

export function RightPanelHost({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<OpenPanel | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(storedWidth);
  const [mounted, setMounted] = useState<string[]>([]);
  const opener = useRef<Element | null>(null);
  const currentRef = useRef(current);
  currentRef.current = current;

  const open = useCallback((id: string, options: { back?: string | undefined; detail?: string | undefined } = {}) => {
    if (!currentRef.current) opener.current = document.activeElement;
    setExpanded(false);
    setCurrent({ id, back: options.back, detail: options.detail });
  }, []);

  const close = useCallback(() => {
    const slotEl = document.getElementById('side-panel');
    const focusInside = !!slotEl?.contains(document.activeElement) || document.activeElement === document.body;
    setCurrent(null);
    setExpanded(false);
    const target = opener.current;
    opener.current = null;
    if (focusInside && target instanceof HTMLElement && target.isConnected) requestAnimationFrame(() => target.focus());
  }, []);

  const back = useCallback(() => {
    const previous = currentRef.current?.back;
    if (previous) setCurrent({ id: previous });
    else close();
  }, [close]);

  // Several components may render the same id across a remount; only drop the panel once none does.
  const register = useCallback((id: string) => {
    setMounted((list) => [...list, id]);
    return () => {
      setMounted((list) => {
        const index = list.indexOf(id);
        return index === -1 ? list : [...list.slice(0, index), ...list.slice(index + 1)];
      });
    };
  }, []);

  const shown = !!current && mounted.includes(current.id);

  useEffect(() => {
    if (!current || mounted.includes(current.id)) return;
    // The owner unmounted (say, the page changed); give a remounting owner a tick to register again.
    const timer = setTimeout(() => {
      if (currentRef.current?.id === current.id) setCurrent(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [current, mounted]);

  useEffect(() => {
    if (!shown) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || escapeHandledElsewhere(e)) return;
      const target = e.target instanceof Element ? e.target : null;
      const inPanel = !!target && !!document.getElementById('side-panel')?.contains(target);
      const fromOpener = !!target && opener.current instanceof Element && opener.current.contains(target);
      // The channel's own composer keeps Esc for itself.
      if (!inPanel && !fromOpener && target?.closest(editable)) return;
      e.preventDefault();
      close();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shown, close]);

  const host = useMemo<Host>(
    () => ({ current, open, close, back, slot, register, expanded, setExpanded }),
    [current, open, close, back, slot, register, expanded],
  );

  return (
    <HostContext value={host}>
      <div className="flex min-h-0 flex-1">
        <div className={`flex min-w-0 flex-1 flex-col ${shown && expanded ? 'lg:hidden' : ''}`}>{children}</div>
        {shown && (
          <div
            id="side-panel"
            ref={setSlot}
            style={{ '--side-panel-width': `${width}px` } as CSSProperties}
            className={`sis-layer fixed inset-0 z-20 flex flex-col bg-canvas pt-[env(safe-area-inset-top)] lg:relative lg:z-auto lg:shrink-0 lg:border-l lg:border-border lg:pt-0 ${
              expanded ? 'lg:flex-1' : 'lg:w-(--side-panel-width)'
            }`}
          >
            {!expanded && <ResizeHandle width={width} onResize={setWidth} />}
          </div>
        )}
      </div>
    </HostContext>
  );
}

function ResizeHandle({ width, onResize }: { width: number; onResize: (width: number) => void }) {
  const { t } = useTranslation();
  const start = useRef<{ x: number; width: number } | null>(null);
  const latest = useRef(width);
  latest.current = width;

  const apply = (next: number) => {
    const clamped = Math.round(Math.min(maxWidth(), Math.max(minWidth, next)));
    onResize(clamped);
    try {
      localStorage.setItem(widthKey, String(clamped));
    } catch (err) {
      console.warn('Device storage not writable', err);
    }
  };

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width: latest.current };
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    apply(start.current.width + start.current.x - e.clientX);
  }
  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') apply(latest.current + step);
    else if (e.key === 'ArrowRight') apply(latest.current - step);
    else return;
    e.preventDefault();
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('sidePanel.resize')}
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth()}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (start.current = null)}
      onKeyDown={onKeyDown}
      className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize outline-none hover:bg-accent/40 focus-visible:bg-accent/60 lg:block"
    />
  );
}

export function useRightPanel(id: string) {
  const host = use(HostContext);
  if (!host) throw new Error('useRightPanel needs a RightPanelHost');
  const isOpen = host.current?.id === id;
  return {
    isOpen,
    current: host.current,
    detail: isOpen ? host.current?.detail : undefined,
    open: (options?: { back?: string | undefined; detail?: string | undefined }) => host.open(id, options),
    openOther: host.open,
    toggle: () => (isOpen ? host.close() : host.open(id)),
    close: host.close,
  };
}

const headerButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors duration-(--sis-duration-fast) hover:bg-text/7 hover:text-text aria-pressed:text-text';

// The open panel's frame; render it only while the owner's panel is open. `focus` picks where the
// keyboard lands: the heading, the panel's message box, or nowhere (the search box keeps it).
export function RightPanel({
  id,
  title,
  label,
  actions,
  expandable = false,
  focus = 'heading',
  closeLabel,
  children,
}: {
  id: string;
  title: ReactNode;
  label: string;
  actions?: ReactNode;
  expandable?: boolean;
  focus?: 'heading' | 'composer' | 'none';
  closeLabel?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const host = use(HostContext);
  if (!host) throw new Error('RightPanel needs a RightPanelHost');
  const { register, slot } = host;
  const headingId = useId();
  const ref = useRef<HTMLElement>(null);

  useLayoutEffect(() => register(id), [register, id]);

  useEffect(() => {
    const panel = ref.current;
    if (!panel || panel.contains(document.activeElement)) return;
    if (focus === 'none' && isWide()) return;
    const frame = requestAnimationFrame(() => {
      const box = focus === 'composer' && window.matchMedia('(pointer: fine)').matches ? panel.querySelector<HTMLElement>('textarea') : null;
      (box ?? panel.querySelector<HTMLElement>(`#${CSS.escape(headingId)}`))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
    // Only when the panel (or what it shows) opens, not on every render.
  }, [slot, id, focus, headingId]);

  if (!slot) return null;
  const showBack = !!host.current?.back;
  return createPortal(
    <section ref={ref} aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border pr-2 pl-2 lg:pl-4">
        <button type="button" className={`${headerButton} lg:hidden`} aria-label={t('sidePanel.back')} title={t('sidePanel.back')} onClick={host.back}>
          <ChevronLeftIcon />
        </button>
        {showBack && (
          <button type="button" className={`${headerButton} max-lg:hidden`} aria-label={t('sidePanel.back')} title={t('sidePanel.back')} onClick={host.back}>
            <ChevronLeftIcon />
          </button>
        )}
        <h2 id={headingId} tabIndex={-1} className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold outline-none">
          {title}
        </h2>
        {actions}
        {expandable && (
          <button
            type="button"
            className={`${headerButton} max-lg:hidden`}
            aria-pressed={host.expanded}
            aria-label={host.expanded ? t('sidePanel.collapse') : t('sidePanel.expand')}
            title={host.expanded ? t('sidePanel.collapse') : t('sidePanel.expand')}
            onClick={() => host.setExpanded(!host.expanded)}
          >
            <ExpandIcon expanded={host.expanded} />
          </button>
        )}
        <button type="button" className={`${headerButton} max-lg:hidden`} aria-label={closeLabel ?? t('sidePanel.close')} title={closeLabel ?? t('sidePanel.close')} onClick={host.close}>
          <CloseIcon />
        </button>
      </header>
      {children}
    </section>,
    slot,
  );
}

function ExpandIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {expanded ? (
        <>
          <path d="M4 14h6v6" />
          <path d="M20 10h-6V4" />
          <path d="m14 10 7-7" />
          <path d="m3 21 7-7" />
        </>
      ) : (
        <>
          <path d="M15 3h6v6" />
          <path d="M9 21H3v-6" />
          <path d="m21 3-7 7" />
          <path d="m3 21 7-7" />
        </>
      )}
    </svg>
  );
}

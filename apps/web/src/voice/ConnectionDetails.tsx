import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { escapeHandledElsewhere } from '../ui';
import { LockIcon } from '../icons';
import { connectionInfo, useVoice, type ConnectionInfo } from './connection';

const chartWidth = 256;
const chartHeight = 72;
const highPingMs = 250;
const qualityKey = {
  excellent: 'qualityExcellent',
  good: 'qualityGood',
  poor: 'qualityPoor',
  lost: 'qualityLost',
  unknown: 'qualityUnknown',
} as const satisfies Record<ConnectionInfo['quality'], string>;

function pingTone(ms: number) {
  return ms >= highPingMs ? 'text-danger' : ms >= 120 ? 'text-warning' : 'text-success';
}

function PingChart({ pings }: { pings: ConnectionInfo['pings'] }) {
  const { t } = useTranslation('voice');
  const top = Math.max(100, Math.ceil(Math.max(...pings.map((p) => p.ms)) / 50) * 50);
  const y = (ms: number) => chartHeight - (ms / top) * chartHeight;
  const last = pings.at(-1);
  // Five minutes of samples fill the width; a fresh connection starts at the right edge.
  const span = 5 * 60_000;
  const end = last?.at ?? 0;
  const points = pings.map((p) => `${chartWidth - ((end - p.at) / span) * chartWidth},${y(p.ms)}`).join(' ');
  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        className="h-18 w-full overflow-visible rounded-md bg-sunken"
        role="img"
        aria-label={t('panel.pingChart')}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={chartWidth} y1={chartHeight * f} y2={chartHeight * f} className="stroke-border" />
        ))}
        {last && (
          <polyline
            points={pings.length === 1 ? `${chartWidth - 2},${y(last.ms)} ${chartWidth},${y(last.ms)}` : points}
            fill="none"
            strokeWidth={2}
            strokeLinejoin="round"
            className={`stroke-current ${pingTone(last.ms)}`}
          />
        )}
        <text x={chartWidth - 4} y={11} textAnchor="end" className="fill-muted text-[10px]">
          {top} ms
        </text>
      </svg>
    </figure>
  );
}

export function ConnectionDetails({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('voice');
  const voice = useVoice();
  const ref = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<ConnectionInfo | null>(null);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      connectionInfo()
        .then((next) => {
          if (live) setInfo(next);
        })
        .catch((err: unknown) => console.error('Reading voice connection stats failed', err));
    refresh();
    const timer = setInterval(refresh, 2_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) onClose();
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const pings = info?.pings ?? [];
  const last = pings.at(-1)?.ms;
  const average = pings.length ? Math.round(pings.reduce((sum, p) => sum + p.ms, 0) / pings.length) : null;
  const rows: [string, string][] = [
    [t('panel.averagePing'), average === null ? t('panel.noPing') : `${average} ms`],
    [t('panel.lastPing'), last === undefined ? t('panel.noPing') : `${last} ms`],
    [t('panel.quality'), t(`panel.${qualityKey[info?.quality ?? 'unknown']}`)],
  ];
  if (info?.route) {
    const protocol = info.route.protocol.toUpperCase();
    rows.push([t('panel.route'), t(info.route.relay ? 'panel.routeRelay' : 'panel.routeDirect', { protocol })]);
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t('panel.details')}
      style={{ '--sis-pop-origin': 'bottom' } as CSSProperties}
      className="sis-pop-in absolute bottom-full left-0 z-30 mb-2 flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-3 rounded-lg border border-border bg-raised p-3 shadow-pop"
    >
      <PingChart pings={pings} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 text-right font-medium text-text">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted">{t('panel.highPing')}</p>
      {!voice.encrypted ? null : voice.e2eeCode ? (
        <p className="flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-1.5 text-xs font-medium text-success">
          <LockIcon />
          {t('e2ee.badge')}
          <span className="ml-auto font-mono tabular-nums">{voice.e2eeCode}</span>
        </p>
      ) : (
        <p className="flex items-center gap-1.5 rounded-md bg-hover px-2 py-1.5 text-xs font-medium text-warning">
          <LockIcon />
          {t('e2ee.pending')}
        </p>
      )}
    </div>
  );
}

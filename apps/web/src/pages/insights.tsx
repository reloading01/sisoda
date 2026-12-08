import { INSIGHTS_RANGES, type InsightsDay, type InsightsResponse, type ServerDetail } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { FormError } from '../ui';
import { HashIcon } from '../icons';
import { Gate, Section } from './settings';

const shortDay = (day: string, language: string) =>
  new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

// One series as bars, or as a line for running totals; the last value and the range sum sit above it.
function Chart({
  title,
  days,
  values,
  line,
  total,
  tone = 'text-muted',
}: {
  title: string;
  days: InsightsDay[];
  values: number[];
  line?: boolean;
  total: string;
  tone?: string;
}) {
  const { i18n } = useTranslation();
  const width = 600;
  const height = 120;
  const max = Math.max(1, ...values);
  const min = line ? Math.min(...values) : 0;
  const span = Math.max(1, max - min);
  const step = width / values.length;
  const y = (v: number) => height - 4 - ((v - min) / span) * (height - 12);
  const first = days[0];
  const last = days.at(-1);
  return (
    <figure className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-muted">{title}</span>
        <span className="text-lg font-semibold tabular-nums">{total}</span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className={`h-28 w-full ${tone}`} role="img" aria-label={title}>
        {line ? (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            points={values.map((v, i) => `${i * step + step / 2},${y(v)}`).join(' ')}
          />
        ) : (
          values.map((v, i) => (
            <rect key={days[i]?.day} x={i * step + step * 0.15} width={step * 0.7} y={y(v)} height={Math.max(0, height - 4 - y(v))} rx="1.5" fill="currentColor">
              <title>{`${days[i] ? shortDay(days[i].day, i18n.language) : ''}: ${v}`}</title>
            </rect>
          ))
        )}
      </svg>
      {first && last && (
        <div className="flex justify-between text-[11px] text-faint">
          <span>{shortDay(first.day, i18n.language)}</span>
          <span>{shortDay(last.day, i18n.language)}</span>
        </div>
      )}
    </figure>
  );
}

export function ChartIcon() {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M3.5 16.5h13M6 13V9M10 13V5M14 13v-6" />
    </svg>
  );
}

export function ServerInsightsSettings() {
  return <Gate path="insights">{(server) => <Insights server={server} />}</Gate>;
}

function Insights({ server }: { server: ServerDetail }) {
  const { t, i18n } = useTranslation('serverAdmin');
  const [range, setRange] = useState<(typeof INSIGHTS_RANGES)[number]>(30);
  const insights = useQuery({
    queryKey: ['insights', server.id, range],
    queryFn: () => api<InsightsResponse>(`/api/servers/${server.id}/insights?days=${range}`),
  });
  const days = insights.data?.days ?? [];
  const sum = (key: 'joins' | 'leaves' | 'messages' | 'voiceMinutes') => days.reduce((all, d) => all + d[key], 0);
  const number = (n: number) => n.toLocaleString(i18n.language);
  return (
    <Section title={t('insights.title')} description={t('insights.intro')}>
      <div role="radiogroup" aria-label={t('insights.range')} className="flex gap-1">
        {INSIGHTS_RANGES.map((r) => (
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={range === r}
            className={`h-8 rounded-md px-3 text-sm ${range === r ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'}`}
            onClick={() => setRange(r)}
          >
            {t('insights.days', { count: r })}
          </button>
        ))}
      </div>
      <FormError message={insights.error?.message} />
      {insights.isPending && <p className="text-sm text-muted">{t('insights.loading')}</p>}
      {insights.data && (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            <Chart title={t('insights.members')} days={days} values={days.map((d) => d.members)} line tone="text-accent" total={number(days.at(-1)?.members ?? 0)} />
            <Chart title={t('insights.messages')} days={days} values={days.map((d) => d.messages)} total={number(sum('messages'))} />
            <Chart title={t('insights.joins')} days={days} values={days.map((d) => d.joins)} tone="text-success" total={sum('joins') ? `+${number(sum('joins'))}` : '0'} />
            <Chart title={t('insights.leaves')} days={days} values={days.map((d) => d.leaves)} tone="text-danger" total={sum('leaves') ? `−${number(sum('leaves'))}` : '0'} />
            <Chart title={t('insights.voice')} days={days} values={days.map((d) => d.voiceMinutes)} total={t('insights.minutes', { count: sum('voiceMinutes') })} />
            <section className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
              <h3 className="text-sm font-medium text-muted">{t('insights.topChannels')}</h3>
              {insights.data.topChannels.length === 0 && <p className="text-sm text-faint">{t('insights.noMessages')}</p>}
              <ol className="flex flex-col gap-1.5">
                {insights.data.topChannels.map((channel) => {
                  const top = insights.data.topChannels[0]?.messages ?? 1;
                  return (
                    <li key={channel.id} className="flex flex-col gap-1">
                      <div className="flex items-center gap-1.5 text-sm">
                        <span className="text-faint [&_svg]:size-3.5">
                          <HashIcon />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                        <span className="text-xs text-muted tabular-nums">{number(channel.messages)}</span>
                      </div>
                      <span className="h-1 rounded-full bg-raised">
                        <span className="block h-full rounded-full bg-muted" style={{ width: `${(channel.messages / top) * 100}%` }} />
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          </div>
          <p className="text-xs text-faint">{t('insights.limits')}</p>
        </>
      )}
    </Section>
  );
}

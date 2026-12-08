import { relativeTime, timestampFormats, type TimestampStyle } from '@sisoda/shared';
import i18next from 'i18next';
import { useEffect, useState } from 'react';

const formatters = new Map<string, Intl.DateTimeFormat>();
// null keeps the language's own 12 or 24 hour clock.
let clock: '12' | '24' | null = null;

export function setClock(value: '12' | '24' | null) {
  clock = value;
}

function dateFormat(key: string, options: Intl.DateTimeFormatOptions) {
  const id = `${i18next.language}:${clock}:${key}`;
  let format = formatters.get(id);
  if (!format) {
    const hasTime = options.timeStyle !== undefined || options.hour !== undefined;
    format = new Intl.DateTimeFormat(i18next.language, clock && hasTime ? { ...options, hourCycle: clock === '12' ? 'h12' : 'h23' } : options);
    formatters.set(id, format);
  }
  return format;
}

export function formatDateTime(value: string | Date) {
  return dateFormat('dateTime', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export function formatDate(value: string | Date) {
  return dateFormat('date', { dateStyle: 'medium' }).format(new Date(value));
}

export function formatFullDateTime(value: string | Date) {
  return dateFormat('full', { dateStyle: 'full', timeStyle: 'short' }).format(new Date(value));
}

// For <input type="datetime-local">, which takes local time without a zone.
export function toLocalInput(value: string | Date) {
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatTime(value: string | Date) {
  return dateFormat('time', { timeStyle: 'short' }).format(new Date(value));
}

// "Cmt 15 Kas · 20:00": a scheduling poll's time, weekday first in every language.
export function formatSlot(value: string | Date) {
  const date = new Date(value);
  const weekday = dateFormat('weekday', { weekday: 'short' }).format(date);
  return `${weekday} ${dateFormat('dayMonth', { day: 'numeric', month: 'short' }).format(date)} · ${formatTime(date)}`;
}

export function formatDay(value: string | Date) {
  return dateFormat('day', { dateStyle: 'full' }).format(new Date(value));
}

// First day of the week for the language, 0 = Sunday; Monday where the browser has no week info.
export function weekStart() {
  const locale = new Intl.Locale(i18next.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

// A <t:...> timestamp in the viewer's own language and time zone.
export function formatTimestamp(ms: number, style: TimestampStyle, now = Date.now()) {
  if (style !== 'R') return dateFormat(`timestamp-${style}`, timestampFormats[style]).format(ms);
  let format = relativeFormats.get(i18next.language);
  if (!format) {
    format = new Intl.RelativeTimeFormat(i18next.language, { numeric: 'always' });
    relativeFormats.set(i18next.language, format);
  }
  const { value, unit } = relativeTime(ms, now);
  return format.format(value, unit);
}

export function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${new Intl.NumberFormat(i18next.language, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

export function formatPercent(ratio: number) {
  return new Intl.NumberFormat(i18next.language, { style: 'percent' }).format(ratio);
}

// Rough remaining time for countdowns: "45 saniye", "12 dakika", "3 saat", "2 gün".
export function formatRemaining(ms: number) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return i18next.t('time.seconds', { count: seconds });
  if (seconds < 3600) return i18next.t('time.minutes', { count: Math.ceil(seconds / 60) });
  if (seconds < 86400) return i18next.t('time.hours', { count: Math.ceil(seconds / 3600) });
  return i18next.t('time.days', { count: Math.ceil(seconds / 86400) });
}

// Current time, refreshed every second while `active`.
export function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

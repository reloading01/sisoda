import { relativeTime, timestampFormats, type TimestampStyle } from '@sisoda/shared';
import i18next from './i18n';

export const locale = () => (i18next.language === 'en' ? 'en-GB' : 'tr-TR');

// null keeps the language's own 12 or 24 hour clock (the account's appearance setting).
let clock: '12' | '24' | null = null;

export function setClock(value: '12' | '24' | null) {
  clock = value;
}

export function formatTime(value: string) {
  return new Date(value).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', ...(clock && { hour12: clock === '12' }) });
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export const sameDay = (a: string, b: string) => dayKey(new Date(a)) === dayKey(new Date(b));

export function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

export function formatDay(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return i18next.t('chat.today');
  if (dayKey(date) === dayKey(yesterday)) return i18next.t('chat.yesterday');
  return date.toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' });
}

export const formatDateTime = (value: string) => `${formatDay(value)} ${formatTime(value)}`;

// A <t:...> timestamp in this device's language and time zone. Hermes has no Intl.RelativeTimeFormat,
// so "R" comes from the translation files.
export function formatTimestamp(ms: number, style: TimestampStyle, now = Date.now()) {
  if (style !== 'R') {
    const format = timestampFormats[style];
    return new Date(ms).toLocaleString(locale(), clock && format.hour ? { ...format, hour12: clock === '12' } : format);
  }
  const { value, unit } = relativeTime(ms, now);
  return i18next.t(`chatExtras.relative.${value < 0 ? 'past' : 'future'}.${unit}`, { count: Math.abs(value) });
}

// The DM list's short age of the last message, like Discord's "36dk", "1 g", "4 ay".
export function formatAgo(value: string, now = Date.now()) {
  const { value: amount, unit } = relativeTime(Date.parse(value), now);
  return i18next.t(`home.ago.${unit}`, { count: Math.max(1, Math.abs(amount)) });
}

// How long a finished call lasted: "birkaç saniye" under a minute, then whole minutes or hours.
export function formatCallLength(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return i18next.t('home.call.fewSeconds');
  if (minutes < 60) return i18next.t('chatExtras.time.minutes', { count: minutes });
  return i18next.t('chatExtras.time.hours', { count: Math.floor(minutes / 60) });
}

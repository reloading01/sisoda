import {
  baseThemes,
  colorThemes,
  gradientThemes,
  messageSpacings,
  spoilerModes,
  type AppearanceSettings,
  type AppTheme,
} from '@sisoda/shared';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deviceFontScale, fontScales, isGradientTheme, isLightTheme, saveAppearance, setDeviceFontScale, useAppearance, useLowData } from '../appearance';
import { formatPercent } from '../format';
import { currentLanguage, languageNames, languages, saveLanguage } from '../i18n';
import { useCurrentUser } from '../api';
import { Avatar, FormError, groupCard, optionCard, Switch } from '../ui';
import { Section, switchRow } from './settings';

// The controls show a change in the same render as the click; the account copy catches up a tick later.
export function useAppearanceEditor() {
  const stored = useAppearance();
  const [draft, setDraft] = useState<Partial<AppearanceSettings>>({});
  const [error, setError] = useState<string | null>(null);
  const save = (change: Partial<AppearanceSettings>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...change }));
    saveAppearance(change).then(
      () => setDraft({}),
      (err: unknown) => {
        setDraft({});
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  return { appearance: { ...stored, ...draft }, save, error };
}

function Choice<T extends string>({ name, legend, value, options, label, onChange, hint }: {
  name: string;
  legend: string;
  value: T;
  options: readonly T[];
  label: (option: T) => string;
  onChange: (option: T) => void;
  hint?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-2 text-sm font-medium text-muted">{legend}</legend>
      <div className={`grid max-w-md gap-2 ${options.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {options.map((option) => (
          <label key={option} className={optionCard}>
            <input type="radio" name={name} value={option} checked={value === option} onChange={() => onChange(option)} className="accent-accent" />
            {label(option)}
          </label>
        ))}
      </div>
      {hint && <p className="max-w-md text-xs text-faint">{hint}</p>}
    </fieldset>
  );
}

function ThemeSwatch({ theme }: { theme: AppTheme }) {
  return (
    <span
      aria-hidden
      data-swatch={theme}
      className={`${isLightTheme(theme) ? 'sis-day' : 'sis-night'} flex h-14 w-full overflow-hidden rounded-md border border-border`}
    >
      <span className="w-3 bg-sunken" style={isGradientTheme(theme) ? { background: 'var(--sis-gradient)' } : undefined} />
      <span className="flex w-1/3 flex-col gap-1 bg-surface p-1.5">
        <span className="h-1.5 w-3/4 rounded-full bg-muted/50" />
        <span className="h-1.5 w-1/2 rounded-full bg-accent" />
      </span>
      <span
        className="flex flex-1 flex-col justify-end gap-1 bg-canvas p-1.5"
        style={isGradientTheme(theme) ? { backgroundImage: 'linear-gradient(var(--sis-tint-canvas), var(--sis-tint-canvas)), var(--sis-gradient)' } : undefined}
      >
        <span className="h-1.5 w-2/3 rounded-full bg-text/80" />
        <span className="h-1.5 w-1/2 rounded-full bg-muted/60" />
      </span>
    </span>
  );
}

const themeGroups = [
  { key: 'groupBase', themes: baseThemes },
  { key: 'groupColor', themes: colorThemes },
  { key: 'groupGradient', themes: gradientThemes },
] as const;

export function AppearanceSettings() {
  const { t } = useTranslation();
  const { t: comfort } = useTranslation('comfort');
  const { t: looks } = useTranslation('looks');
  const { appearance, save, error } = useAppearanceEditor();
  const language = currentLanguage();
  return (
    <Section title={t('settings.nav.appearance')} description={looks('syncedAccount')}>
      <FormError message={error} />
      <fieldset className="flex flex-col gap-3">
        <legend className="pb-2 text-sm font-medium text-muted">{t('settings.theme')}</legend>
        {themeGroups.map((group) => (
          <div key={group.key} role="group" aria-label={looks(`themes.${group.key}`)} className="flex flex-col gap-1.5">
            <p aria-hidden className="text-xs font-semibold text-faint">
              {looks(`themes.${group.key}`)}
            </p>
            <div className="grid grid-cols-4 gap-x-2 gap-y-3 sm:flex sm:flex-wrap sm:gap-3">
              {group.themes.map((option) => (
                <label key={option} className="group/theme relative flex cursor-pointer flex-col gap-1.5 text-sm sm:w-28">
                  <span className="relative rounded-lg p-0.5 ring-2 ring-transparent transition-[box-shadow] duration-(--sis-duration-fast) ease-sis group-hover/theme:ring-border group-has-checked/theme:ring-accent group-has-focus-visible/theme:outline-2 group-has-focus-visible/theme:outline-offset-2 group-has-focus-visible/theme:outline-focus">
                    <ThemeSwatch theme={option} />
                    <span
                      aria-hidden
                      className="sis-badge-in absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-accent text-accent-fg ring-2 ring-canvas group-has-checked/theme:flex"
                    >
                      <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m3.5 8.5 3 3 6-7" />
                      </svg>
                    </span>
                  </span>
                  <input
                    type="radio"
                    name="theme"
                    value={option}
                    checked={appearance.theme === option}
                    onChange={() => save({ theme: option })}
                    className="absolute inset-0 z-10 cursor-pointer appearance-none opacity-0"
                  />
                  <span className="truncate px-0.5 text-muted group-hover/theme:text-text group-has-checked/theme:font-medium group-has-checked/theme:text-text">
                    {looks(`themes.${option}`)}
                  </span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
      <hr className="border-border" />
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-2 text-sm font-medium text-muted">{comfort('appearance.density')}</legend>
        <div className="grid max-w-md grid-cols-2 gap-2">
          {(['comfortable', 'compact'] as const).map((option) => (
            <label key={option} className={optionCard}>
              <input
                type="radio"
                name="density"
                value={option}
                checked={appearance.density === option}
                onChange={() => save({ density: option })}
                className="accent-accent"
              />
              {comfort(`appearance.densities.${option}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <Choice
        name="messageSpacing"
        legend={looks('spacing.label')}
        value={appearance.messageSpacing}
        options={messageSpacings}
        label={(option) => looks(`spacing.${option}`)}
        onChange={(messageSpacing) => save({ messageSpacing })}
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-2 text-sm font-medium text-muted">{looks('clock.label')}</legend>
        <div className="grid max-w-md grid-cols-3 gap-2">
          {([null, '24', '12'] as const).map((option) => (
            <label key={option ?? 'auto'} className={optionCard}>
              <input
                type="radio"
                name="clock"
                checked={appearance.clock === option}
                onChange={() => save({ clock: option })}
                className="accent-accent"
              />
              {looks(option === null ? 'clock.auto' : `clock.h${option}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className={groupCard}>
        <div className={switchRow}>
          <Switch
            label={looks('chat.highlightMentions')}
            description={looks('chat.highlightMentionsHint')}
            checked={appearance.highlightMentions}
            onChange={(e) => save({ highlightMentions: e.target.checked })}
          />
        </div>
        <div className={switchRow}>
          <Switch
            label={looks('chat.bigEmoji')}
            description={looks('chat.bigEmojiHint')}
            checked={appearance.bigEmoji}
            onChange={(e) => save({ bigEmoji: e.target.checked })}
          />
        </div>
        <div className={switchRow}>
          <Switch
            label={comfort('appearance.tts')}
            description={comfort('appearance.ttsHint')}
            checked={appearance.tts}
            onChange={(e) => save({ tts: e.target.checked })}
          />
        </div>
      </div>
      <hr className="border-border" />
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-2 text-sm font-medium text-muted">{t('settings.language')}</legend>
        <div className="grid max-w-md grid-cols-2 gap-2">
          {languages.map((option) => (
            <label key={option} lang={option} className={optionCard}>
              <input
                type="radio"
                name="language"
                value={option}
                checked={language === option}
                onChange={() => saveLanguage(option)}
                className="accent-accent"
              />
              {languageNames[option]}
            </label>
          ))}
        </div>
      </fieldset>
    </Section>
  );
}

function Slider({ label, hint, value, onCommit }: { label: string; hint: string; value: number; onCommit: (value: number) => void }) {
  const id = useId();
  // Dragging previews locally; the account is written once the thumb is let go.
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const percent = formatPercent(draft);
  return (
    <div className="flex max-w-md flex-col gap-1.5">
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="text-sm font-medium text-text">
          {label}
        </label>
        <span className="font-mono text-sm text-muted">{percent}</span>
      </div>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(draft * 100)}
        aria-valuetext={percent}
        aria-describedby={`${id}-hint`}
        onChange={(e) => setDraft(Number(e.target.value) / 100)}
        onPointerUp={() => onCommit(draft)}
        onKeyUp={() => onCommit(draft)}
        onBlur={() => draft !== value && onCommit(draft)}
      />
      <p id={`${id}-hint`} className="text-xs text-faint">
        {hint}
      </p>
    </div>
  );
}

export function AccessibilitySettings() {
  const { t } = useTranslation('looks');
  const { t: comfort } = useTranslation('comfort');
  const { appearance, save, error } = useAppearanceEditor();
  const me = useCurrentUser();
  const [fontScale, setFontScale] = useState(deviceFontScale);
  const fontSizeId = useId();
  const scaleIndex = Math.max(0, fontScales.findIndex((scale) => scale >= fontScale));
  const percent = formatPercent(fontScale);
  return (
    <Section title={t('nav.accessibility')} description={t('synced')}>
      <FormError message={error} />
      <div className="flex max-w-md flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <label htmlFor={fontSizeId} className="text-sm font-medium text-muted">
            {comfort('appearance.fontSize')}
          </label>
          <span className="font-mono text-sm text-muted">{percent}</span>
        </div>
        <input
          id={fontSizeId}
          type="range"
          min={0}
          max={fontScales.length - 1}
          step={1}
          value={scaleIndex}
          aria-valuetext={percent}
          onChange={(e) => {
            const scale = fontScales[Number(e.target.value)] ?? 1;
            setDeviceFontScale(scale);
            setFontScale(scale);
          }}
        />
        <p className="rounded-md border border-border bg-surface px-3 py-2 text-base text-text">{comfort('appearance.preview')}</p>
      </div>
      <div className={groupCard}>
        <div className={switchRow}>
          <Switch
            label={comfort('appearance.reducedMotion')}
            description={comfort('appearance.reducedMotionSystem')}
            checked={appearance.reducedMotion ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches}
            onChange={(e) => save({ reducedMotion: e.target.checked })}
          />
        </div>
      </div>
      <Slider
        label={t('accessibility.saturation')}
        hint={t('accessibility.saturationHint')}
        value={appearance.saturation}
        onCommit={(saturation) => save({ saturation })}
      />
      <Slider
        label={t('accessibility.contrast')}
        hint={t('accessibility.contrastHint')}
        value={appearance.contrast}
        onCommit={(contrast) => save({ contrast })}
      />
      <div className={groupCard}>
        <div className={switchRow}>
          <Switch
            label={t('accessibility.highContrast')}
            description={t('accessibility.highContrastHint')}
            checked={appearance.highContrast ?? window.matchMedia('(prefers-contrast: more)').matches}
            onChange={(e) => save({ highContrast: e.target.checked })}
          />
        </div>
        <div className={switchRow}>
          <Switch
            label={t('accessibility.roleColors')}
            description={t('accessibility.roleColorsHint')}
            checked={appearance.roleColors}
            onChange={(e) => save({ roleColors: e.target.checked })}
          />
        </div>
        <div className={switchRow}>
          <Switch
            label={t('accessibility.altText')}
            description={t('accessibility.altTextHint')}
            checked={appearance.showAltText}
            onChange={(e) => save({ showAltText: e.target.checked })}
          />
        </div>
      </div>
      <div className="flex max-w-md flex-col gap-1.5">
        <p className="text-xs font-semibold text-faint">{t('accessibility.preview')}</p>
        <div className="flex gap-3 rounded-md border border-border bg-canvas px-3 py-2.5">
          <Avatar user={me} size="chat" />
          <div className="min-w-0">
            <p className="flex items-baseline gap-2">
              <span className="font-semibold" style={appearance.roleColors ? { color: 'var(--sis-tint-1)' } : undefined}>
                {t('accessibility.previewName')}
              </span>
              <span className="text-xs text-faint">{t('accessibility.previewMuted')}</span>
            </p>
            <p className="text-text">{t('accessibility.previewText')}</p>
          </div>
        </div>
      </div>
    </Section>
  );
}

export function MediaSettings() {
  const { t } = useTranslation('looks');
  const { appearance, save, error } = useAppearanceEditor();
  const lowData = useLowData();
  const toggles = [
    ['autoplayGifs', 'media.autoplayGifs', 'media.autoplayGifsHint'],
    ['autoplayEmoji', 'media.autoplayEmoji', 'media.autoplayEmojiHint'],
    ['autoplayStickers', 'media.autoplayStickers', 'media.autoplayStickersHint'],
    ['linkPreviews', 'media.linkPreviews', 'media.linkPreviewsHint'],
    ['emoticons', 'media.emoticons', 'media.emoticonsHint'],
    ['showReactions', 'media.reactions', 'media.reactionsHint'],
    ['showTyping', 'media.typing', 'media.typingHint'],
  ] as const;
  return (
    <Section title={t('nav.media')} description={t('syncedAccount')}>
      <FormError message={error} />
      <Choice
        name="spoilers"
        legend={t('media.spoilers')}
        value={appearance.spoilers}
        options={spoilerModes}
        label={(option) => t(option === 'click' ? 'media.spoilersClick' : 'media.spoilersAlways')}
        onChange={(spoilers) => save({ spoilers })}
        hint={t('media.spoilersHint')}
      />
      <div className={groupCard}>
        {toggles.map(([key, label, hint]) => (
          <div key={key} className={switchRow}>
            <Switch label={t(label)} description={t(hint)} checked={appearance[key]} onChange={(e) => save({ [key]: e.target.checked })} />
          </div>
        ))}
      </div>
      <hr className="border-border" />
      <p className="max-w-md text-sm text-muted">{t(lowData ? 'lowData.active' : 'lowData.auto')}</p>
    </Section>
  );
}

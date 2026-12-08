import { defaultKeybinds, keybindActions, type AppearanceSettings, type KeybindAction } from '@sisoda/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppearance } from '../appearance';
import { comboOf, comboParts, keybindGroups, keybindOf } from '../keybinds';
import { Dialog, FormError, ghostButton, groupCard, secondaryButton } from '../ui';
import { useAppearanceEditor } from './looks';
import { Section, SettingsLink } from './settings';

function Keys({ combo }: { combo: string }) {
  const { t } = useTranslation('looks');
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {comboParts(combo).map((part, i) => (
        <kbd key={i} className="min-w-6 rounded-sm border border-border bg-raised px-1.5 py-0.5 text-center font-mono text-xs text-text">
          {'name' in part ? t(`shortcuts.keys.${part.name}`) : part.text}
        </kbd>
      ))}
    </span>
  );
}

function KeybindRow({
  action,
  appearance,
  onChange,
}: {
  action: KeybindAction;
  appearance: AppearanceSettings;
  onChange: (combo: string | null | undefined) => void;
}) {
  const { t } = useTranslation('looks');
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const combo = keybindOf(appearance, action);
  const custom = appearance.keybinds[action] !== undefined;

  useEffect(() => {
    if (!recording) return;
    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setRecording(false);
      if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return;
      const next = comboOf(e);
      if (!next) return setProblem(t('keybinds.needsModifier'));
      const taken = keybindActions.find((other) => other !== action && keybindOf(appearance, other) === next);
      if (taken) return setProblem(t('keybinds.conflict', { action: t(`keybinds.actions.${taken}`) }));
      setProblem(null);
      setRecording(false);
      onChange(next === defaultKeybinds[action] ? undefined : next);
    }
    // Capture, so the app's own shortcuts don't fire while a new one is typed.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, action, appearance, onChange, t]);

  return (
    <li className="flex flex-col gap-1 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-text">{t(`keybinds.actions.${action}`)}</span>
        <div className="flex items-center gap-1.5">
          {recording ? (
            <span role="status" className="rounded-sm border border-accent/60 bg-accent-soft px-2 py-0.5 text-xs text-text">
              {t('keybinds.recording')}
            </span>
          ) : combo ? (
            <Keys combo={combo} />
          ) : (
            <span className="text-xs text-faint">{t('keybinds.none')}</span>
          )}
          <button
            type="button"
            className={ghostButton}
            aria-label={`${t(`keybinds.actions.${action}`)}: ${t('keybinds.change')}`}
            onClick={() => {
              setProblem(null);
              setRecording((on) => !on);
            }}
          >
            {t('keybinds.change')}
          </button>
          {combo && (
            <button type="button" className={ghostButton} aria-label={`${t(`keybinds.actions.${action}`)}: ${t('keybinds.off')}`} onClick={() => onChange(null)}>
              {t('keybinds.off')}
            </button>
          )}
          {custom && (
            <button type="button" className={ghostButton} aria-label={`${t(`keybinds.actions.${action}`)}: ${t('keybinds.reset')}`} onClick={() => onChange(undefined)}>
              {t('keybinds.reset')}
            </button>
          )}
        </div>
      </div>
      {recording && !problem && <p className="text-xs text-faint">{t('keybinds.recordingHint')}</p>}
      <FormError message={problem} />
    </li>
  );
}

export function KeybindSettings() {
  const { t } = useTranslation('looks');
  const { appearance, save, error } = useAppearanceEditor();
  const setKeybind = (action: KeybindAction, combo: string | null | undefined) => {
    const rest = Object.fromEntries(Object.entries(appearance.keybinds).filter(([key]) => key !== action));
    save({ keybinds: combo === undefined ? rest : { ...rest, [action]: combo } });
  };
  return (
    <Section title={t('nav.keybinds')} description={t('keybinds.description')}>
      <FormError message={error} />
      {(Object.keys(keybindGroups) as (keyof typeof keybindGroups)[]).map((group) => (
        <div key={group} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-muted">{t(`shortcuts.groups.${group}`)}</h3>
          <ul className={`${groupCard} px-4`}>
            {keybindGroups[group].map((action) => (
              <KeybindRow key={action} action={action} appearance={appearance} onChange={(combo) => setKeybind(action, combo)} />
            ))}
            {group === 'voice' && (
              <li className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="text-sm text-text">
                  {t('keybinds.pushToTalk')}
                  <span className="block text-xs text-faint">{t('keybinds.pushToTalkHint')}</span>
                </span>
                <SettingsLink section="voice" className={ghostButton}>
                  {t('keybinds.pushToTalkOpen')}
                </SettingsLink>
              </li>
            )}
          </ul>
        </div>
      ))}
      {Object.keys(appearance.keybinds).length > 0 && (
        <button type="button" className={`${secondaryButton} self-start`} onClick={() => save({ keybinds: {} })}>
          {t('keybinds.resetAll')}
        </button>
      )}
    </Section>
  );
}

function ShortcutGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="break-after-avoid text-xs font-semibold text-faint">{title}</h3>
      <dl className="flex flex-col">{children}</dl>
    </section>
  );
}

function ShortcutRow({ label, combo }: { label: string; combo: string | null }) {
  const { t } = useTranslation('looks');
  return (
    <div className="flex min-h-8 break-inside-avoid items-center justify-between gap-3">
      <dt className="text-sm text-text">{label}</dt>
      <dd>{combo ? <Keys combo={combo} /> : <span className="text-xs text-faint">{t('keybinds.none')}</span>}</dd>
    </div>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('looks');
  const appearance = useAppearance();
  const row = (action: KeybindAction) => <ShortcutRow key={action} label={t(`keybinds.actions.${action}`)} combo={keybindOf(appearance, action)} />;
  const rows = (actions: readonly KeybindAction[]) => actions.map(row);
  return (
    <Dialog title={t('shortcuts.title')} wide onClose={onClose}>
      <div className="gap-x-8 sm:columns-2 [&>section]:mb-5 [&>section:not(:first-child)]:break-inside-avoid">
        <ShortcutGroup title={t('shortcuts.groups.navigation')}>{rows(keybindGroups.navigation)}</ShortcutGroup>
        <ShortcutGroup title={t('shortcuts.groups.chat')}>{rows(keybindGroups.chat)}</ShortcutGroup>
        <ShortcutGroup title={t('shortcuts.groups.voice')}>{rows(keybindGroups.voice)}</ShortcutGroup>
        <ShortcutGroup title={t('shortcuts.groups.composer')}>
          <ShortcutRow label={t('shortcuts.fixed.send')} combo="Enter" />
          <ShortcutRow label={t('shortcuts.fixed.newLine')} combo="Shift+Enter" />
          <ShortcutRow label={t('shortcuts.fixed.editLast')} combo="ArrowUp" />
          <ShortcutRow label={t('shortcuts.fixed.close')} combo="Escape" />
          <ShortcutRow label={t('shortcuts.fixed.mention')} combo="@" />
          <ShortcutRow label={t('shortcuts.fixed.emoji')} combo=":" />
          <ShortcutRow label={t('shortcuts.fixed.command')} combo="/" />
        </ShortcutGroup>
        <ShortcutGroup title={t('shortcuts.groups.messages')}>
          <ShortcutRow label={t('shortcuts.fixed.walkMessages')} combo="ArrowUp+ArrowDown" />
          <ShortcutRow label={t('shortcuts.fixed.edit')} combo="E" />
          <ShortcutRow label={t('shortcuts.fixed.reply')} combo="R" />
          <ShortcutRow label={t('shortcuts.fixed.pin')} combo="P" />
          <ShortcutRow label={t('shortcuts.fixed.react')} combo="+" />
          <ShortcutRow label={t('shortcuts.fixed.delete')} combo="Delete" />
        </ShortcutGroup>
      </div>
      <SettingsLink section="keybinds" className={`${secondaryButton} self-start`} onClick={onClose}>
        {t('shortcuts.customize')}
      </SettingsLink>
    </Dialog>
  );
}

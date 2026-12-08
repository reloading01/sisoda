import { englishMessage } from '@sisoda/shared';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { z } from 'zod';
import { desktop } from './desktop';
import enAdmin from './locales/en/admin.json';
import enAnnouncements from './locales/en/announcements.json';
import enAutomod from './locales/en/automod.json';
import enComfort from './locales/en/comfort.json';
import enCommon from './locales/en/common.json';
import enCommunity from './locales/en/community.json';
import enDevelopers from './locales/en/developers.json';
import enForums from './locales/en/forums.json';
import enDiscovery from './locales/en/discovery.json';
import enExpressions from './locales/en/expressions.json';
import enIntegrations from './locales/en/integrations.json';
import enMessageView from './locales/en/messageView.json';
import enProfiles from './locales/en/profiles.json';
import enReading from './locales/en/reading.json';
import enSecurity from './locales/en/security.json';
import enVoice from './locales/en/voice.json';
import enServerAdmin from './locales/en/serverAdmin.json';
import enLooks from './locales/en/looks.json';
import enWiki from './locales/en/wiki.json';
import enBoards from './locales/en/boards.json';
import enRituals from './locales/en/rituals.json';
import admin from './locales/tr/admin.json';
import announcements from './locales/tr/announcements.json';
import automod from './locales/tr/automod.json';
import comfort from './locales/tr/comfort.json';
import common from './locales/tr/common.json';
import community from './locales/tr/community.json';
import developers from './locales/tr/developers.json';
import forums from './locales/tr/forums.json';
import discovery from './locales/tr/discovery.json';
import expressions from './locales/tr/expressions.json';
import integrations from './locales/tr/integrations.json';
import messageView from './locales/tr/messageView.json';
import profiles from './locales/tr/profiles.json';
import reading from './locales/tr/reading.json';
import security from './locales/tr/security.json';
import voice from './locales/tr/voice.json';
import serverAdmin from './locales/tr/serverAdmin.json';
import looks from './locales/tr/looks.json';
import wiki from './locales/tr/wiki.json';
import boards from './locales/tr/boards.json';
import rituals from './locales/tr/rituals.json';

export const resources = {
  tr: { common, voice, community, reading, integrations, comfort, messageView, profiles, admin, developers, automod, forums, announcements, discovery, expressions, security, serverAdmin, looks, wiki, boards, rituals },
  en: {
    common: enCommon,
    voice: enVoice,
    community: enCommunity,
    reading: enReading,
    integrations: enIntegrations,
    comfort: enComfort,
    messageView: enMessageView,
    profiles: enProfiles,
    admin: enAdmin,
    developers: enDevelopers,
    automod: enAutomod,
    forums: enForums,
    announcements: enAnnouncements,
    discovery: enDiscovery,
    expressions: enExpressions,
    security: enSecurity,
    serverAdmin: enServerAdmin,
    looks: enLooks,
    wiki: enWiki,
    boards: enBoards,
    rituals: enRituals,
  },
} as const;

export type Language = keyof typeof resources;
export const languages: Language[] = ['tr', 'en'];

// Each option is labelled in its own language.
export const languageNames: Record<Language, string> = { tr: 'Türkçe', en: 'English' };

const storageKey = 'sisoda-language';

// The first language the browser prefers that Sisoda speaks; Turkish when it lists neither.
// Crawlers render with an en-US browser, so they get Turkish to match the page's static head tags.
function initialLanguage(): Language {
  const saved = localStorage.getItem(storageKey);
  if (saved === 'tr' || saved === 'en') return saved;
  if (/bot|crawl|spider/i.test(navigator.userAgent)) return 'tr';
  const preferred = navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase()).find((code) => languages.includes(code as Language));
  return (preferred as Language | undefined) ?? 'tr';
}

export function currentLanguage(): Language {
  return i18next.language === 'en' ? 'en' : 'tr';
}

export function saveLanguage(language: Language) {
  localStorage.setItem(storageKey, language);
  void i18next.changeLanguage(language);
}

// Schema messages written in Turkish go through the shared map; zod's own ones follow its locale.
export function issueMessage(message: string): string;
export function issueMessage(message: string | undefined): string | undefined;
export function issueMessage(message: string | undefined) {
  return message && currentLanguage() === 'en' ? (englishMessage(message) ?? message) : message;
}

i18next.on('languageChanged', (language) => {
  document.documentElement.lang = language;
  desktop?.setLanguage(language === 'en' ? 'en' : 'tr');
  z.config(language === 'en' ? z.locales.en() : z.locales.tr());
});

void i18next.use(initReactI18next).init({
  lng: initialLanguage(),
  fallbackLng: 'tr',
  ns: ['common', 'voice', 'community', 'reading', 'integrations', 'comfort', 'messageView', 'profiles', 'admin', 'developers', 'automod', 'forums', 'announcements', 'discovery', 'expressions', 'serverAdmin', 'wiki', 'boards', 'rituals'],
  defaultNS: 'common',
  resources,
  initAsync: false,
  interpolation: { escapeValue: false },
});

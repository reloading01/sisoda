import AsyncStorage from '@react-native-async-storage/async-storage';
import { englishMessage } from '@sisoda/shared';
import { getLocales } from 'expo-localization';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { z } from 'zod';
import en from './locales/en.json';
import adminEn from './locales/en/admin.json';
import boardsEn from './locales/en/boards.json';
import channelKindsEn from './locales/en/channelKinds.json';
import channelSettingsEn from './locales/en/channelSettings.json';
import chatExtrasEn from './locales/en/chatExtras.json';
import exploreEn from './locales/en/explore.json';
import homeEn from './locales/en/home.json';
import organizeEn from './locales/en/organize.json';
import permissionsEn from './locales/en/permissions.json';
import securityEn from './locales/en/security.json';
import serverSettingsEn from './locales/en/serverSettings.json';
import serverToolsEn from './locales/en/serverTools.json';
import serverAdminEn from './locales/en/serverAdmin.json';
import userSettingsEn from './locales/en/userSettings.json';
import voiceExtrasEn from './locales/en/voiceExtras.json';
import looksEn from './locales/en/looks.json';
import wikiEn from './locales/en/wiki.json';
import developersEn from './locales/en/developers.json';
import ritualsEn from './locales/en/rituals.json';
import adminTr from './locales/tr/admin.json';
import boardsTr from './locales/tr/boards.json';
import channelKindsTr from './locales/tr/channelKinds.json';
import channelSettingsTr from './locales/tr/channelSettings.json';
import chatExtrasTr from './locales/tr/chatExtras.json';
import exploreTr from './locales/tr/explore.json';
import homeTr from './locales/tr/home.json';
import organizeTr from './locales/tr/organize.json';
import permissionsTr from './locales/tr/permissions.json';
import securityTr from './locales/tr/security.json';
import serverSettingsTr from './locales/tr/serverSettings.json';
import serverToolsTr from './locales/tr/serverTools.json';
import serverAdminTr from './locales/tr/serverAdmin.json';
import userSettingsTr from './locales/tr/userSettings.json';
import voiceExtrasTr from './locales/tr/voiceExtras.json';
import looksTr from './locales/tr/looks.json';
import wikiTr from './locales/tr/wiki.json';
import developersTr from './locales/tr/developers.json';
import ritualsTr from './locales/tr/rituals.json';
import tr from './locales/tr.json';

// Each area's strings live in their own file, under a top-level key of the same name.
const areasTr = {
  admin: adminTr,
  boards: boardsTr,
  channelKinds: channelKindsTr,
  channelSettings: channelSettingsTr,
  chatExtras: chatExtrasTr,
  explore: exploreTr,
  home: homeTr,
  organize: organizeTr,
  permissions: permissionsTr,
  security: securityTr,
  serverSettings: serverSettingsTr,
  serverTools: serverToolsTr,
  serverAdmin: serverAdminTr,
  userSettings: userSettingsTr,
  voiceExtras: voiceExtrasTr,
  looks: looksTr,
  wiki: wikiTr,
  developers: developersTr,
  rituals: ritualsTr,
};
const areasEn = {
  admin: adminEn,
  boards: boardsEn,
  channelKinds: channelKindsEn,
  channelSettings: channelSettingsEn,
  chatExtras: chatExtrasEn,
  explore: exploreEn,
  home: homeEn,
  organize: organizeEn,
  permissions: permissionsEn,
  security: securityEn,
  serverSettings: serverSettingsEn,
  serverTools: serverToolsEn,
  serverAdmin: serverAdminEn,
  userSettings: userSettingsEn,
  voiceExtras: voiceExtrasEn,
  looks: looksEn,
  wiki: wikiEn,
  developers: developersEn,
  rituals: ritualsEn,
};

const resources = {
  tr: { translation: { ...tr, ...areasTr } },
  en: { translation: { ...en, ...areasEn } },
} as const;

type Language = keyof typeof resources;
export const languages: Language[] = ['tr', 'en'];

// Each option is labelled in its own language.
export const languageNames: Record<Language, string> = { tr: 'Türkçe', en: 'English' };

const storageKey = 'sisoda-language';

// The first device language Sisoda speaks; Turkish when it lists neither.
const deviceLanguage = (): Language =>
  getLocales()
    .map((locale) => locale.languageCode)
    .find((code): code is Language => code === 'tr' || code === 'en') ?? 'tr';

export function currentLanguage(): Language {
  return i18next.language === 'en' ? 'en' : 'tr';
}

// textTransform: 'uppercase' ignores the language and turns Turkish "i" into "I" instead of "İ".
export const upper = (text: string) => text.toLocaleUpperCase(currentLanguage() === 'en' ? 'en-US' : 'tr-TR');

// Names people typed (categories, roles) follow their own language, not the interface's: one with a
// Turkish letter is Turkish, so "Metin Kanalları" stays "METİN KANALLARI" in the English interface too.
export const upperName = (text: string) => (/[çğıöşüİ]/i.test(text) ? text.toLocaleUpperCase('tr-TR') : upper(text));

export async function saveLanguage(language: Language) {
  await i18next.changeLanguage(language);
  await AsyncStorage.setItem(storageKey, language);
}

// Schema messages written in Turkish go through the shared map; zod's own ones follow its locale.
export function issueMessage(message: string) {
  return currentLanguage() === 'en' ? (englishMessage(message) ?? message) : message;
}

i18next.on('languageChanged', (language) => {
  z.config(language === 'en' ? z.locales.en() : z.locales.tr());
});

// Resolves once the saved language (or the device's) is active.
export async function initI18n() {
  const saved = await AsyncStorage.getItem(storageKey);
  await i18next.use(initReactI18next).init({
    lng: saved === 'tr' || saved === 'en' ? saved : deviceLanguage(),
    fallbackLng: 'tr',
    resources,
    interpolation: { escapeValue: false },
  });
}

export default i18next;

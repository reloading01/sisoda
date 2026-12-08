import { legalDocuments, type AuthStatusResponse, type LegalDocument } from '@sisoda/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Markdown } from '../../components/Markdown';
import { SettingsScreen } from '../../components/SettingsList';
import { openWeb } from '../../components/ui';
import { apiUrl } from '../../config';
import { currentLanguage } from '../../i18n';

const noUsers = new Map();

// Paths the documents link to, as on the web (/privacy, /terms, ...), stay in the app.
const openLink = (href: string) => {
  const doc = href === '/developers/policy' ? 'developers-policy' : href.slice(1);
  if (Object.hasOwn(legalDocuments, doc)) router.push(`/legal/${doc}`);
  else void openWeb(href.startsWith('/') ? `${apiUrl}${href}` : href);
};

// Reachable signed out too (sign-up, terms gate); {{contact}} becomes the instance's contact address like on the web.
export default function LegalScreen() {
  const { t } = useTranslation();
  const { doc } = useLocalSearchParams<{ doc: LegalDocument }>();
  const contactEmail = useQuery({ queryKey: ['auth-status'], queryFn: () => api<AuthStatusResponse>('/api/auth/status'), staleTime: Infinity }).data
    ?.contactEmail;
  const source = legalDocuments[doc][currentLanguage()];
  const text = contactEmail
    ? source.replaceAll('{{contact}}', `[${contactEmail}](mailto:${contactEmail})`)
    : source.replaceAll(' ({{contact}})', '').replaceAll('{{contact}}', t('legal.adminFallback'));
  // The leading "# Title" goes in the header instead of repeating under it.
  const [, title = '', body = text] = /^# (.+)\n+([\s\S]*)$/.exec(text) ?? [];
  return (
    <SettingsScreen title={title}>
      <Markdown content={body} users={noUsers} wiki onLink={openLink} />
    </SettingsScreen>
  );
}

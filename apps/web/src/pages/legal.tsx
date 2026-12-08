import { legalArchive, legalDocuments, type LegalDocument } from '@sisoda/shared';
import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useAuthStatus, useMe } from '../api';
import { currentLanguage } from '../i18n';
import { usePageTitle } from '../ui';
import { Brand } from './auth';

export const legalPath = (doc: LegalDocument) => (doc === 'developers-policy' ? '/developers/policy' : `/${doc}`);

const policyOrder: LegalDocument[] = ['terms', 'privacy', 'cookies', 'guidelines', 'developers-policy', 'support', 'licenses'];

const titleOf = (text: string) => /^# (.+)$/m.exec(text)![1]!;
const dateOf = (text: string) => /^(?:Son güncelleme|Last updated): (.+)$/m.exec(text)![1]!;

function LegalFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8 desktop:pt-12">
        <div className="flex items-center justify-between gap-4">
          <Brand />
          <button
            type="button"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
            className="text-sm text-muted underline underline-offset-2 hover:text-text"
          >
            {t('legal.back')}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// Readable without logging in; {{contact}} becomes the instance's contact address.
export function LegalPage({ doc, archived }: { doc: LegalDocument; archived?: { tr: string; en: string } }) {
  const { t } = useTranslation();
  const status = useAuthStatus();
  const isAdmin = useMe().data?.isAdmin;
  const contactEmail = status.data?.contactEmail;
  const source = (archived ?? legalDocuments[doc])[currentLanguage()];
  // Without an address, "(contact)" asides are dropped instead of naming the team twice.
  const text = contactEmail
    ? source.replaceAll('{{contact}}', `[${contactEmail}](mailto:${contactEmail})`)
    : source.replaceAll(' ({{contact}})', '').replaceAll('{{contact}}', t('legal.adminFallback'));
  usePageTitle(t('seo.page', { page: t(`landing.footer.${doc}`) }));

  return (
    <LegalFrame>
      {isAdmin && status.data && !contactEmail && (
        <p role="note" className="rounded-md border border-warning px-3 py-2 text-sm">
          {t('legal.noContact')}
        </p>
      )}
      {archived && (
        <p role="note" className="rounded-md border border-border px-3 py-2 text-sm text-muted">
          <Trans i18nKey="legal.archived" components={{ current: <Link to={legalPath(doc)} className="text-text underline underline-offset-2" /> }} />
        </p>
      )}
      <article className="flex flex-col gap-3 leading-relaxed [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-4 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_table]:w-full [&_table]:text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1">
        <Markdown
          skipHtml
          remarkPlugins={[remarkGfm]}
          components={{
            table: ({ children }) => (
              <div className="overflow-x-auto">
                <table>{children}</table>
              </div>
            ),
          }}
        >
          {text}
        </Markdown>
      </article>
    </LegalFrame>
  );
}

export function ArchivedLegalPage() {
  const { doc, date } = useParams();
  const entry = Object.hasOwn(legalDocuments, doc!) ? legalArchive[doc as LegalDocument]?.find((version) => version.date === date) : undefined;
  if (!entry) return <Navigate to="/policies" replace />;
  return <LegalPage doc={doc as LegalDocument} archived={entry} />;
}

export function PoliciesPage() {
  const { t } = useTranslation();
  const language = currentLanguage();
  usePageTitle(t('seo.page', { page: t('landing.footer.policies') }));
  const versionLink = 'text-muted underline underline-offset-2 hover:text-text';

  return (
    <LegalFrame>
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{t('legal.policiesTitle')}</h1>
        <p className="text-sm text-muted">{t('legal.policiesHint')}</p>
      </div>
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {policyOrder.map((doc) => {
          const text = legalDocuments[doc][language];
          return (
            <li key={doc} className="flex flex-col gap-1 py-3">
              <h2 className="font-semibold">
                <Link to={legalPath(doc)} className="hover:underline">
                  {titleOf(text)}
                </Link>
              </h2>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                <Link to={legalPath(doc)} className={versionLink}>
                  {t('legal.current', { date: dateOf(text) })}
                </Link>
                {legalArchive[doc]?.map((version) => (
                  <Link key={version.date} to={`/policies/${doc}/${version.date}`} className={versionLink}>
                    {dateOf(version[language])}
                  </Link>
                ))}
              </p>
            </li>
          );
        })}
      </ul>
    </LegalFrame>
  );
}

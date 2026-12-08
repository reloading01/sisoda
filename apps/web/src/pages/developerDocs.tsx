import { Children, isValidElement, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import { useLocation } from 'react-router';
import remarkGfm from 'remark-gfm';
import docsEn from '../docs/gelistirici.en.md?raw';
import docs from '../docs/gelistirici.md?raw';
import { currentLanguage } from '../i18n';
import { FormError, usePageTitle, useCopy } from '../ui';
import { DeveloperFrame } from './developer';

const HighlightedCode = lazy(() => import('../components/codeHighlight'));

const documents = { tr: docs, en: docsEn };

// "Webhook'lar" -> "webhooklar", so sections can be linked to.
const anchorOf = (text: string) =>
  text
    .toLocaleLowerCase('tr-TR')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
const anchorOfChildren = (children: ReactNode) => anchorOf(Children.toArray(children).join(''));

const article =
  'flex min-w-0 flex-col gap-3 leading-relaxed [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_:not(pre)>code]:rounded-sm [&_:not(pre)>code]:bg-sunken [&_:not(pre)>code]:px-1 [&_code]:font-mono [&_code]:text-[0.875em] [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mt-8 [&_h2]:scroll-mt-6 [&_h2]:border-t [&_h2]:border-border [&_h2]:pt-8 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:scroll-mt-6 [&_h3]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_ol>li]:list-decimal [&_ol]:flex [&_ol]:flex-col [&_ol]:gap-1 [&_p]:text-muted [&_li]:text-muted [&_strong]:text-text [&_table]:block [&_table]:overflow-x-auto [&_table]:rounded-md [&_table]:border [&_table]:border-border [&_table]:text-sm [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:bg-surface [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium [&_th]:text-faint [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1';

function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useTranslation(['developers', 'common']);
  const clipboard = useCopy();
  const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
  const text = String(code?.children ?? '').replace(/\n$/, '');
  const language = /language-(\S+)/.exec(code?.className ?? '')?.[1];
  return (
    <div className="overflow-hidden rounded-md border border-border bg-sunken">
      <div className="flex h-8 items-center justify-between border-b border-border px-3 text-xs text-faint">
        <span className="font-mono">{language}</span>
        <button type="button" className="hover:text-text" onClick={() => clipboard.copy('code', text)}>
          {clipboard.copied ? t('common:actions.copied') : t('docs.copy')}
        </button>
      </div>
      <FormError message={clipboard.error} />
      <pre className="overflow-x-auto p-3 font-mono text-sm leading-relaxed">
        <code>
          {language ? (
            <Suspense fallback={text}>
              <HighlightedCode code={text} language={language} />
            </Suspense>
          ) : (
            text
          )}
        </code>
      </pre>
    </div>
  );
}

// The section whose heading last scrolled past the top third of the screen.
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState<string | undefined>();
  useEffect(() => {
    const headings = ids.map((id) => document.getElementById(id)).filter((el) => el !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '0px 0px -66% 0px' },
    );
    headings.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [ids]);
  return active;
}

// Public like the legal pages; {{origin}} becomes this instance's address so examples can be pasted as is.
export function DeveloperDocs() {
  const { t } = useTranslation('developers');
  const { hash } = useLocation();
  usePageTitle(t('docsTitle'));
  const text = documents[currentLanguage()].replaceAll('{{origin}}', window.location.origin);
  const sections = useMemo(() => [...text.matchAll(/^## (.+)$/gm)].map((m) => ({ title: m[1]!.trim(), id: anchorOf(m[1]!.trim()) })), [text]);
  const ids = useMemo(() => sections.map((s) => s.id), [sections]);
  const active = useActiveSection(ids);

  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);

  const toc = (
    <ul className="flex flex-col gap-0.5 text-sm">
      {sections.map(({ title, id }) => (
        <li key={id}>
          <a
            href={`#${id}`}
            aria-current={id === active ? 'location' : undefined}
            className={`block rounded-md px-2.5 py-1.5 ${id === active ? 'bg-hover font-medium text-text' : 'text-muted hover:bg-hover/60 hover:text-text'}`}
          >
            {title}
          </a>
        </li>
      ))}
    </ul>
  );

  return (
    <DeveloperFrame
      sidebar={
        <>
          <details className="px-4 py-2.5 md:hidden">
            <summary className="cursor-pointer text-sm font-medium">{t('docs.contents')}</summary>
            <div className="max-h-[60dvh] overflow-y-auto pt-2">{toc}</div>
          </details>
          <nav aria-label={t('docs.contents')} className="hidden p-3 md:block">
            <p className="px-2.5 pt-1 pb-2 text-xs font-semibold text-faint">{t('docs.contents')}</p>
            {toc}
          </nav>
        </>
      }
    >
      <div className="mx-auto w-full max-w-3xl px-4 py-8 md:px-10 md:py-12">
        <article className={article}>
          <Markdown
            skipHtml
            remarkPlugins={[remarkGfm]}
            components={{
              h2: ({ children }) => <h2 id={anchorOfChildren(children)}>{children}</h2>,
              h3: ({ children }) => <h3 id={anchorOfChildren(children)}>{children}</h3>,
              pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
            }}
          >
            {text}
          </Markdown>
        </article>
      </div>
    </DeveloperFrame>
  );
}

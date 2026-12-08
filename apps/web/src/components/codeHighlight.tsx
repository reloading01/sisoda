import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import lua from 'highlight.js/lib/languages/lua';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { useMemo, type ReactNode } from 'react';

// Each grammar also registers its aliases (ts, py, sh, html, yml, cs, rs, ...).
for (const [name, language] of Object.entries({
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  lua,
  markdown,
  php,
  plaintext,
  python,
  ruby,
  rust,
  scss,
  sql,
  swift,
  typescript,
  xml,
  yaml,
})) {
  hljs.registerLanguage(name, language);
}

interface TokenNode {
  scope?: string;
  children: (string | TokenNode)[];
}

// highlight.js scopes (https://highlightjs.readthedocs.io/en/latest/css-classes-reference.html).
// A nested scope like title.function.invoke falls back to title.function, then title.
const scopeClasses: Record<string, string> = {
  keyword: 'text-(color:--sis-code-keyword)',
  'selector-tag': 'text-(color:--sis-code-keyword)',
  'variable.language': 'text-(color:--sis-code-keyword)',
  name: 'text-(color:--sis-code-keyword)',
  doctag: 'text-(color:--sis-code-keyword)',
  string: 'text-(color:--sis-code-string)',
  regexp: 'text-(color:--sis-code-string)',
  symbol: 'text-(color:--sis-code-string)',
  char: 'text-(color:--sis-code-string)',
  number: 'text-(color:--sis-code-number)',
  literal: 'text-(color:--sis-code-number)',
  comment: 'text-(color:--sis-code-comment) italic',
  quote: 'text-(color:--sis-code-comment) italic',
  title: 'text-(color:--sis-code-function)',
  'title.function': 'text-(color:--sis-code-function)',
  section: 'text-(color:--sis-code-function)',
  type: 'text-(color:--sis-code-type)',
  'title.class': 'text-(color:--sis-code-type)',
  built_in: 'text-(color:--sis-code-type)',
  'selector-class': 'text-(color:--sis-code-type)',
  'selector-id': 'text-(color:--sis-code-type)',
  attr: 'text-(color:--sis-code-attr)',
  attribute: 'text-(color:--sis-code-attr)',
  property: 'text-(color:--sis-code-attr)',
  meta: 'text-(color:--sis-code-attr)',
  variable: 'text-(color:--sis-code-attr)',
  'template-variable': 'text-(color:--sis-code-attr)',
  'selector-attr': 'text-(color:--sis-code-attr)',
  'selector-pseudo': 'text-(color:--sis-code-attr)',
  addition: 'text-success',
  deletion: 'text-danger',
};

function classOf(scope: string | undefined) {
  for (let name = scope; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
    if (scopeClasses[name]) return scopeClasses[name];
  }
  return undefined;
}

// Tokens become React elements, so the code is only ever rendered as text.
function render(nodes: TokenNode['children']): ReactNode[] {
  return nodes.map((node, i) =>
    typeof node === 'string' ? (
      node
    ) : (
      <span key={i} className={classOf(node.scope)}>
        {render(node.children)}
      </span>
    ),
  );
}

export default function HighlightedCode({ code, language }: { code: string; language: string }) {
  const tokens = useMemo(() => {
    if (!hljs.getLanguage(language)) return [code];
    const result = hljs.highlight(code, { language, ignoreIllegals: true });
    // The default emitter's token tree (private API, stable across 11.x; the version is pinned).
    return render((result._emitter as unknown as { root: TokenNode }).root.children);
  }, [code, language]);
  return <>{tokens}</>;
}

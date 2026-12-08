import {
  createWikiPageSchema,
  displayNameOf,
  WIKI_BODY_MAX,
  WIKI_TITLE_MAX,
  type Message,
  type MessageResponse,
  type WikiPage,
  type WikiPageResponse,
  type WikiPageSummary,
  type WikiRevisionResponse,
  type WikiRevisionsResponse,
} from '@sisoda/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, useNavigate, useParams } from 'react-router';
import { api, ApiError, queryClient } from '../api';
import { formatDateTime } from '../format';
import { issueMessage } from '../i18n';
import { useServer } from '../servers';
import { ConfirmDialog, Dialog, DialogActions, escapeHandledElsewhere, Field, FormError, Menu, primaryButton, secondaryButton, SelectField, Switch, TextareaField, useCopy, type MenuItem } from '../ui';
import { ListIcon, MoreIcon, PlusIcon, ClockIcon, LinkIcon, PencilIcon } from '../icons';
import { StepDownIcon, StepUpIcon, TrashIcon } from '../voice/icons';
import { useWikiPages, wikiKeys, wikiPath } from '../wiki';
import { useServerChatContext } from '../components/messages';
import { BookIcon, ChatContext, MessageMarkdown } from '../components/messageContent';
import { useNarrowScreen } from '../components/actionSheet';
import { SidePanelPage } from './server';

const navRow = ({ isActive }: { isActive: boolean }) =>
  `flex h-8 items-center gap-1.5 rounded-md px-2 pointer-coarse:h-10 ${
    isActive ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-hover hover:text-text'
  }`;

const iconButton =
  'flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text aria-expanded:bg-hover aria-expanded:text-text';

const fieldError = (err: Error | null, field: string) => (err instanceof ApiError ? err.fields?.[field] : undefined);

// Top-level pages by position, each followed by its subpages.
function pageTree(pages: WikiPageSummary[]) {
  const byPosition = (a: WikiPageSummary, b: WikiPageSummary) => a.position - b.position || a.id.localeCompare(b.id);
  const top = pages.filter((p) => !p.parentId).sort(byPosition);
  return top.map((page) => ({ page, children: pages.filter((p) => p.parentId === page.id).sort(byPosition) }));
}

// The fixed "Wiki" row above the channel list; hidden while there is nothing to read or write.
export function WikiButton({ serverId }: { serverId: string }) {
  const { t } = useTranslation('wiki');
  const data = useWikiPages(serverId).data;
  if (!data || (!data.canManage && data.pages.length === 0)) return null;
  return (
    <NavLink to={wikiPath(serverId)} className={navRow}>
      <span className="shrink-0 text-faint">
        <BookIcon />
      </span>
      <span className="min-w-0 flex-1 truncate">{t('title')}</span>
    </NavLink>
  );
}

export function WikiRoute() {
  const { serverId = '', slug } = useParams();
  return <WikiView key={serverId} serverId={serverId} slug={slug ?? null} />;
}

type Mode = 'view' | 'edit' | 'history' | 'create';

function WikiView({ serverId, slug }: { serverId: string; slug: string | null }) {
  const { t } = useTranslation(['wiki', 'common']);
  const server = useServer(serverId).data;
  const list = useWikiPages(serverId);
  const [mode, setMode] = useState<Mode>('view');
  const [treeOpen, setTreeOpen] = useState(false);
  const closeTree = useCallback(() => setTreeOpen(false), []);
  const [shownSlug, setShownSlug] = useState(slug);
  if (shownSlug !== slug) {
    setShownSlug(slug);
    setMode('view');
    setTreeOpen(false);
  }
  if (!server) return null;
  const tree = list.data ? pageTree(list.data.pages) : [];
  if (!slug && tree[0] && mode !== 'create') return <Navigate to={wikiPath(serverId, tree[0].page.slug)} replace />;
  const canManage = !!list.data?.canManage;
  const current = list.data?.pages.find((p) => p.slug === slug);

  return (
    <SidePanelPage
      title={
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-faint">
            <BookIcon />
          </span>
          <h1 className={`min-w-0 truncate font-semibold ${current ? 'max-sm:hidden' : ''}`}>{t('title')}</h1>
          {current && (
            <>
              <span aria-hidden className="text-faint max-sm:hidden">
                /
              </span>
              <span className="min-w-0 truncate">{current.title}</span>
            </>
          )}
        </div>
      }
      actions={
        <div className="mr-1 flex gap-1">
          {tree.length > 0 && (
            <button
              type="button"
              aria-label={t('pages')}
              title={t('pages')}
              aria-expanded={treeOpen}
              className={`${iconButton} md:hidden`}
              onClick={() => setTreeOpen(true)}
            >
              <ListIcon />
            </button>
          )}
          {canManage && (
            <button
              type="button"
              className={`${secondaryButton} gap-1.5 max-sm:px-2.5`}
              title={t('newPage')}
              onClick={() => setMode('create')}
            >
              <PlusIcon />
              <span className="max-sm:sr-only">{t('newPage')}</span>
            </button>
          )}
        </div>
      }
    >
      <div className="flex min-h-0 flex-1">
        {tree.length > 0 && (
          <nav aria-label={t('pages')} className="hidden w-60 shrink-0 overflow-y-auto border-r border-border p-2 md:block">
            <PageTree serverId={serverId} tree={tree} />
          </nav>
        )}
        {treeOpen && <TreeDrawer serverId={serverId} tree={tree} onClose={closeTree} />}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {list.isPending && <p className="px-4 py-5 text-muted">{t('common:common.loading')}</p>}
          {list.isError && (
            <div className="flex flex-col items-start gap-3 px-4 py-5">
              <FormError message={list.error.message} />
              <button type="button" className={secondaryButton} onClick={() => list.refetch()}>
                {t('common:actions.retry')}
              </button>
            </div>
          )}
          {list.data && mode === 'create' && (
            <PageEditor serverId={serverId} page={null} latest={null} pages={list.data.pages} canManage onClose={() => setMode('view')} />
          )}
          {list.data && mode !== 'create' && !slug && (
            <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 px-4 py-8 sm:px-6">
              <p>{t('empty')}</p>
              <p className="text-sm text-muted">{canManage ? t('emptyManage') : t('emptyRead')}</p>
              {canManage && (
                <button type="button" className={primaryButton} onClick={() => setMode('create')}>
                  {t('createFirst')}
                </button>
              )}
            </div>
          )}
          {list.data && mode !== 'create' && slug && (
            <PageContent serverId={serverId} slug={slug} canManage={canManage} pages={list.data.pages} mode={mode} setMode={setMode} />
          )}
        </div>
      </div>
    </SidePanelPage>
  );
}

function PageTree({ serverId, tree }: { serverId: string; tree: ReturnType<typeof pageTree> }) {
  return (
    <ul className="flex flex-col gap-px">
      {tree.map(({ page, children }) => (
        <li key={page.id}>
          <NavLink to={wikiPath(serverId, page.slug)} className={navRow}>
            <span className="min-w-0 flex-1 truncate">{page.title}</span>
          </NavLink>
          {children.length > 0 && (
            <ul className="ml-3 flex flex-col gap-px border-l border-border pl-1">
              {children.map((child) => (
                <li key={child.id}>
                  <NavLink to={wikiPath(serverId, child.slug)} className={navRow}>
                    <span className="min-w-0 flex-1 truncate">{child.title}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

// Below md the page list slides in from the left, like the channel and member drawers.
function TreeDrawer({ serverId, tree, onClose }: { serverId: string; tree: ReturnType<typeof pageTree>; onClose: () => void }) {
  const { t } = useTranslation('wiki');
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !escapeHandledElsewhere(e)) onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  return (
    <>
      <button type="button" aria-label={t('closePages')} className="fixed inset-0 z-10 bg-sunken/70 md:hidden" onClick={onClose} />
      <nav
        ref={ref}
        tabIndex={-1}
        aria-label={t('pages')}
        className="fixed inset-y-0 left-0 z-20 w-72 max-w-[85vw] overflow-y-auto border-r border-border bg-surface p-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden"
      >
        <PageTree serverId={serverId} tree={tree} />
      </nav>
    </>
  );
}

function usePage(serverId: string, slug: string) {
  return useQuery({
    queryKey: wikiKeys.page(serverId, slug),
    queryFn: async () => (await api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${slug}`)).page,
  });
}

function storePage(page: WikiPage) {
  queryClient.setQueryData(wikiKeys.page(page.serverId, page.slug), page);
  void queryClient.invalidateQueries({ queryKey: wikiKeys.list(page.serverId) });
}

function PageContent({
  serverId,
  slug,
  canManage,
  pages,
  mode,
  setMode,
}: {
  serverId: string;
  slug: string;
  canManage: boolean;
  pages: WikiPageSummary[];
  mode: Mode;
  setMode: (mode: Mode) => void;
}) {
  const { t } = useTranslation(['wiki', 'common']);
  const page = usePage(serverId, slug);
  // The page as it was when editing started; the live copy may move on underneath.
  const [base, setBase] = useState<WikiPage | null>(null);
  if (page.isPending) return <p className="px-4 py-5 text-muted">{t('common:common.loading')}</p>;
  if (page.isError) {
    const gone = page.error instanceof ApiError && page.error.status === 404;
    return (
      <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 px-4 py-8 sm:px-6">
        <FormError message={gone ? t('notFound') : page.error.message} />
        {gone ? (
          <Link to={wikiPath(serverId)} className="text-sm text-muted underline underline-offset-2 hover:text-text">
            {t('backHome')}
          </Link>
        ) : (
          <button type="button" className={secondaryButton} onClick={() => page.refetch()}>
            {t('common:actions.retry')}
          </button>
        )}
      </div>
    );
  }
  if (mode === 'edit' && page.data.canEdit) {
    return (
      <PageEditor
        serverId={serverId}
        page={base ?? page.data}
        latest={page.data}
        pages={pages}
        canManage={canManage}
        onClose={() => {
          setBase(null);
          setMode('view');
        }}
      />
    );
  }
  if (mode === 'history') return <PageHistory serverId={serverId} page={page.data} onClose={() => setMode('view')} />;
  return (
    <PageArticle
      serverId={serverId}
      page={page.data}
      pages={pages}
      canManage={canManage}
      onEdit={() => {
        setBase(page.data);
        setMode('edit');
      }}
      onHistory={() => setMode('history')}
    />
  );
}

function PageArticle({
  serverId,
  page,
  pages,
  canManage,
  onEdit,
  onHistory,
}: {
  serverId: string;
  page: WikiPage;
  pages: WikiPageSummary[];
  canManage: boolean;
  onEdit: () => void;
  onHistory: () => void;
}) {
  const { t } = useTranslation(['wiki', 'common']);
  const context = useServerChatContext(serverId);
  const navigate = useNavigate();
  const clipboard = useCopy();
  const [deleting, setDeleting] = useState(false);
  const siblings = pages
    .filter((p) => p.parentId === page.parentId)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .map((p) => p.id);
  const index = siblings.indexOf(page.id);
  const reorder = useMutation({
    mutationFn: (pageIds: string[]) => api<void>(`/api/servers/${serverId}/wiki/order`, { method: 'PUT', body: { pageIds } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: wikiKeys.list(serverId) }),
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/api/servers/${serverId}/wiki/${page.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setDeleting(false);
      await queryClient.invalidateQueries({ queryKey: wikiKeys.list(serverId) });
      navigate(wikiPath(serverId), { replace: true });
    },
  });
  const move = (by: number) => {
    const next = [...siblings];
    next.splice(index, 1);
    next.splice(index + by, 0, page.id);
    reorder.mutate(next);
  };
  // A phone has no room for the page's buttons next to its title; they join the menu instead.
  const narrow = useNarrowScreen();
  const menuItems: MenuItem[] = [
    ...(narrow
      ? [...(page.canEdit ? [{ label: t('edit'), icon: <PencilIcon />, onSelect: onEdit }] : []), { label: t('history'), icon: <ClockIcon />, onSelect: onHistory }]
      : []),
    { label: t('copyLink'), icon: <LinkIcon />, separatorBefore: narrow, onSelect: () => void clipboard.copy('link', `${location.origin}${wikiPath(serverId, page.slug)}`) },
    ...(canManage
      ? [
          ...(index > 0 ? [{ label: t('moveUp'), icon: <StepUpIcon />, separatorBefore: true, onSelect: () => move(-1) }] : []),
          ...(index < siblings.length - 1 ? [{ label: t('moveDown'), icon: <StepDownIcon />, separatorBefore: index === 0, onSelect: () => move(1) }] : []),
          {
            label: t('delete'),
            icon: <TrashIcon />,
            danger: true,
            separatorBefore: true,
            onSelect: () => {
              remove.reset();
              setDeleting(true);
            },
          },
        ]
      : []),
  ];

  return (
    <article className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-border pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold break-words">{page.title}</h2>
          <p className="mt-1 text-xs text-faint">
            {t('updatedAt', { date: formatDateTime(page.updatedAt) })}
            {page.author && ` · ${t('createdBy', { name: context.names.get(page.author.id) ?? displayNameOf(page.author) })}`}
            {page.communityEditable && ` · ${t('communityBadge')}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {page.canEdit && !narrow && (
            <button type="button" className={secondaryButton} onClick={onEdit}>
              {t('edit')}
            </button>
          )}
          {!narrow && (
            <button type="button" className="h-9 rounded-md px-3 text-sm text-muted hover:bg-hover hover:text-text" onClick={onHistory}>
              {t('history')}
            </button>
          )}
          <Menu label={t('options')} items={menuItems} buttonClassName={iconButton}>
            <MoreIcon />
          </Menu>
        </div>
      </header>
      <FormError message={reorder.error?.message ?? clipboard.error} />
      {page.source && (
        <p className="mt-3 text-sm">
          <Link to={page.source.path} className="text-muted underline decoration-faint underline-offset-2 hover:text-text">
            {t('sourceMessage')}
          </Link>
        </p>
      )}
      <div className="mt-4">
        {page.body.trim() ? (
          <ChatContext value={context}>
            <MessageMarkdown content={page.body} wiki />
          </ChatContext>
        ) : (
          <p className="text-muted">{t('emptyBody')}</p>
        )}
      </div>
      {deleting && (
        <ConfirmDialog
          title={t('delete')}
          message={t('deleteMessage', { title: page.title })}
          confirmLabel={t('deleteConfirm')}
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate()}
          onClose={() => setDeleting(false)}
        />
      )}
    </article>
  );
}

function MarkdownBox({
  value,
  onChange,
  preview,
  serverId,
  label,
  error,
  rows,
}: {
  value: string;
  onChange: (value: string) => void;
  preview: boolean;
  serverId: string;
  label: string;
  error?: string | undefined;
  rows: number;
}) {
  const { t } = useTranslation('wiki');
  const context = useServerChatContext(serverId);
  if (preview) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-muted">{label}</span>
        <div className="min-h-40 rounded-md border border-border bg-canvas px-3 py-2">
          {value.trim() ? (
            <ChatContext value={context}>
              <MessageMarkdown content={value} wiki />
            </ChatContext>
          ) : (
            <p className="text-muted">{t('emptyBody')}</p>
          )}
        </div>
      </div>
    );
  }
  return (
    <TextareaField
      label={label}
      hint={t('bodyHint', { length: value.length, max: WIKI_BODY_MAX })}
      error={error}
      rows={rows}
      maxLength={WIKI_BODY_MAX}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function PreviewToggle({ preview, onChange }: { preview: boolean; onChange: (preview: boolean) => void }) {
  const { t } = useTranslation('wiki');
  return (
    <button
      type="button"
      aria-pressed={preview}
      onClick={() => onChange(!preview)}
      className="h-8 rounded-md px-2.5 text-sm text-muted hover:bg-hover hover:text-text aria-pressed:bg-accent-soft aria-pressed:text-text"
    >
      {t('preview')}
    </button>
  );
}

// Creates a page (page null) or edits one. Slug, parent and the community switch are for MANAGE_WIKI.
function PageEditor({
  serverId,
  page,
  latest,
  pages,
  canManage,
  onClose,
}: {
  serverId: string;
  page: WikiPage | null;
  latest: WikiPage | null;
  pages: WikiPageSummary[];
  canManage: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation(['wiki', 'common']);
  const navigate = useNavigate();
  const [title, setTitle] = useState(page?.title ?? '');
  const [body, setBody] = useState(page?.body ?? '');
  const [slug, setSlug] = useState(page?.slug ?? '');
  const [parentId, setParentId] = useState(page?.parentId ?? '');
  const [community, setCommunity] = useState(page?.communityEditable ?? false);
  const [preview, setPreview] = useState(false);
  const [invalid, setInvalid] = useState<string | undefined>();
  const hasChildren = !!page && pages.some((p) => p.parentId === page.id);
  const parents = pages.filter((p) => !p.parentId && p.id !== page?.id);
  const save = useMutation({
    mutationFn: () => {
      const settings = {
        ...(slug && slug !== page?.slug && { slug }),
        ...((parentId || null) !== (page?.parentId ?? null) && { parentId: parentId || null }),
        ...(community !== (page?.communityEditable ?? false) && { communityEditable: community }),
      };
      const fields = { title, body, ...(canManage && settings) };
      return page
        ? api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${page.id}`, { method: 'PATCH', body: fields })
        : api<WikiPageResponse>(`/api/servers/${serverId}/wiki`, { method: 'POST', body: fields });
    },
    onSuccess: ({ page: saved }) => {
      storePage(saved);
      onClose();
      if (saved.slug !== page?.slug) navigate(wikiPath(serverId, saved.slug), { replace: !!page });
    },
  });
  const changedMeanwhile = !!page && !!latest && latest.updatedAt !== page.updatedAt;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = createWikiPageSchema.shape.title.safeParse(title);
    setInvalid(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
    if (parsed.success) save.mutate();
  }

  return (
    <form noValidate onSubmit={submit} className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5 sm:px-6">
      <h2 className="text-lg font-semibold">{page ? t('editTitle') : t('newPage')}</h2>
      {changedMeanwhile && (
        <p role="status" className="rounded-md border border-warning/50 bg-surface px-3 py-2 text-sm text-muted">
          {t('changedMeanwhile')}
        </p>
      )}
      <Field
        label={t('pageTitle')}
        autoFocus={!page}
        autoComplete="off"
        maxLength={WIKI_TITLE_MAX}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        error={invalid ?? fieldError(save.error, 'title')}
      />
      {canManage && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t('slug')}
            hint={t('slugHint')}
            autoComplete="off"
            maxLength={80}
            placeholder={page ? undefined : t('slugAuto')}
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            error={fieldError(save.error, 'slug')}
          />
          <SelectField label={t('parent')} value={parentId} disabled={hasChildren} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('noParent')}</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {canManage && (
        <Switch
          label={t('community')}
          description={t('communityHint')}
          checked={community}
          onChange={(e) => setCommunity(e.target.checked)}
        />
      )}
      <div className="flex flex-col gap-1">
        <div className="-mb-1 flex justify-end">
          <PreviewToggle preview={preview} onChange={setPreview} />
        </div>
        <MarkdownBox
          serverId={serverId}
          label={t('body')}
          value={body}
          onChange={setBody}
          preview={preview}
          rows={18}
          error={fieldError(save.error, 'body')}
        />
      </div>
      <FormError message={save.error && !(save.error instanceof ApiError && save.error.fields) ? save.error.message : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('common:actions.cancel')}
        </button>
        <button type="submit" className={primaryButton} disabled={save.isPending}>
          {t('common:actions.save')}
        </button>
      </div>
    </form>
  );
}

type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

// Longest common subsequence over lines, after trimming the shared start and end. Past a size that
// would be slow it falls back to "everything removed, everything added".
function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).map((text) => ({ kind: 'same' as const, text }));
  const tail = a.slice(endA).map((text) => ({ kind: 'same' as const, text }));
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > 4_000_000) {
    return [...head, ...x.map((text) => ({ kind: 'del' as const, text })), ...y.map((text) => ({ kind: 'add' as const, text })), ...tail];
  }
  const width = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lcs[i * width + j] = x[i] === y[j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      middle.push({ kind: 'same', text: x[i]! });
      i++;
      j++;
    } else if (j < y.length && (i === x.length || lcs[i * width + j + 1]! >= lcs[(i + 1) * width + j]!)) {
      middle.push({ kind: 'add', text: y[j]! });
      j++;
    } else {
      middle.push({ kind: 'del', text: x[i]! });
      i++;
    }
  }
  return [...head, ...middle, ...tail];
}

const diffStyles = {
  same: 'text-muted',
  add: 'bg-success/15 text-text',
  del: 'bg-danger/15 text-text line-through decoration-danger/60',
};

function useRevision(serverId: string, pageId: string, revisionId: string | undefined) {
  return useQuery({
    queryKey: wikiKeys.revision(serverId, pageId, revisionId ?? ''),
    queryFn: async () => (await api<WikiRevisionResponse>(`/api/servers/${serverId}/wiki/${pageId}/revisions/${revisionId}`)).revision,
    enabled: !!revisionId,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function PageHistory({ serverId, page, onClose }: { serverId: string; page: WikiPage; onClose: () => void }) {
  const { t } = useTranslation(['wiki', 'common']);
  const context = useServerChatContext(serverId);
  const revisions = useQuery({
    queryKey: wikiKeys.revisions(serverId, page.id),
    queryFn: async () => (await api<WikiRevisionsResponse>(`/api/servers/${serverId}/wiki/${page.id}/revisions`)).revisions,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const list = revisions.data ?? [];
  const index = Math.max(0, list.findIndex((r) => r.id === selectedId));
  const selected = list[index];
  const previous = list[index + 1];
  const shown = useRevision(serverId, page.id, selected?.id);
  const before = useRevision(serverId, page.id, previous?.id);
  const restore = useMutation({
    mutationFn: (revisionId: string) =>
      api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${page.id}/revisions/${revisionId}/restore`, { method: 'POST' }),
    onSuccess: ({ page: saved }) => {
      storePage(saved);
      void queryClient.invalidateQueries({ queryKey: wikiKeys.revisions(serverId, page.id) });
      onClose();
    },
  });
  const diff = shown.data && (!previous || before.data) ? lineDiff(before.data?.body ?? '', shown.data.body) : null;
  const authorName = (author: WikiPage['author']) =>
    author ? (context.names.get(author.id) ?? displayNameOf(author)) : t('common:chat.deletedUser');

  return (
    <section aria-label={t('history')} className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{t('historyOf', { title: page.title })}</h2>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('backToPage')}
        </button>
      </div>
      <FormError message={revisions.error?.message ?? restore.error?.message} />
      <div className="flex flex-col gap-4 md:flex-row">
        <ol aria-label={t('revisions')} className="flex max-h-60 shrink-0 flex-col gap-px overflow-y-auto md:max-h-none md:w-64">
          {list.map((revision, i) => (
            <li key={revision.id}>
              <button
                type="button"
                aria-current={i === index || undefined}
                onClick={() => setSelectedId(revision.id)}
                className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-hover aria-current:bg-accent-soft"
              >
                <span className="text-sm text-text">{formatDateTime(revision.createdAt)}</span>
                <span className="text-xs text-faint">
                  {authorName(revision.author)} · {t('size', { count: revision.size })}
                  {i === 0 && ` · ${t('current')}`}
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div className="min-w-0 flex-1">
          {selected && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-sm text-muted">
                {previous ? t('diffAgainst', { date: formatDateTime(previous.createdAt) }) : t('firstRevision')}
              </p>
              {page.canEdit && index > 0 && (
                <button type="button" className={primaryButton} disabled={restore.isPending} onClick={() => restore.mutate(selected.id)}>
                  {t('restore')}
                </button>
              )}
            </div>
          )}
          {(shown.error ?? before.error) && <FormError message={(shown.error ?? before.error)?.message} />}
          {diff && (
            <pre
              aria-label={t('diff')}
              className="overflow-x-auto rounded-md border border-border bg-canvas py-1 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap break-words"
            >
              {diff.map((line, i) => (
                <div key={i} data-diff={line.kind} className={`px-3 ${diffStyles[line.kind]}`}>
                  <span aria-hidden className="mr-2 inline-block w-3 text-faint select-none">
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                  </span>
                  <span className="sr-only">{line.kind === 'same' ? '' : t(line.kind === 'add' ? 'added' : 'removed')}</span>
                  {line.text || ' '}
                </div>
              ))}
            </pre>
          )}
        </div>
      </div>
    </section>
  );
}

// The quote "Wiki'ye ekle" starts from: the message as a blockquote, then its author and a link back.
function quoteOf(message: Message, link: string) {
  const lines = message.content ? message.content.split('\n').map((line) => (line ? `> ${line}` : '>')) : [];
  const author = message.author ? `<@${message.author.id}> · ` : '';
  return [...lines, `> -# ${author}${link}`].join('\n');
}

const titleFrom = (content: string) =>
  content
    .replace(/<[@#&!:a-z0-9_-]+>/gi, '')
    .replace(/[*_~`>|#[\]]/g, '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 60) ?? '';

// "Wiki'ye ekle" from a message, or from a thread's or forum post's starter message: a new page made
// from it, or the quote appended to a page the viewer may edit.
export function AddToWikiDialog({
  serverId,
  channelId,
  messageId,
  link,
  onClose,
}: {
  serverId: string;
  channelId: string;
  messageId: string;
  // Where the quote links back to: the message in the view it was picked from.
  link: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(['wiki', 'common']);
  const navigate = useNavigate();
  const formId = useId();
  const wiki = useWikiPages(serverId).data;
  const message = useQuery({
    queryKey: ['wiki', 'source', channelId, messageId],
    queryFn: async () => (await api<MessageResponse>(`/api/channels/${channelId}/messages/${messageId}`)).message,
    staleTime: 0,
  });
  const editable = wiki?.pages.filter((p) => p.canEdit) ?? [];
  const [mode, setMode] = useState<'new' | 'append'>(wiki?.canManage ? 'new' : 'append');
  const [title, setTitle] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [targetId, setTargetId] = useState('');
  const [preview, setPreview] = useState(false);
  const [invalid, setInvalid] = useState<string | undefined>();
  const quote = message.data ? quoteOf(message.data, link) : '';
  const body = text ?? quote;
  const pageTitle = title ?? (message.data ? titleFrom(message.data.content) : '');
  const target = targetId || editable[0]?.id || '';
  const save = useMutation({
    mutationFn: () =>
      mode === 'new'
        ? api<WikiPageResponse>(`/api/servers/${serverId}/wiki`, {
            method: 'POST',
            body: { title: pageTitle, body, source: { channelId, messageId } },
          })
        : api<WikiPageResponse>(`/api/servers/${serverId}/wiki/${target}/append`, { method: 'POST', body: { text: body } }),
    onSuccess: ({ page }) => {
      storePage(page);
      onClose();
      navigate(wikiPath(serverId, page.slug));
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (mode === 'new') {
      const parsed = createWikiPageSchema.shape.title.safeParse(pageTitle);
      setInvalid(parsed.success ? undefined : issueMessage(parsed.error.issues[0]?.message));
      if (!parsed.success) return;
    }
    save.mutate();
  }

  return (
    <Dialog onClose={onClose} title={t('addTo.title')} wide>
      {message.isPending && <p className="text-muted">{t('common:common.loading')}</p>}
      <FormError message={message.error?.message} />
      {message.data && (
        <form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-4">
          {wiki?.canManage && editable.length > 0 && (
            <div role="radiogroup" aria-label={t('addTo.mode')} className="flex gap-1 rounded-md bg-sunken p-1">
              {(['new', 'append'] as const).map((value) => (
                <label
                  key={value}
                  className="flex h-8 flex-1 cursor-pointer items-center justify-center rounded-sm text-sm text-muted has-checked:bg-surface has-checked:font-medium has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-focus"
                >
                  <input
                    type="radio"
                    name="mode"
                    className="sr-only"
                    checked={mode === value}
                    onChange={() => setMode(value)}
                  />
                  {t(value === 'new' ? 'addTo.new' : 'addTo.append')}
                </label>
              ))}
            </div>
          )}
          {mode === 'new' ? (
            <Field
              label={t('pageTitle')}
              autoComplete="off"
              maxLength={WIKI_TITLE_MAX}
              value={pageTitle}
              onChange={(e) => setTitle(e.target.value)}
              error={invalid ?? fieldError(save.error, 'title')}
            />
          ) : (
            <SelectField label={t('addTo.page')} value={target} onChange={(e) => setTargetId(e.target.value)}>
              {editable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </SelectField>
          )}
          <div className="flex flex-col gap-1">
            <div className="-mb-1 flex justify-end">
              <PreviewToggle preview={preview} onChange={setPreview} />
            </div>
            <MarkdownBox
              serverId={serverId}
              label={mode === 'new' ? t('body') : t('addTo.text')}
              value={body}
              onChange={setText}
              preview={preview}
              rows={8}
              error={fieldError(save.error, mode === 'new' ? 'body' : 'text')}
            />
          </div>
          <FormError message={save.error && !(save.error instanceof ApiError && save.error.fields) ? save.error.message : null} />
        </form>
      )}
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t('common:actions.cancel')}
        </button>
        <button type="submit" form={formId} className={primaryButton} disabled={!message.data || save.isPending || (mode === 'append' && !target)}>
          {mode === 'new' ? t('addTo.create') : t('addTo.appendAction')}
        </button>
      </DialogActions>
    </Dialog>
  );
}

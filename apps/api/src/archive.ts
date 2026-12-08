import { CUSTOM_EMOJI_PATTERN, displayNameOf, MENTION_PATTERN, ROLE_MENTION_PATTERN } from '@sisoda/shared';
import { prisma } from './db.ts';
import type { Prisma } from './generated/prisma/client.ts';
import { escapeHtml } from './mail.ts';

// Shared by the server export (messages.json, index.html) and the public archive page.
const authorSelect = { id: true, username: true, displayName: true, avatarKey: true } satisfies Prisma.UserSelect;

export const archiveMessageInclude = {
  author: { select: authorSelect },
  replyTo: { select: { id: true, content: true, webhookName: true, author: { select: authorSelect } } },
  attachments: {
    select: { id: true, key: true, filename: true, contentType: true, size: true, description: true },
    orderBy: { createdAt: 'asc' },
  },
  reactions: { select: { emoji: true, userId: true, burst: true }, orderBy: { createdAt: 'asc' } },
  poll: {
    include: {
      options: { select: { id: true, text: true, startsAt: true }, orderBy: { position: 'asc' } },
      votes: { select: { optionId: true, userId: true } },
    },
  },
  startedThread: { select: { id: true, name: true } },
} satisfies Prisma.MessageInclude;
export type ArchiveRow = Prisma.MessageGetPayload<{ include: typeof archiveMessageInclude }>;

export const ARCHIVE_PAGE_SIZE = 100;

// Oldest first, keyset-paginated by id (uuid7 ids sort by time).
export function archivePage(channelId: string, after: string | undefined, take = ARCHIVE_PAGE_SIZE) {
  return prisma.message.findMany({
    where: { channelId, ...(after && { id: { gt: after } }) },
    include: archiveMessageInclude,
    orderBy: { id: 'asc' },
    take,
  });
}

// Display names inside one server: nickname, then display name, then username. Loads only what a
// page needs, so a large server never sits in memory.
export class ArchiveNames {
  private readonly users = new Map<string, string>();
  private roles: Map<string, string> | null = null;

  constructor(private readonly serverId: string) {}

  async load(rows: ArchiveRow[]) {
    const people = rows.flatMap((r) => [r.author, r.replyTo?.author ?? null]).filter((a) => a !== null);
    const mentioned = rows.flatMap((r) => [r.content, r.replyTo?.content ?? ''].flatMap((text) => [...text.matchAll(MENTION_PATTERN)].map((m) => m[1] ?? '')));
    const wanted = [...new Set([...people.map((p) => p.id), ...mentioned])].filter((id) => !this.users.has(id));
    if (wanted.length > 0) {
      const [users, members] = await Promise.all([
        prisma.user.findMany({ where: { id: { in: wanted } }, select: authorSelect }),
        prisma.serverMember.findMany({ where: { serverId: this.serverId, userId: { in: wanted } }, select: { userId: true, nickname: true } }),
      ]);
      const nicknames = new Map(members.map((m) => [m.userId, m.nickname]));
      for (const user of users) this.users.set(user.id, nicknames.get(user.id) ?? displayNameOf(user));
    }
    this.roles ??= new Map((await prisma.role.findMany({ where: { serverId: this.serverId }, select: { id: true, name: true } })).map((r) => [r.id, r.name]));
  }

  name(user: { id: string; username: string; displayName: string | null } | null, webhookName: string | null) {
    if (user) return this.users.get(user.id) ?? displayNameOf(user);
    return webhookName ?? 'Silinmiş kullanıcı';
  }

  // Ids never reach the reader: mentions become names, custom emoji their :name:.
  plain(content: string) {
    return content
      .replace(MENTION_PATTERN, (_m, id: string) => `@${this.users.get(id) ?? 'bilinmeyen'}`)
      .replace(ROLE_MENTION_PATTERN, (_m, id: string) => `@${this.roles?.get(id) ?? 'bilinmeyen'}`)
      .replace(CUSTOM_EMOJI_PATTERN, (_m, _animated: string, name: string) => `:${name}:`);
  }
}

const isImage = (contentType: string) => /^image\/(png|jpeg|gif|webp|avif)$/.test(contentType);

const dateFormat = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'short' });
const dayFormat = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'long' });

const STYLE = `
:root{color-scheme:dark;--sunken:#0e1116;--surface:#14181e;--base:#1a1f26;--raised:#232932;--border:#272d37;--text:#e8ecf1;--muted:#a5afbb;--faint:#8a95a2;--accent:#d99a5b;--accent-fg:#1a1208;--accent-soft:rgb(217 154 91/.14)}
@media (prefers-color-scheme:light){:root{color-scheme:light;--sunken:#dde2e8;--surface:#eef1f4;--base:#f9fafb;--raised:#fff;--border:#d7dde4;--text:#1c232b;--muted:#4e5a66;--faint:#59646f;--accent:#a8662b;--accent-fg:#fff;--accent-soft:rgb(168 102 43/.12)}}
*{box-sizing:border-box}
body{margin:0;background:var(--base);color:var(--text);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent)}
.top{background:var(--surface);border-bottom:1px solid var(--border);padding:12px 16px}
.top h1{margin:0;font-size:17px;font-weight:600;overflow-wrap:anywhere}
.top p{margin:2px 0 0;color:var(--muted);font-size:13px;overflow-wrap:anywhere}
.bar{margin:12px 16px 0;padding:8px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--muted);font-size:13px}
main{max-width:960px;margin:0 auto;padding:8px 0 24px}
.day{display:flex;align-items:center;gap:8px;margin:16px 16px 4px;color:var(--faint);font-size:12px;font-weight:600}
.day::before,.day::after{content:"";flex:1;border-top:1px solid var(--border)}
.m{display:flex;gap:12px;padding:2px 16px}
.m.first{margin-top:12px}
.av{flex:none;width:40px}
.av img,.av span{display:block;width:40px;height:40px;border-radius:50%;object-fit:cover}
.av span{background:var(--raised);color:var(--muted);font-weight:600;line-height:40px;text-align:center}
.b{min-width:0;flex:1}
.h{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 8px}
.n{font-weight:600}
time,.ed{color:var(--faint);font-size:12px}
.t{white-space:pre-wrap;overflow-wrap:anywhere}
.re{margin:0 0 2px;color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sp{background:var(--muted);color:transparent;border-radius:3px}
.sp:hover,.sp:focus{background:var(--raised);color:inherit}
.at{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0}
.at img{display:block;max-width:min(360px,100%);max-height:320px;border-radius:6px;border:1px solid var(--border)}
.f{display:inline-block;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--surface);font-size:13px;overflow-wrap:anywhere}
.f small{color:var(--faint)}
.poll{margin:4px 0;padding:8px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);max-width:420px}
.poll ul{margin:4px 0 0;padding:0;list-style:none}
.poll li{display:flex;justify-content:space-between;gap:12px;font-size:14px}
.rx{display:flex;flex-wrap:wrap;gap:4px;margin:4px 0 0;padding:0;list-style:none}
.rx li{padding:0 6px;border:1px solid var(--border);border-radius:6px;background:var(--surface);font-size:13px}
.th{margin:4px 0 0;font-size:13px;color:var(--muted)}
.sys{color:var(--muted);font-style:italic}
section.thread{margin-top:24px;border-top:1px solid var(--border)}
section.thread h2{margin:12px 16px 0;font-size:15px}
.list{margin:0;padding:8px 16px;list-style:none}
.list li{padding:8px 0;border-bottom:1px solid var(--border)}
.list small{color:var(--faint)}
.list li.sub{padding-left:16px}
.wiki{padding:4px 16px 16px}
.nav{display:flex;flex-wrap:wrap;gap:16px;padding:16px;font-size:14px}
.empty{padding:16px;color:var(--muted)}
`;

export function archiveDocument(options: { title: string; heading: string; subtitle?: string | null; notice?: string; noindex: boolean }) {
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
${options.noindex ? '<meta name="robots" content="noindex,nofollow">\n' : ''}<meta name="referrer" content="no-referrer">
<title>${escapeHtml(options.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header class="top"><h1>${escapeHtml(options.heading)}</h1>${options.subtitle ? `<p>${escapeHtml(options.subtitle)}</p>` : ''}</header>
${options.notice ? `<p class="bar">${escapeHtml(options.notice)}</p>\n` : ''}<main>
`;
}

export const archiveDocumentEnd = (footer = '') => `${footer}</main>\n</body>\n</html>\n`;

const initials = (name: string) => escapeHtml([...name.trim()][0]?.toLocaleUpperCase('tr-TR') ?? '?');

// Escaped text with ||spoilers|| hidden until hovered or focused.
function textHtml(text: string) {
  return text
    .split(/(\|\|[\s\S]+?\|\|)/)
    .map((part) => (part.startsWith('||') && part.endsWith('||') && part.length > 4 ? `<span class="sp" tabindex="0">${escapeHtml(part.slice(2, -2))}</span>` : escapeHtml(part)))
    .join('');
}

const reactionLabel = (emoji: string) => emoji.replace(CUSTOM_EMOJI_PATTERN, (_m, _a: string, name: string) => `:${name}:`);

interface RenderOptions {
  names: ArchiveNames;
  avatarUrl: (key: string) => string | null;
  // null: the file is listed but not available here.
  attachmentHref: (attachment: ArchiveRow['attachments'][number]) => string | null;
  threadHref: (thread: { id: string; name: string }) => string | null;
}

// Writes messages in order, grouping a run from one author like the app does.
export class ArchiveMessageWriter {
  private previous: { authorKey: string; at: number; day: string } | null = null;

  constructor(private readonly options: RenderOptions) {}

  reset() {
    this.previous = null;
  }

  render(row: ArchiveRow) {
    const { names } = this.options;
    const name = names.name(row.author, row.webhookName);
    const authorKey = row.author?.id ?? `webhook:${row.webhookName ?? ''}`;
    const day = dayFormat.format(row.createdAt);
    let html = '';
    if (this.previous?.day !== day) html += `<p class="day">${escapeHtml(day)}</p>\n`;
    const grouped =
      this.previous !== null &&
      this.previous.day === day &&
      this.previous.authorKey === authorKey &&
      row.createdAt.getTime() - this.previous.at < 7 * 60_000 &&
      !row.replyToId &&
      !row.systemType;
    this.previous = { authorKey, at: row.createdAt.getTime(), day };

    const avatarKey = row.author?.avatarKey ?? row.webhookAvatarKey;
    const avatarUrl = avatarKey ? this.options.avatarUrl(avatarKey) : null;
    const avatar = grouped ? '' : avatarUrl ? `<img src="${escapeHtml(avatarUrl)}" alt="" loading="lazy">` : `<span>${initials(name)}</span>`;
    const time = `<time datetime="${row.createdAt.toISOString()}">${escapeHtml(dateFormat.format(row.createdAt))}</time>`;
    const parts: string[] = [];
    if (!grouped) {
      parts.push(`<div class="h"><span class="n">${escapeHtml(name)}</span>${time}${row.editedAt ? '<span class="ed">(düzenlendi)</span>' : ''}</div>`);
    } else if (row.editedAt) {
      parts.push('<div class="h"><span class="ed">(düzenlendi)</span></div>');
    }
    if (row.replyTo) {
      const replyName = names.name(row.replyTo.author, row.replyTo.webhookName);
      parts.push(`<p class="re">↳ ${escapeHtml(replyName)}: ${escapeHtml(names.plain(row.replyTo.content).replace(/\s+/g, ' ').slice(0, 140))}</p>`);
    }
    if (row.systemType === 'MEMBER_JOIN') parts.push(`<div class="t sys">${escapeHtml(name)} sunucuya katıldı.</div>`);
    else if (row.systemType) parts.push('<div class="t sys">Sistem mesajı</div>');
    if (row.poll) {
      const counts = new Map<string, number>();
      for (const vote of row.poll.votes) counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
      const options = row.poll.options
        .map((o) => `<li><span>${escapeHtml(o.startsAt ? dateFormat.format(o.startsAt) : names.plain(o.text))}</span><span>${counts.get(o.id) ?? 0}</span></li>`)
        .join('');
      parts.push(`<div class="poll"><strong>${escapeHtml(names.plain(row.poll.question))}</strong><ul>${options}</ul></div>`);
    } else if (row.content) {
      parts.push(`<div class="t">${textHtml(names.plain(row.content))}</div>`);
    }
    if (row.stickerName) parts.push(`<div class="t sys">Çıkartma: ${escapeHtml(row.stickerName)}</div>`);
    if (row.attachments.length > 0) {
      const files = row.attachments.map((a) => {
        const href = this.options.attachmentHref(a);
        const label = escapeHtml(a.filename);
        if (href && isImage(a.contentType)) {
          return `<a href="${escapeHtml(href)}"><img src="${escapeHtml(href)}" alt="${escapeHtml(a.description ?? a.filename)}" loading="lazy"></a>`;
        }
        const size = `<small> · ${Math.max(1, Math.round(a.size / 1024))} KB</small>`;
        return href ? `<a class="f" href="${escapeHtml(href)}">${label}${size}</a>` : `<span class="f">${label}${size}<small> · dahil edilmedi</small></span>`;
      });
      parts.push(`<div class="at">${files.join('')}</div>`);
    }
    if (row.reactions.length > 0) {
      const counts = new Map<string, number>();
      for (const r of row.reactions) counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
      parts.push(`<ul class="rx">${[...counts].map(([emoji, count]) => `<li>${escapeHtml(reactionLabel(emoji))} ${count}</li>`).join('')}</ul>`);
    }
    if (row.startedThread) {
      const href = this.options.threadHref(row.startedThread);
      const label = `Konu: ${escapeHtml(row.startedThread.name)}`;
      parts.push(`<p class="th">${href ? `<a href="${escapeHtml(href)}">${label}</a>` : label}</p>`);
    }
    return `${html}<article class="m${grouped ? '' : ' first'}" id="m-${row.id}"><div class="av">${avatar}</div><div class="b">${parts.join('')}</div></article>\n`;
  }
}

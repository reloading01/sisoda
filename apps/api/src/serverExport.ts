import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Writable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger } from 'fastify';
import yazl from 'yazl';
import { Permission, SERVER_EXPORT_FILES_MAX_BYTES, SERVER_EXPORT_TTL_DAYS, type ServerExport } from '@sisoda/shared';
import { archiveDocument, archiveDocumentEnd, archivePage, ArchiveMessageWriter, ArchiveNames, type ArchiveRow } from './archive.ts';
import { prisma } from './db.ts';
import { env, isLeader } from './env.ts';
import { deleteFiles, putLocalFile, readFile } from './files.ts';
import type { Prisma, ServerExport as ExportRow } from './generated/prisma/client.ts';
import { escapeHtml, mailEnabled, sendServerExportReadyMail } from './mail.ts';
import { can, getAuthz, permissionsIn } from './permissions.ts';
import { sendPush } from './push.ts';
import { io, userRoom } from './realtime.ts';

const PAGE_SIZE = 500;

export const toServerExport = (row: ExportRow): ServerExport => ({
  id: row.id,
  status: row.status,
  requestedById: row.requestedById,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  size: row.size === null ? null : Number(row.size),
  includedFiles: row.includedFiles,
  skippedFiles: row.skippedFiles,
});

function emitUpdated(row: ExportRow) {
  if (row.requestedById) io.to(userRoom(row.requestedById)).emit('serverExport:updated', { serverId: row.serverId, export: toServerExport(row) });
}

const permissionNames = (bits: bigint) => Object.entries(Permission).flatMap(([name, bit]) => ((bits & bit) === bit ? [name] : []));

const overwritesOf = (rows: { roleId: string | null; userId: string | null; allow: bigint; deny: bigint }[]) =>
  rows.map((o) => ({ roleId: o.roleId, userId: o.userId, allow: permissionNames(o.allow), deny: permissionNames(o.deny) }));

// Zip paths stay readable in any unzip tool: letters, digits, dash and underscore only.
const safeName = (name: string, fallback: string) =>
  name
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[.-]+|-+$/g, '')
    .slice(0, 80) || fallback;

async function write(stream: Writable, chunk: string) {
  if (!stream.write(chunk)) await once(stream, 'drain');
}

async function* messagePages(channelId: string) {
  let after: string | undefined;
  for (;;) {
    const page = await archivePage(channelId, after, PAGE_SIZE);
    if (page.length > 0) yield page;
    if (page.length < PAGE_SIZE) return;
    after = page.at(-1)?.id;
  }
}

const README = (serverName: string, exportedAt: Date, skipped: number) => `Sisoda sunucu dışa aktarımı: ${serverName}
Oluşturulma: ${exportedAt.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}

Bu arşiv sunucunun geçmişini topluluğun elinde tutmak için hazırlandı. İçinde yalnızca dışa
aktarımı isteyen kişinin görebildiği kanallar var; özel mesajlar (DM) ve başka kişilere özel
hiçbir şey yok.

İçerik
  index.html                     Kanalların listesi. Tarayıcıda açıp gezinebilirsin; internet gerekmez.
  server.json                    Sunucu ayarları: ad, açıklama, roller, kategoriler, kanallar ve
                                 izin ayarları, emoji/çıkartma/ses listesi, etkinlikler.
  channels/<kanal>/messages.json Kanalın bütün mesajları: yazan (kimlik, kullanıcı adı, görünen ad),
                                 içerik, tarih, düzenleme, yanıt, tepki, ek, embed, anket ve konular.
  channels/<kanal>/index.html    Aynı mesajların okunabilir hali.
  channels/<kanal>/files/        Mesajlara eklenmiş dosyalar.
  wiki/index.html                Sunucu wiki'sinin bütün sayfaları, okunabilir halde.
  wiki/<sayfa>.md                Her wiki sayfasının Markdown metni.
${skipped > 0 ? `  files-not-included.txt         Boyut sınırı (2 GB) aşıldığı için eklenmeyen ${skipped} dosyanın listesi.\n` : ''}
Notlar
  - Mesajlardaki bahsetmeler <@kimlik> biçimindedir; kimlikler messages.json içindeki yazar
    kimlikleriyle eşleşir. HTML sayfalarında isim olarak gösterilir.
  - Tarihler ISO 8601 (UTC) biçimindedir.
  - Dosya eklerinin toplam boyutu 2 GB ile sınırlıdır. Sınırı aşan dosyalar messages.json içinde
    "file": null olarak yer alır.
`;

interface Totals {
  budget: number;
  capped: boolean;
  included: number;
  skipped: number;
  skippedList: Writable | null;
}

async function buildZip(row: ExportRow, dir: string, log: FastifyBaseLogger) {
  const authz = await getAuthz(row.serverId);
  const userId = row.requestedById;
  if (!authz || !userId || authz.ownerId !== userId) throw new Error('requester is no longer the server owner');
  const [server, requester] = await Promise.all([
    prisma.server.findUniqueOrThrow({ where: { id: row.serverId } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, username: true, isBot: true, ageConfirmedAt: true } }),
  ]);
  const exportedAt = new Date();
  const zip = new yazl.ZipFile();
  const zipPath = join(dir, 'export.zip');
  const written = pipeline(zip.outputStream, createWriteStream(zipPath));
  // A write error surfaces here; until then the build runs ahead.
  written.catch(() => undefined);

  const [roles, categories, channels, emojis, stickers, sounds, events, wikiRows] = await Promise.all([
    prisma.role.findMany({ where: { serverId: server.id }, orderBy: { position: 'desc' } }),
    prisma.category.findMany({ where: { serverId: server.id }, include: { overwrites: true }, orderBy: { position: 'asc' } }),
    prisma.channel.findMany({ where: { serverId: server.id, type: { not: 'THREAD' } }, include: { overwrites: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
    prisma.serverEmoji.findMany({ where: { serverId: server.id }, orderBy: { name: 'asc' } }),
    prisma.sticker.findMany({ where: { serverId: server.id }, orderBy: { name: 'asc' } }),
    prisma.soundboardSound.findMany({ where: { serverId: server.id }, orderBy: { name: 'asc' } }),
    prisma.serverEvent.findMany({ where: { serverId: server.id }, orderBy: { startsAt: 'asc' } }),
    prisma.wikiPage.findMany({
      where: { serverId: server.id },
      include: { author: { select: { id: true, username: true } } },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    }),
  ]);
  // The guide's order: each top-level page followed by its subpages.
  const wiki = wikiRows
    .filter((p) => p.parentId === null)
    .flatMap((p) => [p, ...wikiRows.filter((c) => c.parentId === p.id)])
    .map((p, i) => ({ page: p, file: `wiki/${String(i + 1).padStart(3, '0')}-${safeName(p.slug, 'sayfa')}.md` }));
  // The same rule as reading in the app: age-restricted channels need the 18+ confirmation.
  const readsAgeRestricted = requester.isBot || requester.ageConfirmedAt !== null;
  const visible = channels.filter((c) => can(permissionsIn(authz, userId, c.id), Permission.VIEW_CHANNEL) && (!c.nsfw || readsAgeRestricted));
  const visibleIds = new Set(visible.map((c) => c.id));
  const dirs = new Map(visible.map((c, i) => [c.id, `channels/${String(i + 1).padStart(3, '0')}-${safeName(c.name, c.type.toLowerCase())}`]));

  zip.addBuffer(
    Buffer.from(
      JSON.stringify(
        {
          exportedAt: exportedAt.toISOString(),
          exportedBy: { id: requester.id, username: requester.username },
          server: { id: server.id, name: server.name, description: server.description, rulesText: server.rulesText, createdAt: server.createdAt.toISOString() },
          roles: roles.map((r) => ({
            id: r.id,
            name: r.name,
            color: r.color,
            position: r.position,
            permissions: permissionNames(r.permissions),
            hoist: r.hoist,
            mentionable: r.mentionable,
            isDefault: r.isDefault,
          })),
          categories: categories
            .filter((c) => can(permissionsIn(authz, userId, { categoryId: c.id }), Permission.VIEW_CHANNEL))
            .map((c) => ({ id: c.id, name: c.name, position: c.position, permissionOverwrites: overwritesOf(c.overwrites) })),
          channels: visible.map((c) => ({
            id: c.id,
            name: c.name,
            type: c.type,
            topic: c.topic,
            categoryId: c.categoryId,
            position: c.position,
            nsfw: c.nsfw,
            slowModeSeconds: c.slowModeSeconds,
            userLimit: c.userLimit,
            archived: c.archivedAt !== null,
            createdAt: c.createdAt.toISOString(),
            permissionOverwrites: overwritesOf(c.overwrites),
            directory: dirs.get(c.id),
          })),
          emojis: emojis.map((e) => ({ id: e.id, name: e.name, animated: e.animated, createdAt: e.createdAt.toISOString() })),
          stickers: stickers.map((s) => ({ id: s.id, name: s.name, emoji: s.emoji, description: s.description, animated: s.animated, createdAt: s.createdAt.toISOString() })),
          sounds: sounds.map((s) => ({ id: s.id, name: s.name, emoji: s.emoji, volume: s.volume, durationMs: s.durationMs, createdAt: s.createdAt.toISOString() })),
          events: events
            .filter((e) => !e.channelId || visibleIds.has(e.channelId))
            .map((e) => ({
              id: e.id,
              title: e.title,
              description: e.description,
              location: e.location,
              channelId: e.channelId,
              startsAt: e.startsAt.toISOString(),
              endsAt: e.endsAt?.toISOString() ?? null,
              recurrence: e.recurrence,
              capacity: e.capacity,
              cancelledAt: e.cancelledAt?.toISOString() ?? null,
            })),
          wiki: wiki.map(({ page, file }) => ({
            id: page.id,
            title: page.title,
            slug: page.slug,
            parentId: page.parentId,
            position: page.position,
            communityEditable: page.communityEditable,
            author: page.author,
            createdAt: page.createdAt.toISOString(),
            updatedAt: page.updatedAt.toISOString(),
            file,
          })),
        },
        null,
        2,
      ),
    ),
    'server.json',
  );

  const index = [
    archiveDocument({ title: server.name, heading: server.name, subtitle: `Dışa aktarım · ${exportedAt.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}`, noindex: true }),
    '<ul class="list">',
    ...visible.map((c) => `<li><a href="${escapeHtml(dirs.get(c.id) ?? '')}/index.html">${escapeHtml(c.name)}</a> <small>${escapeHtml(c.type)}${c.archivedAt ? ' · arşiv' : ''}</small></li>`),
    ...(wiki.length > 0 ? [`<li><a href="wiki/index.html">Wiki</a> <small>${wiki.length} sayfa</small></li>`] : []),
    '</ul>',
    archiveDocumentEnd(),
  ].join('\n');
  zip.addBuffer(Buffer.from(index), 'index.html');
  if (wiki.length > 0) {
    for (const { page, file } of wiki) zip.addBuffer(Buffer.from(`# ${page.title}\n\n${page.body}\n`), file);
    const contents = wiki.map(({ page }) => `<li${page.parentId ? ' class="sub"' : ''}><a href="#w-${page.id}">${escapeHtml(page.title)}</a></li>`);
    const sections = wiki.map(
      ({ page }) =>
        `<section class="thread" id="w-${page.id}"><h2>${escapeHtml(page.title)}</h2>\n<div class="t wiki">${escapeHtml(page.body)}</div></section>`,
    );
    zip.addBuffer(
      Buffer.from(
        [
          archiveDocument({ title: `${server.name} wiki`, heading: 'Wiki', subtitle: server.name, noindex: true }),
          '<p class="nav"><a href="../index.html">← Kanallar</a></p>',
          `<ul class="list">${contents.join('')}</ul>`,
          ...sections,
          archiveDocumentEnd(),
        ].join('\n'),
      ),
      'wiki/index.html',
    );
  }

  const totals: Totals = { budget: SERVER_EXPORT_FILES_MAX_BYTES, capped: false, included: 0, skipped: 0, skippedList: null };
  const skippedPath = join(dir, 'skipped.txt');
  const names = new ArchiveNames(server.id);
  for (const [i, channel] of visible.entries()) {
    await exportChannel(zip, channel, dirs.get(channel.id) ?? '', join(dir, `${i}.html`), names, totals, skippedPath, log);
  }
  if (totals.skippedList) {
    totals.skippedList.end();
    await finished(totals.skippedList);
    zip.addFile(skippedPath, 'files-not-included.txt');
  }
  zip.addBuffer(Buffer.from(README(server.name, exportedAt, totals.skipped)), 'README.txt');
  zip.end();
  await written;
  return { zipPath, server, totals };
}

async function exportChannel(
  zip: yazl.ZipFile,
  channel: { id: string; name: string; type: string; topic: string | null; archivedAt: Date | null },
  dir: string,
  htmlPath: string,
  names: ArchiveNames,
  totals: Totals,
  skippedPath: string,
  log: FastifyBaseLogger,
) {
  const json = new PassThrough();
  zip.addReadStream(json, `${dir}/messages.json`);
  const html = createWriteStream(htmlPath);
  const files: { key: string; path: string }[] = [];

  const fileOf = (attachment: ArchiveRow['attachments'][number]) => `files/${attachment.id}-${safeName(attachment.filename, 'dosya')}`;
  const included = new Set<string>();
  const writer = new ArchiveMessageWriter({
    names,
    avatarUrl: () => null,
    attachmentHref: (a) => (included.has(a.id) ? fileOf(a) : null),
    threadHref: (thread) => `#t-${thread.id}`,
  });

  async function claimFiles(page: ArchiveRow[]) {
    for (const [messageId, attachment] of page.flatMap((m) => m.attachments.map((a) => [m.id, a] as const))) {
      if (!totals.capped && attachment.size <= totals.budget) {
        totals.budget -= attachment.size;
        totals.included += 1;
        included.add(attachment.id);
        files.push({ key: attachment.key, path: `${dir}/${fileOf(attachment)}` });
      } else {
        totals.capped = true;
        totals.skipped += 1;
        totals.skippedList ??= createWriteStream(skippedPath);
        await write(totals.skippedList, `${dir}\t${attachment.filename}\t${attachment.size}\t${messageId}\n`);
      }
    }
  }

  const toJson = (m: ArchiveRow) => {
    const reactions = new Map<string, { emoji: string; burst: boolean; userIds: string[] }>();
    for (const r of m.reactions) {
      const key = `${r.burst ? 'b' : 'n'}${r.emoji}`;
      const entry = reactions.get(key) ?? { emoji: r.emoji, burst: r.burst, userIds: [] };
      entry.userIds.push(r.userId);
      reactions.set(key, entry);
    }
    return {
      id: m.id,
      author: m.author && { id: m.author.id, username: m.author.username, displayName: names.name(m.author, null) },
      webhookName: m.author ? null : m.webhookName,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
      editedAt: m.editedAt?.toISOString() ?? null,
      pinnedAt: m.pinnedAt?.toISOString() ?? null,
      replyToId: m.replyToId,
      systemType: m.systemType,
      sticker: m.stickerName,
      reactions: [...reactions.values()],
      attachments: m.attachments.map((a) => ({
        id: a.id,
        filename: a.filename,
        contentType: a.contentType,
        size: a.size,
        description: a.description,
        file: included.has(a.id) ? fileOf(a) : null,
      })),
      embeds: m.richEmbeds ?? [],
      forward: m.forward,
      poll: m.poll && {
        question: m.poll.question,
        multiple: m.poll.multiple,
        expiresAt: m.poll.expiresAt?.toISOString() ?? null,
        options: m.poll.options.map((o) => ({
          text: o.text,
          startsAt: o.startsAt?.toISOString() ?? null,
          votes: m.poll?.votes.filter((v) => v.optionId === o.id).length ?? 0,
        })),
      },
      threadId: m.startedThread?.id ?? null,
    };
  };

  async function writeMessages(channelId: string) {
    let first = true;
    for await (const page of messagePages(channelId)) {
      await names.load(page);
      await claimFiles(page);
      for (const message of page) {
        await write(json, `${first ? '\n' : ',\n'}${JSON.stringify(toJson(message))}`);
        await write(html, writer.render(message));
        first = false;
      }
    }
    if (first) await write(html, '<p class="empty">Mesaj yok.</p>\n');
    await write(json, '\n]');
  }

  const meta = { id: channel.id, name: channel.name, type: channel.type, topic: channel.topic, archived: channel.archivedAt !== null };
  await write(json, `{"channel":${JSON.stringify(meta)},"messages":[`);
  await write(
    html,
    archiveDocument({
      title: channel.name,
      heading: channel.name,
      subtitle: channel.topic,
      notice: channel.archivedAt ? 'Bu kanal arşivlendi.' : undefined,
      noindex: true,
    }) + '<p class="nav"><a href="../../index.html">← Kanallar</a></p>\n',
  );
  await writeMessages(channel.id);

  await write(json, ',"threads":[');
  let after: string | undefined;
  let firstThread = true;
  for (;;) {
    const threads = await prisma.channel.findMany({
      where: { parentId: channel.id, type: 'THREAD', ...(after && { id: { gt: after } }) },
      select: { id: true, name: true, archivedAt: true, lockedAt: true, createdAt: true },
      orderBy: { id: 'asc' },
      take: PAGE_SIZE,
    });
    for (const thread of threads) {
      const threadMeta = { id: thread.id, name: thread.name, archived: thread.archivedAt !== null, locked: thread.lockedAt !== null, createdAt: thread.createdAt.toISOString() };
      await write(json, `${firstThread ? '\n' : ',\n'}{"thread":${JSON.stringify(threadMeta)},"messages":[`);
      await write(html, `<section class="thread" id="t-${thread.id}"><h2>Konu: ${escapeHtml(thread.name)}</h2>\n`);
      writer.reset();
      await writeMessages(thread.id);
      await write(json, '}');
      await write(html, '</section>\n');
      firstThread = false;
    }
    if (threads.length < PAGE_SIZE) break;
    after = threads.at(-1)?.id;
  }
  await write(json, '\n]}\n');
  json.end();
  html.end(archiveDocumentEnd());
  await finished(html);
  zip.addFile(htmlPath, `${dir}/index.html`);

  // One object at a time: the zip takes entries in order, so a later download would only wait.
  for (const file of files) {
    let body;
    try {
      ({ body } = await readFile(file.key));
    } catch (err) {
      log.warn({ err, key: file.key }, 'export attachment unreadable');
      continue;
    }
    zip.addReadStream(body, file.path, { compress: false });
    await finished(body);
  }
}

// The server (and with it the row) may be deleted while this runs; then the result is dropped.
async function finish(id: string, data: Prisma.ServerExportUpdateManyMutationInput) {
  const { count } = await prisma.serverExport.updateMany({ where: { id }, data });
  const row = count ? await prisma.serverExport.findUnique({ where: { id } }) : null;
  if (row) emitUpdated(row);
  return row;
}

async function runServerExport(id: string, log: FastifyBaseLogger) {
  const row = await finish(id, { status: 'RUNNING' });
  if (!row) return;
  const dir = await mkdtemp(join(tmpdir(), 'sisoda-export-'));
  let built;
  try {
    const { zipPath, server, totals } = await buildZip(row, dir, log);
    const key = `exports/${randomUUID()}.zip`;
    built = { key, server, totals, size: await putLocalFile(key, zipPath, 'application/zip') };
  } catch (err) {
    log.error({ err, exportId: id, serverId: row.serverId }, 'server export failed');
    await finish(id, { status: 'FAILED', finishedAt: new Date() });
    return;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const { key, server, totals, size } = built;
  const finishedAt = new Date();
  const ready = await finish(id, {
    status: 'READY',
    key,
    size,
    includedFiles: totals.included,
    skippedFiles: totals.skipped,
    finishedAt,
    expiresAt: new Date(finishedAt.getTime() + SERVER_EXPORT_TTL_DAYS * 24 * 60 * 60 * 1000),
  });
  if (!ready) {
    await deleteFiles([key], log);
    return;
  }
  log.info({ exportId: id, serverId: row.serverId, size, files: totals.included, skipped: totals.skipped }, 'server export ready');
  await notifyReady(ready, server.name, log).catch((err: unknown) => log.error({ err, exportId: id }, 'export ready notification failed'));
}

async function notifyReady(row: ExportRow, serverName: string, log: FastifyBaseLogger) {
  if (!row.requestedById) return;
  const url = `/app/servers/${row.serverId}/settings/export`;
  await sendPush(
    [row.requestedById],
    `export:${row.id}`,
    SERVER_EXPORT_TTL_DAYS * 24 * 60 * 60,
    (language) =>
      language === 'en'
        ? { type: 'message', title: serverName, body: 'Your server export is ready to download.', url }
        : { type: 'message', title: serverName, body: 'Sunucu dışa aktarımın indirilmeye hazır.', url },
    log,
  );
  if (!mailEnabled) return;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: row.requestedById }, select: { email: true, username: true } });
  await sendServerExportReadyMail(user.email, user.username, serverName, `${env.PUBLIC_URL}${url}`);
}

// Exports run one at a time in the leader worker, which the others hand requests to; a request during a
// run is picked up by the same loop.
let draining = false;
let again = false;

export function drainServerExports(log: FastifyBaseLogger) {
  if (!isLeader) {
    io.serverSideEmit('exports:drain');
    return;
  }
  again = true;
  if (draining) return;
  draining = true;
  void (async () => {
    try {
      while (again) {
        again = false;
        for (;;) {
          const next = await prisma.serverExport.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { id: true } });
          if (!next) break;
          await runServerExport(next.id, log);
        }
      }
    } catch (err) {
      log.error({ err }, 'server export queue failed');
    } finally {
      draining = false;
    }
  })();
}

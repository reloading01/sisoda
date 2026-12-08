import { Permission, type JoinedThread, type ThreadSummary } from '@sisoda/shared';
import { prisma } from './db.ts';
import { ApiError } from './errors.ts';
import { can, channelViewers, getAuthz, participationBlock, permissionsIn, requirePermission, type ServerAuthz } from './permissions.ts';
import type { Prisma } from './generated/prisma/client.ts';
import { io, userRoom } from './realtime.ts';
import { canContact, isDeactivated } from './social.ts';

// What every DM recipient may do; moderation bits don't exist in DMs.
const DM_PERMISSIONS =
  Permission.VIEW_CHANNEL |
  Permission.SEND_MESSAGES |
  Permission.ADD_REACTIONS |
  Permission.ATTACH_FILES |
  Permission.CONNECT |
  Permission.SPEAK |
  Permission.VIDEO;

const channelNotFound = () => new ApiError(404, 'NOT_FOUND', 'Kanal bulunamadı.');

const channelArchivedError = () => new ApiError(403, 'FORBIDDEN', 'Bu kanal arşivlendi; yeni mesaj, tepki veya düzenleme kabul etmiyor.');

export function assertNotArchived(access: { archived: boolean }) {
  if (access.archived) throw channelArchivedError();
}

// Who may use a channel: server members with VIEW_CHANNEL there, or the recipients of a DM.
// Everyone else gets 404 so channel ids can't be probed.
export async function loadChannelAccess(channelId: string, userId: string) {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      id: true,
      type: true,
      serverId: true,
      userLimit: true,
      slowModeSeconds: true,
      parentId: true,
      archivedAt: true,
      lockedAt: true,
      ownerId: true,
      nsfw: true,
      parent: { select: { nsfw: true, archivedAt: true } },
      recipients: { select: { userId: true } },
    },
  });
  if (!channel) throw channelNotFound();
  const recipientIds = channel.recipients.map((r) => r.userId);
  const base = {
    id: channel.id,
    type: channel.type,
    serverId: channel.serverId,
    userLimit: channel.userLimit,
    slowModeSeconds: channel.slowModeSeconds,
    parentId: channel.parentId,
    archivedAt: channel.archivedAt,
    lockedAt: channel.lockedAt,
    ownerId: channel.ownerId,
    // Threads are as age-restricted as the channel they live in.
    nsfw: channel.parent?.nsfw ?? channel.nsfw,
    // A thread's own archivedAt only hides it; an archived channel makes its threads read-only.
    archived: channel.type === 'THREAD' ? !!channel.parent?.archivedAt : channel.archivedAt !== null,
    recipientIds,
  };
  if (channel.serverId === null) {
    if (!recipientIds.includes(userId)) throw channelNotFound();
    return { ...base, permissions: DM_PERMISSIONS, authz: null, block: null };
  }
  const authz = await getAuthz(channel.serverId);
  // Threads take the parent's permissions; the parent id comes from the row, not the cache.
  const permissions = authz ? permissionsIn(authz, userId, channel.parentId ?? channel.id) : 0n;
  if (!authz || !(permissions & Permission.VIEW_CHANNEL)) throw channelNotFound();
  return { ...base, permissions, authz: authz as ServerAuthz | null, block: participationBlock(authz, userId) };
}
export type ChannelAccess = Awaited<ReturnType<typeof loadChannelAccess>>;

// Renaming, archiving and locking anyone's thread, moderated forum tags, pinning forum posts.
export const managesThreads = (perms: bigint) => can(perms, Permission.MANAGE_MESSAGES) || can(perms, Permission.MANAGE_CHANNELS);

export const isDm = (access: Pick<ChannelAccess, 'serverId'>) => access.serverId === null;

// Reading an age-restricted channel needs the account's 18+ confirmation; bots are exempt.
export function assertAgeConfirmed(access: Pick<ChannelAccess, 'nsfw'>, user: { isBot: boolean; ageConfirmedAt: Date | null }) {
  if (access.nsfw && !user.isBot && !user.ageConfirmedAt) {
    throw new ApiError(403, 'FORBIDDEN', 'Bu kanal yaş sınırlı. Önce 18 yaşından büyük olduğunu onayla.');
  }
}

// Writing in a channel (send, edit, react, upload, typing): the permission bit plus the
// member-level gates (unaccepted rules, timeout) and the channel's archive.
export function assertCanWrite(access: ChannelAccess, bit: bigint, message: string) {
  assertNotArchived(access);
  // The gate first: a timed-out member should hear why, not just "no permission".
  if (access.block) throw access.block;
  requirePermission(access.permissions, bit, message);
}

// Server channels go to the members who can see them; DMs to each recipient's tabs.
export async function channelRooms(channel: { id: string; serverId: string | null; recipientIds: string[]; parentId?: string | null; nsfw?: boolean }) {
  if (!channel.serverId) return channel.recipientIds.map(userRoom);
  const authz = await getAuthz(channel.serverId);
  if (!authz) return [];
  const viewers = channelViewers(authz, channel.parentId ?? channel.id);
  if (!channel.nsfw) return viewers.map(userRoom);
  // Live content of an age-restricted channel reaches only those who may read it (assertAgeConfirmed).
  const confirmed = await prisma.user.findMany({
    where: { id: { in: viewers }, OR: [{ isBot: true }, { ageConfirmedAt: { not: null } }] },
    select: { id: true },
  });
  return confirmed.map((u) => userRoom(u.id));
}

// In a 1:1 DM, sending and calling need an accepted friendship and no block. Group DMs don't
// check pairs: leaving or being removed is how people part there.
export async function assertCanContact(access: ChannelAccess, userId: string, message: string) {
  if (access.type !== 'DM') return;
  const otherId = access.recipientIds.find((id) => id !== userId);
  if (otherId && (await isDeactivated(prisma, otherId))) throw new ApiError(403, 'FORBIDDEN', 'Bu hesap dondurulmuş.');
  if (!otherId || !(await canContact(prisma, userId, otherId))) throw new ApiError(403, 'FORBIDDEN', message);
}

export const threadSummarySelect = {
  id: true,
  name: true,
  parentId: true,
  starterMessageId: true,
  ownerId: true,
  archivedAt: true,
  lockedAt: true,
  _count: { select: { messages: true } },
  messages: { select: { createdAt: true }, orderBy: { id: 'desc' }, take: 1 },
} satisfies Prisma.ChannelSelect;

export function toThreadSummary(row: Prisma.ChannelGetPayload<{ select: typeof threadSummarySelect }>): ThreadSummary {
  if (!row.parentId) throw new Error(`thread ${row.id} without parent`);
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    starterMessageId: row.starterMessageId,
    ownerId: row.ownerId,
    messageCount: row._count.messages,
    lastMessageAt: row.messages[0]?.createdAt.toISOString() ?? null,
    archived: row.archivedAt !== null,
    locked: row.lockedAt !== null,
  };
}

// Thread changes go to everyone who can see the parent channel.
export async function emitThreadUpserted(threadId: string) {
  const row = await prisma.channel.findUnique({ where: { id: threadId }, select: { ...threadSummarySelect, serverId: true } });
  if (!row?.serverId || !row.parentId) return;
  io.to(await channelRooms({ id: row.parentId, serverId: row.serverId, recipientIds: [] })).emit('thread:upserted', {
    serverId: row.serverId,
    thread: toThreadSummary(row),
  });
}

export const joinedThreadSelect = { ...threadSummarySelect, serverId: true, parent: { select: { name: true } } } satisfies Prisma.ChannelSelect;

export function toJoinedThread(row: Prisma.ChannelGetPayload<{ select: typeof joinedThreadSelect }>, serverId: string): JoinedThread {
  if (!row.parent) throw new Error(`thread ${row.id} without parent`);
  return { ...toThreadSummary(row), serverId, parentName: row.parent.name };
}

// To the member's tabs: the thread they joined, for the sidebar list. Archived threads aren't listed.
export async function emitThreadJoined(threadId: string, userId: string) {
  const row = await prisma.channel.findUnique({ where: { id: threadId }, select: joinedThreadSelect });
  if (!row?.serverId || row.archivedAt) return;
  io.to(userRoom(userId)).emit('thread:joined', { thread: toJoinedThread(row, row.serverId) });
}

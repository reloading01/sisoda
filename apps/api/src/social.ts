import { DM_PREVIEW_LENGTH, isMinor, type DmChannel, type DmLastMessage, type FriendRequestPrivacy, type Relationship } from '@sisoda/shared';
import { publicUserSelect, toPublicUser } from './auth.ts';
import { prisma } from './db.ts';
import { fileUrl } from './files.ts';
import type { Prisma } from './generated/prisma/client.ts';
import { presenceInfos, presenceUserSelect } from './presence.ts';
import { io, userRoom } from './realtime.ts';

// Friendship rows store each pair once, smaller id first (enforced by a CHECK constraint).
export const orderedPair = (a: string, b: string) => (a < b ? { userAId: a, userBId: b } : { userAId: b, userBId: a });

// Serializes writes about one pair of users (friend requests, opening their DM).
export const lockPair = (tx: Prisma.TransactionClient, a: string, b: string) => {
  const { userAId, userBId } = orderedPair(a, b);
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userAId}:${userBId}`}, 0))`;
};

export async function isBlockedEitherWay(db: Prisma.TransactionClient, a: string, b: string) {
  const block = await db.block.findFirst({
    where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
    select: { blockerId: true },
  });
  return block !== null;
}

export async function areFriends(db: Prisma.TransactionClient, a: string, b: string) {
  const row = await db.friendship.findUnique({ where: { userAId_userBId: orderedPair(a, b) }, select: { status: true } });
  return row?.status === 'ACCEPTED';
}

export const isDeactivated = async (db: Prisma.TransactionClient, userId: string) =>
  (await db.user.count({ where: { id: userId, deactivatedAt: { not: null } } })) > 0;

// 1:1 DMs and calls need an accepted friendship, no block in either direction and nobody frozen.
export const canContact = async (db: Prisma.TransactionClient, a: string, b: string) =>
  (await areFriends(db, a, b)) && !(await isBlockedEitherWay(db, a, b)) && !(await isDeactivated(db, a)) && !(await isDeactivated(db, b));

// Group DMs don't check pairs, so a minor joins (or is joined by) only people they are friends with.
export async function minorsOnlyAmongFriends(db: Prisma.TransactionClient, memberIds: string[], joiningIds: string[]) {
  const all = [...new Set([...memberIds, ...joiningIds])];
  const minors = new Set(
    (await db.user.findMany({ where: { id: { in: all }, birthYear: { not: null } }, select: { id: true, birthYear: true } }))
      .filter((u) => isMinor(u.birthYear))
      .map((u) => u.id),
  );
  if (minors.size === 0) return true;
  for (const joining of joiningIds) {
    for (const other of all) {
      if (other === joining || (!minors.has(joining) && !minors.has(other))) continue;
      if (!(await areFriends(db, joining, other))) return false;
    }
  }
  return true;
}

// Users who are accepted friends of `friendId`.
export const friendOf = (friendId: string) =>
  ({
    OR: [
      { friendshipsA: { some: { userBId: friendId, status: 'ACCEPTED' } } },
      { friendshipsB: { some: { userAId: friendId, status: 'ACCEPTED' } } },
    ],
  }) satisfies Prisma.UserWhereInput;

const sharesServer = async (db: Prisma.TransactionClient, a: string, b: string) =>
  (await db.serverMember.count({ where: { userId: a, server: { members: { some: { userId: b } } } } })) > 0;

export async function acceptsFriendRequest(db: Prisma.TransactionClient, target: { id: string; friendRequestPrivacy: FriendRequestPrivacy }, senderId: string) {
  switch (target.friendRequestPrivacy) {
    case 'EVERYONE':
      return true;
    case 'NOBODY':
      return false;
    case 'SERVER_MEMBERS':
      return sharesServer(db, target.id, senderId);
    case 'FRIENDS_OF_FRIENDS':
      return (await db.user.count({ where: { AND: [friendOf(target.id), friendOf(senderId)] } })) > 0;
  }
}

const friendUserSelect = { ...publicUserSelect, ...presenceUserSelect } satisfies Prisma.UserSelect;
type FriendUser = Prisma.UserGetPayload<{ select: typeof friendUserSelect }>;

export async function relationshipFor(viewerId: string, otherId: string): Promise<Relationship | null> {
  const [friendship, block, other] = await Promise.all([
    prisma.friendship.findUnique({ where: { userAId_userBId: orderedPair(viewerId, otherId) } }),
    prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: viewerId, blockedId: otherId } } }),
    prisma.user.findUnique({ where: { id: otherId }, select: friendUserSelect }),
  ]);
  if (!other) return null;
  if (block) return { user: toPublicUser(other), type: 'BLOCKED', since: block.createdAt.toISOString(), presence: null, nickname: null, note: null };
  if (!friendship) return null;
  const note = await prisma.userNote.findUnique({ where: { authorId_targetId: { authorId: viewerId, targetId: otherId } }, select: { nickname: true } });
  return toRelationship(viewerId, friendship, other, (await presenceInfos([other])).get(other.id) ?? null, note?.nickname ?? null);
}

function toRelationship(
  viewerId: string,
  friendship: { requesterId: string; status: 'PENDING' | 'ACCEPTED'; createdAt: Date; acceptedAt: Date | null; note: string | null },
  other: FriendUser,
  presence: Relationship['presence'],
  nickname: string | null,
): Relationship {
  const type = friendship.status === 'ACCEPTED' ? 'FRIEND' : friendship.requesterId === viewerId ? 'OUTGOING' : 'INCOMING';
  return {
    user: toPublicUser(other),
    type,
    since: (friendship.acceptedAt ?? friendship.createdAt).toISOString(),
    presence: type === 'FRIEND' ? presence : null,
    nickname: type === 'FRIEND' ? nickname : null,
    note: type === 'FRIEND' ? null : friendship.note,
  };
}

export async function listRelationships(viewerId: string): Promise<Relationship[]> {
  const [friendships, blocks, nicknames] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [{ userAId: viewerId }, { userBId: viewerId }] },
      include: { userA: { select: friendUserSelect }, userB: { select: friendUserSelect } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.block.findMany({
      where: { blockerId: viewerId },
      include: { blocked: { select: publicUserSelect } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.userNote.findMany({ where: { authorId: viewerId, nickname: { not: null } }, select: { targetId: true, nickname: true } }),
  ]);
  const nicknameOf = new Map(nicknames.map((n) => [n.targetId, n.nickname]));
  const others = friendships.map((f) => (f.userAId === viewerId ? f.userB : f.userA));
  const presence = await presenceInfos(others.filter((_, i) => friendships[i]?.status === 'ACCEPTED'));
  return [
    ...friendships.map((f, i) => {
      const other = others[i] as FriendUser;
      return toRelationship(viewerId, f, other, presence.get(other.id) ?? null, nicknameOf.get(other.id) ?? null);
    }),
    ...blocks.map(
      (b): Relationship => ({
        user: toPublicUser(b.blocked),
        type: 'BLOCKED',
        since: b.createdAt.toISOString(),
        presence: null,
        nickname: null,
        note: null,
      }),
    ),
  ];
}

// Sends each viewer the current relationship with the other user, or "removed" when none is left.
export async function emitRelationships(...pairs: [viewerId: string, otherId: string][]) {
  for (const [viewerId, otherId] of pairs) {
    const relationship = await relationshipFor(viewerId, otherId);
    if (relationship) io.to(userRoom(viewerId)).emit('relationship:upserted', { relationship });
    else io.to(userRoom(viewerId)).emit('relationship:removed', { userId: otherId });
  }
}

// The 1:1 DM of two people, created on first use; null when they may not contact each other.
export function openDirectDm(userId: string, otherId: string) {
  return prisma.$transaction(async (tx) => {
    await lockPair(tx, userId, otherId);
    if (!(await canContact(tx, userId, otherId))) return null;
    const existing = await tx.channel.findFirst({
      where: { type: 'DM', AND: [{ recipients: { some: { userId } } }, { recipients: { some: { userId: otherId } } }] },
      select: { id: true },
    });
    if (existing) return { channelId: existing.id, created: false };
    const channel = await tx.channel.create({
      data: { type: 'DM', recipients: { createMany: { data: [{ userId }, { userId: otherId }] } } },
    });
    return { channelId: channel.id, created: true };
  });
}

export const dmInclude = {
  recipients: { include: { user: { select: publicUserSelect } }, orderBy: { joinedAt: 'asc' } },
} satisfies Prisma.ChannelInclude;
type DmRow = Prisma.ChannelGetPayload<{ include: typeof dmInclude }>;

const lastMessageSelect = {
  id: true,
  authorId: true,
  createdAt: true,
  content: true,
  forward: true,
  stickerName: true,
  systemType: true,
  poll: { select: { question: true } },
  attachments: { select: { isVoiceMessage: true }, take: 1 },
} satisfies Prisma.MessageSelect;
type LastMessageRow = Prisma.MessageGetPayload<{ select: typeof lastMessageSelect }>;

const toDmLastMessage = (m: LastMessageRow): DmLastMessage => ({
  id: m.id,
  authorId: m.authorId,
  createdAt: m.createdAt.toISOString(),
  content: (m.content || (m.forward as { content?: string } | null)?.content || m.poll?.question || '').slice(0, DM_PREVIEW_LENGTH),
  kind:
    m.systemType === 'CALL'
      ? 'call'
      : m.poll
        ? 'poll'
        : m.stickerName !== null
          ? 'sticker'
          : m.attachments[0]?.isVoiceMessage
            ? 'voice'
            : m.attachments.length > 0 && !m.content
              ? 'attachment'
              : 'text',
});

// Each conversation with its newest message, read in one query.
export async function toDmChannels(rows: DmRow[]): Promise<DmChannel[]> {
  const ids = rows.flatMap((row) => row.lastMessageId ?? []);
  const messages = ids.length ? await prisma.message.findMany({ where: { id: { in: ids } }, select: lastMessageSelect }) : [];
  const byId = new Map(messages.map((m) => [m.id, toDmLastMessage(m)]));
  return rows.map((row) => ({
    id: row.id,
    type: row.type === 'GROUP_DM' ? 'GROUP_DM' : 'DM',
    name: row.type === 'GROUP_DM' && row.name ? row.name : null,
    ownerId: row.type === 'GROUP_DM' ? row.ownerId : null,
    iconUrl: row.type === 'GROUP_DM' && row.iconKey ? fileUrl(row.iconKey) : null,
    recipients: row.recipients.map((r) => toPublicUser(r.user)),
    lastMessageId: row.lastMessageId,
    lastMessage: (row.lastMessageId && byId.get(row.lastMessageId)) || null,
  }));
}

export const toDmChannel = async (row: DmRow) => (await toDmChannels([row]))[0]!;

export async function emitDmUpserted(channelId: string) {
  const row = await prisma.channel.findUniqueOrThrow({ where: { id: channelId }, include: dmInclude });
  const channel = await toDmChannel(row);
  io.to(row.recipients.map((r) => userRoom(r.userId))).emit('dm:upserted', { channel });
  return channel;
}

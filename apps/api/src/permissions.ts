import {
  channelPermissions,
  Permission,
  serverPermissions,
  VERIFICATION_ACCOUNT_AGE_MINUTES,
  VERIFICATION_MEMBER_AGE_MINUTES,
  type ChannelOverwrite,
  type OnboardingConfig,
  type Role,
  type VerificationGate,
} from '@sisoda/shared';
import { prisma } from './db.ts';
import { ApiError } from './errors.ts';
import { fileUrl } from './files.ts';
import { mailEnabled } from './mail.ts';
import { io } from './realtime.ts';

interface OverwriteState {
  id: string;
  roleId: string | null;
  userId: string | null;
  allow: bigint;
  deny: bigint;
}

interface RoleState {
  id: string;
  name: string;
  color: string | null;
  position: number;
  permissions: bigint;
  hoist: boolean;
  mentionable: boolean;
  greeter: boolean;
  isDefault: boolean;
  botId: string | null;
  color2: string | null;
  iconKey: string | null;
  iconEmoji: string | null;
}

interface MemberState {
  roleIds: string[];
  timeoutUntil: Date | null;
  rulesAcceptedAt: Date | null;
  joinedAt: Date;
  accountCreatedAt: Date;
  emailVerified: boolean;
  isBot: boolean;
  onboardedAt: Date | null;
  onboardingOptionIds: string[];
}

// Everything needed to answer "what may this member do here" for one server, loaded in one go so
// both single checks and per-channel audiences (who may see an event) need no further queries.
export interface ServerAuthz {
  serverId: string;
  ownerId: string;
  rulesText: string | null;
  verificationLevel: number;
  // Null while onboarding is off.
  onboarding: OnboardingConfig | null;
  defaultRole: RoleState;
  roles: Map<string, RoleState>;
  members: Map<string, MemberState>;
  overwrites: Map<string, OverwriteState[]>;
  categoryOverwrites: Map<string, OverwriteState[]>;
  // Thread id -> parent channel id; threads have no overwrites of their own and use the parent's.
  threadParents: Map<string, string>;
  // Channel id -> its category's id, for channels inside a category.
  channelCategories: Map<string, string>;
}

// Changes invalidate explicitly, on every worker; the TTL only bounds staleness from anything missed.
const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { value: Promise<ServerAuthz | null>; expires: number }>();

// realtime.ts registers this for the other workers' invalidations: `io` may not exist yet while this
// module loads, since the two import each other.
export function forgetAuthz(serverId: string) {
  cache.delete(serverId);
}

export function invalidateAuthz(serverId: string) {
  forgetAuthz(serverId);
  io.serverSideEmit('authz:invalidate', serverId);
}

async function loadAuthz(serverId: string): Promise<ServerAuthz | null> {
  const [server, roles, members, memberRoles, overwrites, categoryOverwrites, channels] = await Promise.all([
    prisma.server.findUnique({
      where: { id: serverId },
      select: { ownerId: true, rulesText: true, verificationLevel: true, onboarding: true, onboardingEnabled: true },
    }),
    prisma.role.findMany({ where: { serverId } }),
    prisma.serverMember.findMany({
      where: { serverId },
      select: {
        userId: true,
        timeoutUntil: true,
        rulesAcceptedAt: true,
        joinedAt: true,
        onboardedAt: true,
        onboardingOptionIds: true,
        user: { select: { createdAt: true, emailVerifiedAt: true, isBot: true } },
      },
    }),
    prisma.memberRole.findMany({ where: { serverId }, select: { userId: true, roleId: true } }),
    prisma.channelPermissionOverwrite.findMany({ where: { channel: { serverId } } }),
    prisma.categoryPermissionOverwrite.findMany({ where: { category: { serverId } } }),
    prisma.channel.findMany({ where: { serverId }, select: { id: true, parentId: true, categoryId: true } }),
  ]);
  const defaultRole = roles.find((r) => r.isDefault);
  if (!server || !defaultRole) return null;

  const memberMap = new Map<string, MemberState>(
    members.map((m) => [
      m.userId,
      {
        roleIds: [],
        timeoutUntil: m.timeoutUntil,
        rulesAcceptedAt: m.rulesAcceptedAt,
        joinedAt: m.joinedAt,
        accountCreatedAt: m.user.createdAt,
        emailVerified: !mailEnabled || m.user.emailVerifiedAt !== null,
        isBot: m.user.isBot,
        onboardedAt: m.onboardedAt,
        onboardingOptionIds: m.onboardingOptionIds,
      },
    ]),
  );
  for (const { userId, roleId } of memberRoles) memberMap.get(userId)?.roleIds.push(roleId);
  const overwriteMap = new Map<string, OverwriteState[]>();
  for (const o of overwrites) overwriteMap.set(o.channelId, [...(overwriteMap.get(o.channelId) ?? []), o]);
  const categoryOverwriteMap = new Map<string, OverwriteState[]>();
  for (const o of categoryOverwrites) {
    categoryOverwriteMap.set(o.categoryId, [...(categoryOverwriteMap.get(o.categoryId) ?? []), o]);
  }

  return {
    serverId,
    ownerId: server.ownerId,
    rulesText: server.rulesText,
    verificationLevel: server.verificationLevel,
    onboarding: server.onboardingEnabled ? (server.onboarding as unknown as OnboardingConfig) : null,
    defaultRole,
    roles: new Map(roles.map((r) => [r.id, r])),
    members: memberMap,
    overwrites: overwriteMap,
    categoryOverwrites: categoryOverwriteMap,
    threadParents: new Map(channels.flatMap((c) => (c.parentId ? [[c.id, c.parentId] as const] : []))),
    channelCategories: new Map(channels.flatMap((c) => (c.categoryId ? [[c.id, c.categoryId] as const] : []))),
  };
}

export function getAuthz(serverId: string) {
  const cached = cache.get(serverId);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = loadAuthz(serverId);
  cache.set(serverId, { value, expires: Date.now() + CACHE_TTL_MS });
  // A failed load must not stay cached.
  value.catch(() => cache.delete(serverId));
  return value;
}

const TIMEOUT_PERMISSIONS = Permission.VIEW_CHANNEL | Permission.CONNECT;

function overwriteSet(authz: ServerAuthz, member: MemberState, userId: string, overwrites: OverwriteState[]) {
  return {
    defaultRole: overwrites.find((o) => o.roleId === authz.defaultRole.id) ?? null,
    roles: overwrites.filter((o) => o.roleId !== null && member.roleIds.includes(o.roleId)),
    member: overwrites.find((o) => o.userId === userId) ?? null,
  };
}

type Scope = { channelId: string } | { categoryId: string };

// 0n for non-members. In a channel, its category's overwrites apply and then the channel's own
// (shared algorithm); a thread uses its parent channel's. In a category, only the category's apply.
export function permissionsIn(authz: ServerAuthz, userId: string, scope?: string | Scope): bigint {
  const member = authz.members.get(userId);
  if (!member) return 0n;
  const roles = member.roleIds.flatMap((id) => authz.roles.get(id) ?? []);
  const base = serverPermissions({
    isOwner: authz.ownerId === userId,
    defaultRolePermissions: authz.defaultRole.permissions,
    rolePermissions: roles.map((r) => r.permissions),
  });
  // A timed-out member keeps only what reading and listening need, moderation powers included.
  const timedOut = isTimedOut(member) && !can(base, Permission.ADMINISTRATOR);
  if (scope === undefined) return timedOut ? base & TIMEOUT_PERMISSIONS : base;
  const target = typeof scope === 'string' ? { channelId: scope } : scope;
  let layers: OverwriteState[][];
  if ('categoryId' in target) {
    layers = [authz.categoryOverwrites.get(target.categoryId) ?? []];
  } else {
    const channelId = authz.threadParents.get(target.channelId) ?? target.channelId;
    const categoryId = authz.channelCategories.get(channelId);
    layers = [categoryId ? (authz.categoryOverwrites.get(categoryId) ?? []) : [], authz.overwrites.get(channelId) ?? []];
  }
  const perms = channelPermissions(
    base,
    layers.map((overwrites) => overwriteSet(authz, member, userId, overwrites)),
  );
  return timedOut ? perms & TIMEOUT_PERMISSIONS : perms;
}

export const can = (perms: bigint, bit: bigint) => (perms & bit) === bit;

// Discord's "private channel": a member with no roles could not see it.
export function hiddenFromEveryone(authz: ServerAuthz, channelId: string) {
  const categoryId = authz.channelCategories.get(channelId);
  const layers = [categoryId ? (authz.categoryOverwrites.get(categoryId) ?? []) : [], authz.overwrites.get(channelId) ?? []];
  const perms = channelPermissions(
    authz.defaultRole.permissions,
    layers.map((overwrites) => ({
      defaultRole: overwrites.find((o) => o.roleId === authz.defaultRole.id) ?? null,
      roles: [],
      member: null,
    })),
  );
  return !can(perms, Permission.VIEW_CHANNEL);
}

export function requirePermission(perms: bigint, bit: bigint, message = 'Bunu yapma iznin yok.') {
  if (!can(perms, bit)) throw new ApiError(403, 'FORBIDDEN', message);
}

// Owner sits above every role; everyone else is as high as their highest role.
export function highestPosition(authz: ServerAuthz, userId: string) {
  if (authz.ownerId === userId) return Number.POSITIVE_INFINITY;
  const member = authz.members.get(userId);
  return Math.max(0, ...(member?.roleIds ?? []).map((id) => authz.roles.get(id)?.position ?? 0));
}

// Kick, ban, timeout and voice moderation only reach members strictly below the actor; never the owner.
export function assertCanActOn(authz: ServerAuthz, actorId: string, targetId: string) {
  if (actorId === targetId) throw new ApiError(400, 'VALIDATION', 'Bunu kendine uygulayamazsın.');
  if (targetId === authz.ownerId) throw new ApiError(403, 'FORBIDDEN', 'Sunucu sahibine bu işlem uygulanamaz.');
  if (highestPosition(authz, targetId) >= highestPosition(authz, actorId)) {
    throw new ApiError(403, 'FORBIDDEN', 'Bu kişinin rolü seninkinden aşağıda değil.');
  }
}

export function assertRoleBelow(authz: ServerAuthz, actorId: string, role: { position: number }) {
  if (role.position >= highestPosition(authz, actorId)) {
    throw new ApiError(403, 'FORBIDDEN', 'Yalnızca kendi en yüksek rolünün altındaki rolleri yönetebilirsin.');
  }
}

export const isTimedOut = (member: MemberState | undefined) => !!member?.timeoutUntil && member.timeoutUntil > new Date();

export const isAdministrator = (authz: ServerAuthz, userId: string) => can(permissionsIn(authz, userId), Permission.ADMINISTRATOR);

// While the server has rules the member hasn't accepted, they can read but not take part. Bots can't accept rules.
export const rulesPending = (authz: ServerAuthz, userId: string) => {
  const member = authz.members.get(userId);
  return !!authz.rulesText && !member?.rulesAcceptedAt && !member?.isBot && !isAdministrator(authz, userId);
};

export const rulesNotAccepted = () => new ApiError(403, 'FORBIDDEN', 'Önce sunucu kurallarını kabul etmelisin.');

// Members who joined after onboarding was turned on answer its questions before taking part.
export const onboardingPending = (authz: ServerAuthz, userId: string) => {
  const member = authz.members.get(userId);
  return !!authz.onboarding && !!member && !member.onboardedAt && !member.isBot && !isAdministrator(authz, userId);
};

const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60_000);

// What the verification level still asks of a member; members with any role, bots and administrators are exempt.
export function verificationGate(authz: ServerAuthz, userId: string, now = new Date()): VerificationGate | null {
  const member = authz.members.get(userId);
  if (!member || authz.verificationLevel === 0 || member.isBot || member.roleIds.length > 0 || isAdministrator(authz, userId)) return null;
  if (!member.emailVerified) return { reason: 'EMAIL', until: null };
  const accountReady = addMinutes(member.accountCreatedAt, VERIFICATION_ACCOUNT_AGE_MINUTES);
  if (authz.verificationLevel >= 2 && accountReady > now) return { reason: 'ACCOUNT_AGE', until: accountReady.toISOString() };
  const memberReady = addMinutes(member.joinedAt, VERIFICATION_MEMBER_AGE_MINUTES);
  if (authz.verificationLevel >= 3 && memberReady > now) return { reason: 'MEMBER_AGE', until: memberReady.toISOString() };
  return null;
}

const verificationMessages = {
  EMAIL: 'Bu sunucuda yazmak için e-posta adresini doğrulaman gerekiyor.',
  ACCOUNT_AGE: `Bu sunucuda yazmak için hesabının en az ${VERIFICATION_ACCOUNT_AGE_MINUTES} dakikalık olması gerekiyor.`,
  MEMBER_AGE: `Bu sunucuda yazmak için en az ${VERIFICATION_MEMBER_AGE_MINUTES} dakikadır üye olman gerekiyor.`,
};
const verificationError = (gate: VerificationGate) => new ApiError(403, 'FORBIDDEN', verificationMessages[gate.reason]);

// Unaccepted rules, unanswered onboarding, the verification level or a timeout keep a member
// read-only. Owner and administrators are exempt.
export function participationBlock(authz: ServerAuthz, userId: string): ApiError | null {
  if (isAdministrator(authz, userId)) return null;
  const member = authz.members.get(userId);
  if (rulesPending(authz, userId)) return rulesNotAccepted();
  if (onboardingPending(authz, userId)) return new ApiError(403, 'FORBIDDEN', 'Önce karşılama sorularını yanıtlamalısın.');
  const gate = verificationGate(authz, userId);
  if (gate) return verificationError(gate);
  if (member && isTimedOut(member)) {
    const until = member.timeoutUntil?.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' });
    return new ApiError(403, 'FORBIDDEN', `Zaman aşımındasın; ${until} saatine kadar yazamaz ve konuşamazsın.`);
  }
  return null;
}

// Members who can see a channel: the audience for its messages, typing, reactions and voice state.
export function channelViewers(authz: ServerAuthz, channelId: string) {
  return [...authz.members.keys()].filter((userId) => can(permissionsIn(authz, userId, channelId), Permission.VIEW_CHANNEL));
}

// Loads the server for a member: 404 for non-members so server ids can't be probed.
export async function requireMember(serverId: string, userId: string) {
  const authz = await getAuthz(serverId);
  if (!authz || !authz.members.has(userId)) throw new ApiError(404, 'NOT_FOUND', 'Sunucu bulunamadı.');
  return { authz, permissions: permissionsIn(authz, userId) };
}

export const toRole = (role: RoleState): Role => ({
  id: role.id,
  name: role.name,
  color: role.color,
  position: role.position,
  permissions: role.permissions.toString(),
  hoist: role.hoist,
  mentionable: role.mentionable,
  greeter: role.greeter,
  isDefault: role.isDefault,
  botId: role.botId,
  color2: role.color ? role.color2 : null,
  iconUrl: role.iconKey ? fileUrl(role.iconKey) : null,
  iconEmoji: role.iconEmoji,
});

export const sortedRoles = (authz: ServerAuthz) => [...authz.roles.values()].sort((a, b) => b.position - a.position).map(toRole);

export const toOverwrite = (o: OverwriteState): ChannelOverwrite => ({
  id: o.id,
  roleId: o.roleId,
  userId: o.userId,
  allow: o.allow.toString(),
  deny: o.deny.toString(),
});

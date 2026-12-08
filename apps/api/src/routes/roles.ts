import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  CHANNEL_PERMISSIONS,
  createRoleSchema,
  overwriteSchema,
  Permission,
  reorderRolesSchema,
  ROLE_ICON_MAX_BYTES,
  updateRoleSchema,
  type OverwritesResponse,
  type RoleResponse,
  type RolesResponse,
} from '@sisoda/shared';
import { requireUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { loadChannelAccess } from '../channels.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import {
  assertCanActOn,
  assertRoleBelow,
  can,
  getAuthz,
  highestPosition,
  invalidateAuthz,
  permissionsIn,
  requireMember,
  requirePermission,
  sortedRoles,
  toOverwrite,
  toRole,
  type ServerAuthz,
} from '../permissions.ts';
import { io, serverRoom } from '../realtime.ts';
import { refreshServerVoice, refreshVoicePermissions } from '../voice.ts';
import { deleteFiles, putFile } from '../files.ts';
import { readUpload, toEmojiWebp } from '../uploads.ts';
import { emitMemberUpdated, lockServer, permissionsChanged, publishLayout } from './servers.ts';

const MAX_ROLES = 250;
const botRoleLocked = () => new ApiError(400, 'VALIDATION', 'Bu rol bir bota ait; bot sunucudan çıkınca kendiliğinden silinir.');

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const roleParams = z.object({ serverId: id, roleId: id });
const memberRoleParams = z.object({ serverId: id, userId: id, roleId: id });
const channelParams = z.object({ channelId: id });
const categoryParams = z.object({ categoryId: id });
const overwriteIdParams = z.object({ overwriteId: id });

type OverwriteScope = 'channel' | 'category';

const NO_MANAGE_TARGET: Record<OverwriteScope, string> = {
  channel: 'Bu kanalı yönetme iznin yok.',
  category: 'Bu kategoriyi yönetme iznin yok.',
};

type OverwriteSubject = { roleId: string } | { userId: string };
type OverwriteBits = { allow: bigint; deny: bigint };

// The two overwrite tables differ only in the column naming what they belong to.
const overwriteStores = {
  channel: {
    find: (channelId: string, subject: OverwriteSubject) =>
      prisma.channelPermissionOverwrite.findFirst({ where: { channelId, ...subject } }),
    create: (channelId: string, data: OverwriteSubject & OverwriteBits) =>
      prisma.channelPermissionOverwrite.create({ data: { channelId, ...data } }),
    update: (id: string, data: OverwriteBits) => prisma.channelPermissionOverwrite.update({ where: { id }, data }),
    remove: (id: string) => prisma.channelPermissionOverwrite.delete({ where: { id } }),
  },
  category: {
    find: (categoryId: string, subject: OverwriteSubject) =>
      prisma.categoryPermissionOverwrite.findFirst({ where: { categoryId, ...subject } }),
    create: (categoryId: string, data: OverwriteSubject & OverwriteBits) =>
      prisma.categoryPermissionOverwrite.create({ data: { categoryId, ...data } }),
    update: (id: string, data: OverwriteBits) => prisma.categoryPermissionOverwrite.update({ where: { id }, data }),
    remove: (id: string) => prisma.categoryPermissionOverwrite.delete({ where: { id } }),
  },
};

const NO_MANAGE_ROLES = 'Rolleri yönetme iznin yok.';

export const parseBits = (value: string, allowed: bigint, field: string) => {
  const bits = BigInt(value);
  if ((bits & ~allowed) !== 0n) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: 'Geçersiz izin değeri.' });
  }
  return bits;
};

// Nobody hands out permissions they don't have themselves (owner and administrators have all).
export function assertGrantable(actorPerms: bigint, bits: bigint) {
  if ((bits & ~actorPerms) !== 0n) throw new ApiError(403, 'FORBIDDEN', 'Sahip olmadığın izinleri veremezsin.');
}

async function requireRoleManager(serverId: string, userId: string) {
  const { authz, permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_ROLES, NO_MANAGE_ROLES);
  return { authz, permissions };
}

function findRole(authz: ServerAuthz, roleId: string) {
  const role = authz.roles.get(roleId);
  if (!role) throw new ApiError(404, 'NOT_FOUND', 'Rol bulunamadı.');
  return role;
}

// New roles start just above the default role, so they are below whoever created them.
export async function createRole(tx: Prisma.TransactionClient, data: Omit<Prisma.RoleUncheckedCreateInput, 'position'>) {
  await lockServer(tx, data.serverId);
  if ((await tx.role.count({ where: { serverId: data.serverId } })) >= MAX_ROLES) {
    throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${MAX_ROLES} rol olabilir.`);
  }
  await tx.role.updateMany({ where: { serverId: data.serverId, isDefault: false }, data: { position: { increment: 1 } } });
  return tx.role.create({ data: { ...data, position: 1 } });
}

// Roles changed: everyone refetches the list; when what members may do changed, the detail too.
export async function emitRolesChanged(serverId: string, permissionsChanged: boolean, log: FastifyBaseLogger) {
  invalidateAuthz(serverId);
  const authz = await getAuthz(serverId);
  if (!authz) return;
  io.to(serverRoom(serverId)).emit('server:roles', { serverId, roles: sortedRoles(authz) });
  if (permissionsChanged) {
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    await publishLayout(serverId);
    await refreshServerVoice(serverId, log);
  }
}

export async function roleRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/roles', async (request): Promise<RolesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    return { roles: sortedRoles(authz) };
  });

  app.post('/api/servers/:serverId/roles', async (request, reply): Promise<RoleResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { permissions } = await requireRoleManager(serverId, user.id);
    const input = parse(createRoleSchema, request.body);
    const bits = input.permissions === undefined ? 0n : parseBits(input.permissions, ALL_PERMISSIONS, 'permissions');
    assertGrantable(permissions, bits);
    const role = await prisma.$transaction((tx) =>
      createRole(tx, {
        serverId,
        name: input.name,
        color: input.color ?? null,
        color2: input.color ? (input.color2 ?? null) : null,
        iconEmoji: input.iconEmoji ?? null,
        hoist: input.hoist ?? false,
        mentionable: input.mentionable ?? false,
        greeter: input.greeter ?? false,
        permissions: bits,
      }),
    );
    await audit(serverId, user.id, 'ROLE_CREATE', role.id, { name: role.name, permissions: role.permissions.toString() });
    await emitRolesChanged(serverId, false, request.log);
    reply.status(201);
    return { role: toRole(role) };
  });

  app.patch('/api/servers/:serverId/roles/:roleId', async (request): Promise<RoleResponse> => {
    const user = await requireUser(request);
    const { serverId, roleId } = parse(roleParams, request.params);
    const { authz, permissions } = await requireRoleManager(serverId, user.id);
    const role = findRole(authz, roleId);
    assertRoleBelow(authz, user.id, role);
    const input = parse(updateRoleSchema, request.body);
    const looks = [input.name, input.color, input.color2, input.iconEmoji, input.hoist, input.mentionable, input.greeter];
    if (role.isDefault && looks.some((value) => value !== undefined)) {
      throw new ApiError(400, 'VALIDATION', 'Varsayılan rolün yalnızca izinleri değiştirilebilir.');
    }
    const bits = input.permissions === undefined ? undefined : parseBits(input.permissions, ALL_PERMISSIONS, 'permissions');
    if (bits !== undefined) assertGrantable(permissions, bits & ~role.permissions);
    const updated = await prisma.role.update({
      where: { id: roleId },
      data: {
        name: input.name,
        color: input.color,
        // Taking the color away takes the gradient with it.
        color2: input.color === null ? null : input.color2,
        iconEmoji: input.iconEmoji,
        hoist: input.hoist,
        mentionable: input.mentionable,
        greeter: input.greeter,
        permissions: bits,
      },
    });
    await audit(serverId, user.id, 'ROLE_UPDATE', roleId, {
      before: { name: role.name, color: role.color, color2: role.color2, iconEmoji: role.iconEmoji, hoist: role.hoist, mentionable: role.mentionable, greeter: role.greeter, permissions: role.permissions.toString() },
      after: { name: updated.name, color: updated.color, color2: updated.color2, iconEmoji: updated.iconEmoji, hoist: updated.hoist, mentionable: updated.mentionable, greeter: updated.greeter, permissions: updated.permissions.toString() },
    });
    await emitRolesChanged(serverId, bits !== undefined && bits !== role.permissions, request.log);
    return { role: toRole(updated) };
  });

  app.delete('/api/servers/:serverId/roles/:roleId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, roleId } = parse(roleParams, request.params);
    const { authz } = await requireRoleManager(serverId, user.id);
    const role = findRole(authz, roleId);
    if (role.isDefault) throw new ApiError(400, 'VALIDATION', 'Varsayılan rol silinemez.');
    if (role.botId) throw botRoleLocked();
    assertRoleBelow(authz, user.id, role);
    // Positions stay 1..n without gaps, which the reorder check relies on.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM servers WHERE id = ${serverId}::uuid FOR UPDATE`;
      await tx.role.delete({ where: { id: roleId } });
      await tx.role.updateMany({ where: { serverId, position: { gt: role.position } }, data: { position: { decrement: 1 } } });
    });
    if (role.iconKey) await deleteFiles([role.iconKey], request.log);
    await audit(serverId, user.id, 'ROLE_DELETE', roleId, { name: role.name });
    await emitRolesChanged(serverId, true, request.log);
    return reply.status(204).send();
  });

  app.put(
    '/api/servers/:serverId/roles/:roleId/icon',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (request): Promise<RoleResponse> => {
      const user = await requireUser(request);
      const { serverId, roleId } = parse(roleParams, request.params);
      const { authz } = await requireRoleManager(serverId, user.id);
      const role = findRole(authz, roleId);
      if (role.isDefault) throw new ApiError(400, 'VALIDATION', 'Varsayılan rolün yalnızca izinleri değiştirilebilir.');
      assertRoleBelow(authz, user.id, role);
      const upload = await readUpload(request, 'icon', ROLE_ICON_MAX_BYTES);
      const key = `role-icons/${randomUUID()}.webp`;
      await putFile(key, (await toEmojiWebp(upload.buffer)).buffer, 'image/webp');
      const updated = await prisma.role.update({ where: { id: roleId }, data: { iconKey: key } }).catch(async (error: unknown) => {
        await deleteFiles([key], request.log);
        throw error;
      });
      if (role.iconKey) await deleteFiles([role.iconKey], request.log);
      await audit(serverId, user.id, 'ROLE_UPDATE', roleId, { name: role.name, icon: 'changed' });
      await emitRolesChanged(serverId, false, request.log);
      return { role: toRole(updated) };
    },
  );

  app.delete('/api/servers/:serverId/roles/:roleId/icon', async (request): Promise<RoleResponse> => {
    const user = await requireUser(request);
    const { serverId, roleId } = parse(roleParams, request.params);
    const { authz } = await requireRoleManager(serverId, user.id);
    const role = findRole(authz, roleId);
    assertRoleBelow(authz, user.id, role);
    const updated = await prisma.role.update({ where: { id: roleId }, data: { iconKey: null } });
    if (role.iconKey) {
      await deleteFiles([role.iconKey], request.log);
      await audit(serverId, user.id, 'ROLE_UPDATE', roleId, { name: role.name, icon: 'removed' });
    }
    await emitRolesChanged(serverId, false, request.log);
    return { role: toRole(updated) };
  });

  // Lowest first. Roles at or above the actor's own highest role must keep their place.
  app.put('/api/servers/:serverId/roles/order', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireRoleManager(serverId, user.id);
    const { roleIds } = parse(reorderRolesSchema, request.body);
    const current = [...authz.roles.values()].filter((r) => !r.isDefault);
    if (roleIds.length !== current.length || new Set(roleIds).size !== roleIds.length || !roleIds.every((rid) => authz.roles.get(rid) && !authz.roles.get(rid)?.isDefault)) {
      throw new ApiError(409, 'CONFLICT', 'Rol listesi değişmiş, sayfayı yenileyip tekrar dene.');
    }
    const actorTop = highestPosition(authz, user.id);
    for (const [index, roleId] of roleIds.entries()) {
      const role = findRole(authz, roleId);
      const moved = role.position !== index + 1;
      if (moved && (role.position >= actorTop || index + 1 >= actorTop)) {
        throw new ApiError(403, 'FORBIDDEN', 'Yalnızca kendi en yüksek rolünün altındaki rolleri taşıyabilirsin.');
      }
    }
    await prisma.$transaction(
      roleIds.flatMap((roleId, index) =>
        authz.roles.get(roleId)?.position === index + 1 ? [] : [prisma.role.update({ where: { id: roleId }, data: { position: index + 1 } })],
      ),
    );
    await audit(serverId, user.id, 'ROLE_UPDATE', null, { order: roleIds.map((rid) => authz.roles.get(rid)?.name ?? rid) });
    await emitRolesChanged(serverId, true, request.log);
    return reply.status(204).send();
  });

  async function changeMemberRole(request: Parameters<typeof requireUser>[0], add: boolean) {
    const user = await requireUser(request);
    const { serverId, userId, roleId } = parse(memberRoleParams, request.params);
    const { authz } = await requireRoleManager(serverId, user.id);
    const role = findRole(authz, roleId);
    if (role.isDefault) throw new ApiError(400, 'VALIDATION', 'Varsayılan rol herkeste vardır.');
    if (role.botId) throw botRoleLocked();
    assertRoleBelow(authz, user.id, role);
    if (!authz.members.has(userId)) throw new ApiError(404, 'NOT_FOUND', 'Üye bulunamadı.');
    if (userId === authz.ownerId && user.id !== authz.ownerId) {
      throw new ApiError(403, 'FORBIDDEN', 'Sunucu sahibine bu işlem uygulanamaz.');
    }
    const { count } = add
      ? await prisma.memberRole.createMany({ data: { serverId, userId, roleId }, skipDuplicates: true })
      : await prisma.memberRole.deleteMany({ where: { serverId, userId, roleId } });
    if (count === 0) return;
    await audit(serverId, user.id, add ? 'MEMBER_ROLE_ADD' : 'MEMBER_ROLE_REMOVE', userId, { roleId, roleName: role.name });
    invalidateAuthz(serverId);
    await emitMemberUpdated(serverId, userId);
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    await publishLayout(serverId);
    await refreshVoicePermissions(serverId, userId, request.log);
  }

  app.put('/api/servers/:serverId/members/:userId/roles/:roleId', async (request, reply) => {
    await changeMemberRole(request, true);
    return reply.status(204).send();
  });

  app.delete('/api/servers/:serverId/members/:userId/roles/:roleId', async (request, reply) => {
    await changeMemberRole(request, false);
    return reply.status(204).send();
  });

  // Overwrites of a server channel or a category; editing them needs MANAGE_CHANNELS there and MANAGE_ROLES.
  async function loadOverwriteManager(request: Parameters<typeof requireUser>[0], scope: OverwriteScope, forWrite: boolean) {
    const user = await requireUser(request);
    let target: { id: string; serverId: string; authz: ServerAuthz; perms: bigint };
    if (scope === 'channel') {
      const { channelId } = parse(channelParams, request.params);
      const channel = await loadChannelAccess(channelId, user.id);
      if (!channel.serverId || !channel.authz) throw new ApiError(400, 'VALIDATION', 'Özel mesajlarda izin ayarı yok.');
      if (channel.type === 'THREAD') throw new ApiError(400, 'VALIDATION', 'Konular üst kanalın izinlerini kullanır.');
      target = { id: channelId, serverId: channel.serverId, authz: channel.authz, perms: channel.permissions };
    } else {
      const { categoryId } = parse(categoryParams, request.params);
      const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { serverId: true } });
      if (!category) throw new ApiError(404, 'NOT_FOUND', 'Kategori bulunamadı.');
      const { authz } = await requireMember(category.serverId, user.id);
      target = { id: categoryId, serverId: category.serverId, authz, perms: permissionsIn(authz, user.id, { categoryId }) };
    }
    const serverPerms = permissionsIn(target.authz, user.id);
    if (forWrite) {
      requirePermission(target.perms, Permission.MANAGE_CHANNELS, NO_MANAGE_TARGET[scope]);
      requirePermission(serverPerms, Permission.MANAGE_ROLES, NO_MANAGE_ROLES);
    } else if (!can(target.perms, Permission.MANAGE_CHANNELS) && !can(serverPerms, Permission.MANAGE_ROLES)) {
      throw new ApiError(403, 'FORBIDDEN', 'Bu izinleri görme iznin yok.');
    }
    return { user, ...target };
  }

  const overwritesOf = (authz: ServerAuthz, scope: OverwriteScope, id: string) =>
    (scope === 'channel' ? authz.overwrites : authz.categoryOverwrites).get(id) ?? [];

  for (const scope of ['channel', 'category'] as const) {
    const base = scope === 'channel' ? '/api/channels/:channelId/overwrites' : '/api/categories/:categoryId/overwrites';
    const store = overwriteStores[scope];

    app.get(base, async (request): Promise<OverwritesResponse> => {
      const { id, authz, perms } = await loadOverwriteManager(request, scope, false);
      return { overwrites: overwritesOf(authz, scope, id).map(toOverwrite), permissions: perms.toString() };
    });

    app.put(base, async (request) => {
      const { user, id, serverId, authz, perms } = await loadOverwriteManager(request, scope, true);
      const input = parse(overwriteSchema, request.body);
      const allow = parseBits(input.allow, CHANNEL_PERMISSIONS, 'allow');
      const deny = parseBits(input.deny, CHANNEL_PERMISSIONS, 'deny');
      if ((allow & deny) !== 0n) throw new ApiError(400, 'VALIDATION', 'Bir izin aynı anda hem verilip hem engellenemez.');
      let targetName: string;
      if (input.roleId) {
        const role = findRole(authz, input.roleId);
        assertRoleBelow(authz, user.id, role);
        targetName = role.name;
      } else {
        const target = input.userId ? await prisma.user.findUnique({ where: { id: input.userId }, select: { username: true } }) : null;
        if (!input.userId || !target || !authz.members.has(input.userId)) throw new ApiError(404, 'NOT_FOUND', 'Üye bulunamadı.');
        assertCanActOn(authz, user.id, input.userId);
        targetName = target.username;
      }
      const subject = input.roleId ? { roleId: input.roleId } : { userId: input.userId! };
      const existing = await store.find(id, subject);
      // Only bits that actually change must be ones the actor holds, like role edits.
      assertGrantable(perms, (allow ^ (existing?.allow ?? 0n)) | (deny ^ (existing?.deny ?? 0n)));
      const overwrite = existing ? await store.update(existing.id, { allow, deny }) : await store.create(id, { ...subject, allow, deny });
      await audit(serverId, user.id, scope === 'channel' ? 'CHANNEL_OVERWRITE_UPDATE' : 'CATEGORY_OVERWRITE_UPDATE', id, {
        target: targetName,
        roleId: overwrite.roleId,
        userId: overwrite.userId,
        before: existing ? { allow: existing.allow.toString(), deny: existing.deny.toString() } : null,
        after: { allow: allow.toString(), deny: deny.toString() },
      });
      await permissionsChanged(serverId, request.log);
      return { overwrite: toOverwrite(overwrite) };
    });

    app.delete(`${base}/:overwriteId`, async (request, reply) => {
      const { user, id, serverId, authz, perms } = await loadOverwriteManager(request, scope, true);
      const { overwriteId } = parse(overwriteIdParams, request.params);
      const overwrite = overwritesOf(authz, scope, id).find((o) => o.id === overwriteId);
      if (!overwrite) throw new ApiError(404, 'NOT_FOUND', 'İzin ayarı bulunamadı.');
      if (overwrite.roleId) assertRoleBelow(authz, user.id, findRole(authz, overwrite.roleId));
      if (overwrite.userId) assertCanActOn(authz, user.id, overwrite.userId);
      assertGrantable(perms, overwrite.allow | overwrite.deny);
      await store.remove(overwriteId);
      await audit(serverId, user.id, scope === 'channel' ? 'CHANNEL_OVERWRITE_DELETE' : 'CATEGORY_OVERWRITE_DELETE', id, {
        roleId: overwrite.roleId,
        userId: overwrite.userId,
        allow: overwrite.allow.toString(),
        deny: overwrite.deny.toString(),
      });
      await permissionsChanged(serverId, request.log);
      return reply.status(204).send();
    });
  }
}

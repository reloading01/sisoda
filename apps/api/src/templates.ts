import {
  ALL_PERMISSIONS,
  CHANNEL_PERMISSIONS,
  type ChannelType,
  type TemplateAutoModRule,
  type TemplateChannel,
  type TemplateOutline,
  type TemplateOverwrite,
  type TemplateSnapshot,
} from '@sisoda/shared';
import { toAutoModRule } from './automod.ts';
import { prisma } from './db.ts';
import type { Prisma } from './generated/prisma/client.ts';

type OverwriteRow = { roleId: string | null; allow: bigint; deny: bigint };

// Structure only: messages, members, user overwrites, emojis, webhooks, bots and invites stay behind.
export async function takeSnapshot(serverId: string): Promise<TemplateSnapshot> {
  const [server, roles, categories, channels, rules] = await Promise.all([
    prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { rulesText: true } }),
    prisma.role.findMany({ where: { serverId, botId: null }, orderBy: [{ isDefault: 'desc' }, { position: 'asc' }] }),
    prisma.category.findMany({ where: { serverId }, include: { overwrites: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }] }),
    prisma.channel.findMany({
      where: { serverId, type: { notIn: ['DM', 'GROUP_DM', 'THREAD'] } },
      include: { overwrites: true },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    }),
    prisma.autoModRule.findMany({ where: { serverId }, orderBy: { createdAt: 'asc' } }),
  ]);
  const roleIndex = new Map(roles.map((role, index) => [role.id, index]));
  const overwrites = (rows: OverwriteRow[]): TemplateOverwrite[] =>
    rows.flatMap((row) => {
      const role = row.roleId === null ? undefined : roleIndex.get(row.roleId);
      return role === undefined ? [] : [{ role, allow: row.allow.toString(), deny: row.deny.toString() }];
    });
  const toChannel = (row: (typeof channels)[number]): TemplateChannel => ({
    name: row.name,
    type: row.type as ChannelType,
    topic: row.topic,
    slowModeSeconds: row.slowModeSeconds,
    userLimit: row.userLimit,
    overwrites: overwrites(row.overwrites),
  });
  const top = channels.filter((c) => c.categoryId === null);
  const grouped = categories.map((category) => ({ category, channels: channels.filter((c) => c.categoryId === category.id) }));
  const channelIndex = new Map([...top, ...grouped.flatMap((g) => g.channels)].map((c, index) => [c.id, index]));
  const indexes = (ids: string[], map: Map<string, number>) => ids.flatMap((id) => (map.has(id) ? [map.get(id) as number] : []));

  return {
    roles: roles.map((role) => ({ name: role.name, color: role.color, permissions: role.permissions.toString(), hoist: role.hoist })),
    channels: top.map(toChannel),
    categories: grouped.map(({ category, channels: list }) => ({
      name: category.name,
      overwrites: overwrites(category.overwrites),
      channels: list.map(toChannel),
    })),
    rulesText: server.rulesText,
    automodRules: rules.map((row): TemplateAutoModRule => {
      const { name, type, enabled, config, actions, exemptRoleIds, exemptChannelIds } = toAutoModRule(row);
      const { alertChannelId, ...rest } = actions;
      return {
        name,
        type,
        enabled,
        config,
        actions: { ...rest, alertChannel: alertChannelId === null ? null : (channelIndex.get(alertChannelId) ?? null) },
        exemptRoles: indexes(exemptRoleIds, roleIndex),
        exemptChannels: indexes(exemptChannelIds, channelIndex),
      };
    }),
  };
}

// Builds a fresh server's roles, categories, channels and AutoMod rules; the caller creates the server row.
export async function applySnapshot(tx: Prisma.TransactionClient, serverId: string, snapshot: TemplateSnapshot) {
  const roleIds: string[] = [];
  for (const [position, role] of snapshot.roles.entries()) {
    const row = await tx.role.create({
      data: {
        serverId,
        name: position === 0 ? 'everyone' : role.name,
        color: position === 0 ? null : role.color,
        position,
        permissions: BigInt(role.permissions) & ALL_PERMISSIONS,
        hoist: position !== 0 && role.hoist,
        isDefault: position === 0,
      },
      select: { id: true },
    });
    roleIds.push(row.id);
  }
  const overwrites = (list: TemplateOverwrite[]) =>
    list.flatMap((o) => {
      const roleId = roleIds[o.role];
      return roleId ? [{ roleId, allow: BigInt(o.allow) & CHANNEL_PERMISSIONS, deny: BigInt(o.deny) & CHANNEL_PERMISSIONS }] : [];
    });
  const channelIds: string[] = [];
  const createChannels = async (list: TemplateChannel[], categoryId: string | null) => {
    for (const [position, channel] of list.entries()) {
      const row = await tx.channel.create({
        data: {
          serverId,
          categoryId,
          name: channel.name,
          type: channel.type,
          topic: channel.topic,
          position,
          userLimit: channel.type === 'VOICE' ? channel.userLimit : 0,
          slowModeSeconds: channel.slowModeSeconds,
          overwrites: { create: overwrites(channel.overwrites) },
        },
        select: { id: true },
      });
      channelIds.push(row.id);
    }
  };
  await createChannels(snapshot.channels, null);
  for (const [position, category] of snapshot.categories.entries()) {
    const row = await tx.category.create({
      data: { serverId, name: category.name, position, overwrites: { create: overwrites(category.overwrites) } },
      select: { id: true },
    });
    await createChannels(category.channels, row.id);
  }
  const pick = (indexes: number[], ids: string[]) => indexes.flatMap((index) => (ids[index] ? [ids[index]] : []));
  for (const { name, type, enabled, config, actions, exemptRoles, exemptChannels } of snapshot.automodRules) {
    const { alertChannel, ...rest } = actions;
    await tx.autoModRule.create({
      data: {
        serverId,
        name,
        type,
        enabled,
        config,
        actions: { ...rest, alertChannelId: alertChannel === null ? null : (channelIds[alertChannel] ?? null) },
        exemptRoleIds: pick(exemptRoles, roleIds),
        exemptChannelIds: pick(exemptChannels, channelIds),
      },
    });
  }
}

export const toOutline = (snapshot: TemplateSnapshot): TemplateOutline => {
  const channel = (c: TemplateChannel) => ({ name: c.name, type: c.type });
  return {
    roles: snapshot.roles.slice(1).reverse().map((r) => ({ name: r.name, color: r.color })),
    channels: snapshot.channels.map(channel),
    categories: snapshot.categories.map((c) => ({ name: c.name, channels: c.channels.map(channel) })),
    rulesText: snapshot.rulesText,
    automodRuleCount: snapshot.automodRules.length,
  };
};

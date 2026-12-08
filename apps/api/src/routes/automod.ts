import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AUTOMOD_KEYWORDS_PER_SERVER,
  AUTOMOD_RULES_PER_SERVER,
  automodRuleSchema,
  Permission,
  type AutoModRuleData,
  type AutoModRuleResponse,
  type AutoModRulesResponse,
} from '@sisoda/shared';
import { perUserLimit, requireUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { invalidateAutoMod, toAutoModRule } from '../automod.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { requireMember, requirePermission, type ServerAuthz } from '../permissions.ts';
import { lockServer } from './servers.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const ruleParams = z.object({ serverId: id, ruleId: id });

const invalid = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });
const ruleNotFound = () => new ApiError(404, 'NOT_FOUND', 'AutoMod kuralı bulunamadı.');

async function requireManager(serverId: string, userId: string) {
  const { authz, permissions } = await requireMember(serverId, userId);
  requirePermission(permissions, Permission.MANAGE_SERVER, 'AutoMod kurallarını yönetme iznin yok.');
  return authz;
}

const keywordCount = (rule: { type: string; config: Prisma.JsonValue }) =>
  rule.type === 'KEYWORD' ? ((rule.config as { keywords?: unknown[] }).keywords?.length ?? 0) : 0;

// Roles and channels must belong to the server; the alert channel must be one of its text channels.
async function assertReferences(authz: ServerAuthz, input: AutoModRuleData) {
  if (input.exemptRoleIds.some((roleId) => !authz.roles.has(roleId))) throw invalid('exemptRoleIds', 'Rol bulunamadı.');
  const channelIds = [...new Set([...input.exemptChannelIds, ...(input.actions.alertChannelId ? [input.actions.alertChannelId] : [])])];
  const channels = await prisma.channel.findMany({
    where: { id: { in: channelIds }, serverId: authz.serverId, parentId: null },
    select: { id: true, type: true },
  });
  const found = new Map(channels.map((c) => [c.id, c.type]));
  if (input.exemptChannelIds.some((channelId) => !found.has(channelId))) throw invalid('exemptChannelIds', 'Kanal bulunamadı.');
  if (input.actions.alertChannelId && found.get(input.actions.alertChannelId) !== 'TEXT') {
    throw invalid('alertChannelId', 'Uyarı kanalı bu sunucunun bir metin kanalı olmalı.');
  }
}

// Counted under the server lock so two saves can't both slip under the limits.
async function assertLimits(tx: Prisma.TransactionClient, serverId: string, input: AutoModRuleData, replacing: string | null) {
  const others = await tx.autoModRule.findMany({
    where: { serverId, ...(replacing && { id: { not: replacing } }) },
    select: { type: true, config: true },
  });
  if (!replacing && others.length >= AUTOMOD_RULES_PER_SERVER) {
    throw new ApiError(409, 'CONFLICT', `Bir sunucuda en fazla ${AUTOMOD_RULES_PER_SERVER} AutoMod kuralı olabilir.`);
  }
  if (others.reduce((sum, rule) => sum + keywordCount(rule), keywordCount(input)) > AUTOMOD_KEYWORDS_PER_SERVER) {
    throw invalid('keywords', `Bir sunucunun AutoMod kurallarında toplam en fazla ${AUTOMOD_KEYWORDS_PER_SERVER} kelime olabilir.`);
  }
}

const toRow = (input: AutoModRuleData) => ({
  name: input.name,
  type: input.type,
  enabled: input.enabled,
  config: input.config as Prisma.InputJsonObject,
  actions: input.actions as Prisma.InputJsonObject,
  exemptRoleIds: input.exemptRoleIds,
  exemptChannelIds: input.exemptChannelIds,
});

export async function automodRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/automod/rules', async (request): Promise<AutoModRulesResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    await requireManager(serverId, user.id);
    const rows = await prisma.autoModRule.findMany({ where: { serverId }, orderBy: { id: 'asc' } });
    return { rules: rows.map(toAutoModRule) };
  });

  app.post(
    '/api/servers/:serverId/automod/rules',
    { config: perUserLimit(20, '1 minute') },
    async (request, reply): Promise<AutoModRuleResponse> => {
      const user = await requireUser(request);
      const { serverId } = parse(serverParams, request.params);
      const authz = await requireManager(serverId, user.id);
      const input = parse(automodRuleSchema, request.body);
      await assertReferences(authz, input);
      const row = await prisma.$transaction(async (tx) => {
        await lockServer(tx, serverId);
        await assertLimits(tx, serverId, input, null);
        return tx.autoModRule.create({ data: { serverId, ...toRow(input) } });
      });
      invalidateAutoMod(serverId);
      await audit(serverId, user.id, 'AUTOMOD_RULE_CREATE', row.id, { name: row.name, ruleType: row.type });
      reply.status(201);
      return { rule: toAutoModRule(row) };
    },
  );

  app.put(
    '/api/servers/:serverId/automod/rules/:ruleId',
    { config: perUserLimit(30, '1 minute') },
    async (request): Promise<AutoModRuleResponse> => {
      const user = await requireUser(request);
      const { serverId, ruleId } = parse(ruleParams, request.params);
      const authz = await requireManager(serverId, user.id);
      const input = parse(automodRuleSchema, request.body);
      await assertReferences(authz, input);
      const row = await prisma.$transaction(async (tx) => {
        await lockServer(tx, serverId);
        const existing = await tx.autoModRule.findFirst({ where: { id: ruleId, serverId }, select: { id: true } });
        if (!existing) throw ruleNotFound();
        await assertLimits(tx, serverId, input, ruleId);
        return tx.autoModRule.update({ where: { id: ruleId }, data: toRow(input) });
      });
      invalidateAutoMod(serverId);
      await audit(serverId, user.id, 'AUTOMOD_RULE_UPDATE', row.id, { name: row.name, ruleType: row.type, enabled: row.enabled });
      return { rule: toAutoModRule(row) };
    },
  );

  app.delete('/api/servers/:serverId/automod/rules/:ruleId', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, ruleId } = parse(ruleParams, request.params);
    await requireManager(serverId, user.id);
    const rule = await prisma.autoModRule.findFirst({ where: { id: ruleId, serverId }, select: { name: true, type: true } });
    if (!rule) throw ruleNotFound();
    await prisma.autoModRule.delete({ where: { id: ruleId } });
    invalidateAutoMod(serverId);
    await audit(serverId, user.id, 'AUTOMOD_RULE_DELETE', ruleId, { name: rule.name, ruleType: rule.type });
    return reply.status(204).send();
  });
}

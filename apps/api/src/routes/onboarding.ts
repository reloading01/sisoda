import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  onboardingAnswerSchema,
  onboardingSchema,
  Permission,
  type OnboardingConfig,
  type OnboardingResponse,
  type ServerGuide,
} from '@sisoda/shared';
import { audit } from '../audit.ts';
import { requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { ApiError, parse } from '../errors.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import { assertRoleBelow, invalidateAuthz, requireMember, requirePermission, type ServerAuthz } from '../permissions.ts';
import { io, serverRoom, userRoom } from '../realtime.ts';
import { refreshVoicePermissions } from '../voice.ts';
import { emitMemberUpdated, publishLayout } from './servers.ts';

const id = z.uuid({ error: 'Geçersiz kimlik.' });
const serverParams = z.object({ serverId: id });
const stepParams = z.object({ serverId: id, stepId: id });

const invalid = (field: string, message: string) => new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: message });

const emptyConfig = (): OnboardingConfig => ({ prompts: [], guide: { welcome: null, steps: [], resources: [] } });

// Roles and channels deleted since the config was saved drop out when it is read.
function liveConfig(stored: unknown, authz: ServerAuthz, channelIds: Set<string>): OnboardingConfig {
  const config = (stored as OnboardingConfig | null) ?? emptyConfig();
  const live = (item: { channelId: string }) => channelIds.has(item.channelId);
  return {
    prompts: config.prompts.map((prompt) => ({
      ...prompt,
      options: prompt.options.map((option) => ({
        ...option,
        roleIds: option.roleIds.filter((roleId) => authz.roles.has(roleId)),
        channelIds: option.channelIds.filter((channelId) => channelIds.has(channelId)),
      })),
    })),
    guide: { ...config.guide, steps: config.guide.steps.filter(live), resources: config.guide.resources.filter(live) },
  };
}

async function loadConfig(serverId: string, authz: ServerAuthz) {
  const [server, channels] = await Promise.all([
    prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { onboarding: true, onboardingEnabled: true } }),
    prisma.channel.findMany({ where: { serverId, parentId: null }, select: { id: true } }),
  ]);
  return { enabled: server.onboardingEnabled, config: liveConfig(server.onboarding, authz, new Set(channels.map((c) => c.id))) };
}

// The roles onboarding hands out to someone with these answers, and the ones it manages at all.
function grantedRoles(config: OnboardingConfig, optionIds: Set<string>) {
  const options = config.prompts.flatMap((p) => p.options);
  const managed = new Set(options.flatMap((o) => o.roleIds));
  const granted = new Set(options.filter((o) => optionIds.has(o.id)).flatMap((o) => o.roleIds));
  return { managed, granted };
}

export async function onboardingRoutes(app: FastifyInstance) {
  app.get('/api/servers/:serverId/onboarding', async (request): Promise<OnboardingResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const [{ enabled, config }, member] = await Promise.all([
      loadConfig(serverId, authz),
      prisma.serverMember.findUniqueOrThrow({
        where: { serverId_userId: { serverId, userId: user.id } },
        select: { onboardingOptionIds: true, guideStepsDone: true, onboardedAt: true },
      }),
    ]);
    return { enabled, ...config, optionIds: member.onboardingOptionIds, stepsDone: member.guideStepsDone, completed: member.onboardedAt !== null };
  });

  // Saves the questions and the guide in one go. Answers may only hand out roles below the editor's own.
  app.put('/api/servers/:serverId/onboarding', async (request): Promise<OnboardingResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz, permissions } = await requireMember(serverId, user.id);
    requirePermission(permissions, Permission.MANAGE_SERVER | Permission.MANAGE_ROLES, 'Karşılama ayarlarını yönetmek için sunucuyu ve rolleri yönetme iznin olmalı.');
    const input = parse(onboardingSchema, request.body);
    const channels = new Set(
      (await prisma.channel.findMany({ where: { serverId, parentId: null }, select: { id: true } })).map((c) => c.id),
    );
    input.prompts.forEach((prompt, p) =>
      prompt.options.forEach((option, o) => {
        for (const roleId of option.roleIds) {
          const role = authz.roles.get(roleId);
          if (!role || role.isDefault || role.botId) throw invalid(`prompts.${p}.options.${o}.roleIds`, 'Bu rol verilemez.');
          assertRoleBelow(authz, user.id, role);
        }
        if (option.channelIds.some((channelId) => !channels.has(channelId))) {
          throw invalid(`prompts.${p}.options.${o}.channelIds`, 'Kanal bulunamadı.');
        }
      }),
    );
    const guideItems = [...input.guide.steps, ...input.guide.resources];
    if (guideItems.some((item) => !channels.has(item.channelId))) throw invalid('guide', 'Kanal bulunamadı.');

    const withId = <T extends { id?: string | undefined }>(item: T) => ({ ...item, id: item.id ?? randomUUID() });
    const config: OnboardingConfig = {
      prompts: input.prompts.map((prompt) => ({ ...withId(prompt), options: prompt.options.map(withId) })),
      guide: { welcome: input.guide.welcome, steps: input.guide.steps.map(withId), resources: input.guide.resources.map(withId) } satisfies ServerGuide,
    };
    const before = await prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { onboardingEnabled: true } });
    await prisma.$transaction(async (tx) => {
      await tx.server.update({
        where: { id: serverId },
        data: { onboarding: config as unknown as Prisma.InputJsonValue, onboardingEnabled: input.enabled },
      });
      // Turning it on asks only people who join from now on.
      if (input.enabled && !before.onboardingEnabled) {
        await tx.serverMember.updateMany({ where: { serverId, onboardedAt: null }, data: { onboardedAt: new Date() } });
      }
    });
    await audit(serverId, user.id, 'ONBOARDING_UPDATE', serverId, { enabled: input.enabled, prompts: config.prompts.length });
    invalidateAuthz(serverId);
    io.to(serverRoom(serverId)).emit('server:permissions', { serverId });
    await publishLayout(serverId);
    const member = await prisma.serverMember.findUniqueOrThrow({
      where: { serverId_userId: { serverId, userId: user.id } },
      select: { onboardingOptionIds: true, guideStepsDone: true, onboardedAt: true },
    });
    return { enabled: input.enabled, ...config, optionIds: member.onboardingOptionIds, stepsDone: member.guideStepsDone, completed: member.onboardedAt !== null };
  });

  // The member's answers, from onboarding or later from "Kanallar ve Roller". Roles follow the answers.
  app.put('/api/servers/:serverId/onboarding/me', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const { enabled, config } = await loadConfig(serverId, authz);
    if (!enabled) throw new ApiError(409, 'CONFLICT', 'Bu sunucuda karşılama soruları kapalı.');
    const { optionIds, complete } = parse(onboardingAnswerSchema, request.body);
    const picked = new Set(optionIds);
    for (const prompt of config.prompts) {
      const chosen = prompt.options.filter((o) => picked.has(o.id)).length;
      if (prompt.single && chosen > 1) throw invalid(prompt.id, 'Bu soruda tek bir cevap seçebilirsin.');
      if (complete && prompt.required && chosen === 0) throw invalid(prompt.id, 'Bu soruyu yanıtlaman gerekiyor.');
    }
    const known = new Set(config.prompts.flatMap((p) => p.options.map((o) => o.id)));
    const answers = [...picked].filter((optionId) => known.has(optionId));

    const { managed, granted } = grantedRoles(config, new Set(answers));
    const current = new Set(authz.members.get(user.id)?.roleIds);
    const add = [...granted].filter((roleId) => !current.has(roleId));
    const remove = [...managed].filter((roleId) => current.has(roleId) && !granted.has(roleId));
    await prisma.$transaction([
      prisma.serverMember.update({
        where: { serverId_userId: { serverId, userId: user.id } },
        data: { onboardingOptionIds: answers, ...(complete && { onboardedAt: new Date() }) },
      }),
      prisma.memberRole.createMany({ data: add.map((roleId) => ({ serverId, userId: user.id, roleId })), skipDuplicates: true }),
      prisma.memberRole.deleteMany({ where: { serverId, userId: user.id, roleId: { in: remove } } }),
    ]);
    invalidateAuthz(serverId);
    await emitMemberUpdated(serverId, user.id);
    await publishLayout(serverId);
    if (add.length || remove.length) await refreshVoicePermissions(serverId, user.id, request.log);
    io.to(userRoom(user.id)).emit('server:permissions', { serverId });
    return reply.status(204).send();
  });

  app.post('/api/servers/:serverId/guide/steps/:stepId/done', async (request, reply) => {
    const user = await requireUser(request);
    const { serverId, stepId } = parse(stepParams, request.params);
    const { authz } = await requireMember(serverId, user.id);
    const { config } = await loadConfig(serverId, authz);
    if (!config.guide.steps.some((step) => step.id === stepId)) throw new ApiError(404, 'NOT_FOUND', 'Adım bulunamadı.');
    await prisma.$executeRaw`
      UPDATE server_members SET guide_steps_done = array_append(guide_steps_done, ${stepId})
      WHERE server_id = ${serverId}::uuid AND user_id = ${user.id}::uuid AND NOT (${stepId} = ANY(guide_steps_done))`;
    return reply.status(204).send();
  });
}

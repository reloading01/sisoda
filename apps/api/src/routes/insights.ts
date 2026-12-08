import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { INSIGHTS_RANGES, Permission, type InsightsDay, type InsightsResponse } from '@sisoda/shared';
import { requireUser } from '../auth.ts';
import { prisma } from '../db.ts';
import { parse } from '../errors.ts';
import { can, permissionsIn, requireMember, requirePermission } from '../permissions.ts';

const serverParams = z.object({ serverId: z.uuid({ error: 'Geçersiz kimlik.' }) });
const insightsQuery = z.object({ days: z.coerce.number().pipe(z.literal(INSIGHTS_RANGES)).default(30) });

const DAY_MS = 86_400_000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export async function insightRoutes(app: FastifyInstance) {
  // Built from what is stored anyway (memberships, messages) plus the daily counters in stats.ts.
  app.get('/api/servers/:serverId/insights', async (request): Promise<InsightsResponse> => {
    const user = await requireUser(request);
    const { serverId } = parse(serverParams, request.params);
    const { authz, permissions } = await requireMember(serverId, user.id);
    requirePermission(permissions, Permission.VIEW_INSIGHTS, 'Sunucu istatistiklerini görme iznin yok.');
    const { days } = parse(insightsQuery, request.query);
    const today = new Date(`${isoDay(new Date())}T00:00:00Z`);
    const since = new Date(today.getTime() - (days - 1) * DAY_MS);

    const [stats, messageDays, channelCounts, members] = await Promise.all([
      prisma.serverDailyStat.findMany({ where: { serverId, day: { gte: since } } }),
      prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT m.created_at::date AS day, count(*) AS count FROM messages m
        JOIN channels c ON c.id = m.channel_id
        WHERE c.server_id = ${serverId}::uuid AND m.created_at >= ${since.toISOString()}::timestamp AND m.system_type IS NULL AND m.imported_id IS NULL
        GROUP BY 1`,
      prisma.$queryRaw<{ id: string; count: bigint }[]>`
        SELECT COALESCE(c.parent_id, c.id) AS id, count(*) AS count FROM messages m
        JOIN channels c ON c.id = m.channel_id
        WHERE c.server_id = ${serverId}::uuid AND m.created_at >= ${since.toISOString()}::timestamp AND m.system_type IS NULL AND m.imported_id IS NULL
        GROUP BY 1 ORDER BY 2 DESC LIMIT 50`,
      prisma.serverMember.count({ where: { serverId, user: { isBot: false } } }),
    ]);

    const statByDay = new Map(stats.map((s) => [isoDay(s.day), s]));
    const messagesByDay = new Map(messageDays.map((m) => [isoDay(m.day), Number(m.count)]));
    const result: InsightsDay[] = [];
    // Walking back from today: the count at the end of a day is the next day's minus its net change.
    let membersAtEnd = members;
    for (let i = 0; i < days; i++) {
      const day = isoDay(new Date(today.getTime() - i * DAY_MS));
      const stat = statByDay.get(day);
      result.push({
        day,
        members: membersAtEnd,
        joins: stat?.joins ?? 0,
        leaves: stat?.leaves ?? 0,
        messages: messagesByDay.get(day) ?? 0,
        voiceMinutes: Math.round((stat?.voiceSeconds ?? 0) / 60),
      });
      membersAtEnd = Math.max(0, membersAtEnd - (stat?.joins ?? 0) + (stat?.leaves ?? 0));
    }

    const visible = channelCounts.filter((c) => can(permissionsIn(authz, user.id, c.id), Permission.VIEW_CHANNEL)).slice(0, 5);
    const names = await prisma.channel.findMany({ where: { id: { in: visible.map((c) => c.id) } }, select: { id: true, name: true } });
    return {
      days: result.reverse(),
      topChannels: visible.flatMap((c) => {
        const name = names.find((n) => n.id === c.id)?.name;
        return name === undefined ? [] : [{ id: c.id, name, messages: Number(c.count) }];
      }),
    };
  });
}

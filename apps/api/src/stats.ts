import { prisma } from './db.ts';

// Adds to today's (UTC) insights counter of a server; a server deleted meanwhile is skipped.
export async function countStat(serverId: string, counter: 'joins' | 'leaves' | 'voice_seconds', amount = 1) {
  if (amount <= 0) return;
  await prisma.$executeRawUnsafe(
    `INSERT INTO server_daily_stats (server_id, day, ${counter})
     SELECT id, (now() AT TIME ZONE 'UTC')::date, $2 FROM servers WHERE id = $1::uuid
     ON CONFLICT (server_id, day) DO UPDATE SET ${counter} = server_daily_stats.${counter} + EXCLUDED.${counter}`,
    serverId,
    amount,
  );
}

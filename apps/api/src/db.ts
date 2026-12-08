import { PrismaPg } from '@prisma/adapter-pg';
import { Redis } from 'ioredis';
import { PrismaClient } from './generated/prisma/client.ts';
import { env } from './env.ts';

// Postgres's 100 connections are shared with other services, so the API's 20 are split among its workers;
// idle ones stay open so bursts skip handshakes.
// JIT is off: on these short queries it only adds compile time once an estimate crosses jit_above_cost.
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: Math.ceil(20 / env.API_WORKERS), idleTimeoutMillis: 0, options: '-c jit=off' }),
});

export const redis = new Redis(env.REDIS_URL, { connectTimeout: 2000, maxRetriesPerRequest: 1 });

export const secondsLeft = async (key: string) => Math.max(0, await redis.pttl(key)) / 1000;

// Fixed-window counter for limits outside HTTP routes (sockets, per-resource budgets).
export async function overLimit(key: string, max: number, windowMs: number) {
  const count = await redis.incr(key);
  if (count === 1) await redis.pexpire(key, windowMs);
  return count > max;
}

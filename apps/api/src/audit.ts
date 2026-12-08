import { AsyncLocalStorage } from 'node:async_hooks';
import { Permission, type AuditAction } from '@sisoda/shared';
import { publicUserSelect, toPublicUser } from './auth.ts';
import { prisma } from './db.ts';
import type { Prisma } from './generated/prisma/client.ts';
import { emitToBots } from './realtime.ts';

// The X-Audit-Log-Reason header of the current request (URL-encoded, at most 512 characters decoded).
export const auditReason = new AsyncLocalStorage<string | null>();

export function readAuditReason(header: string | string[] | undefined) {
  if (typeof header !== 'string' || header === '') return null;
  let reason: string;
  try {
    reason = decodeURIComponent(header);
  } catch {
    reason = header;
  }
  return reason.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 512) || null;
}

export async function audit(
  serverId: string,
  // null: AutoMod acting on a webhook message, which has no person behind it.
  actorId: string | null,
  action: AuditAction,
  targetId: string | null,
  details: Prisma.InputJsonObject | null = null,
) {
  const reason = auditReason.getStore() ?? null;
  const row = await prisma.auditLogEntry.create({
    data: { serverId, actorId, action, targetId, details: reason && !details?.reason ? { ...details, reason } : (details ?? undefined) },
    include: { actor: { select: publicUserSelect } },
  });
  await emitToBots(serverId, Permission.VIEW_AUDIT_LOG, 'auditLog:created', {
    serverId,
    entry: {
      id: row.id,
      action: row.action as AuditAction,
      actor: row.actor && toPublicUser(row.actor),
      targetId: row.targetId,
      details: row.details as Record<string, unknown> | null,
      createdAt: row.createdAt.toISOString(),
    },
  });
}

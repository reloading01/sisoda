// Server export: a zip of the server's settings, the channels the requester can see, their
// messages and attachment files. Only the server owner may request or download one.
export const SERVER_EXPORT_FILES_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const SERVER_EXPORT_TTL_DAYS = 7;
// One export per server per this many hours (failed ones don't count).
export const SERVER_EXPORT_INTERVAL_HOURS = 24;

export type ServerExportStatus = 'PENDING' | 'RUNNING' | 'READY' | 'FAILED';

export interface ServerExport {
  id: string;
  status: ServerExportStatus;
  // Only this user may download it; null once their account is gone.
  requestedById: string | null;
  createdAt: string;
  finishedAt: string | null;
  // READY only: the download stops working (and the file is deleted) at this time.
  expiresAt: string | null;
  // READY only: zip size in bytes.
  size: number | null;
  // Attachment files in the zip, and those listed but left out past SERVER_EXPORT_FILES_MAX_BYTES.
  includedFiles: number;
  skippedFiles: number;
}

// GET /api/servers/:serverId/exports -> the newest export of this server (null when none is kept);
// nextAllowedAt is when a new one may be requested (null: now).
// POST /api/servers/:serverId/exports -> 202 { export, nextAllowedAt }; 409 while one is running, 429 within the interval.
// GET /api/servers/:serverId/exports/:exportId/download -> the zip (application/zip), for its requester only.
// Socket `serverExport:updated` goes to the requester's user room on every status change.
export interface ServerExportResponse {
  export: ServerExport | null;
  nextAllowedAt: string | null;
}

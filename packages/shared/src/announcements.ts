import { z } from 'zod';
import type { PublicUser } from './auth.js';

export const FOLLOWS_PER_CHANNEL = 10;
// Per announcement channel.
export const PUBLISHES_PER_HOUR = 10;

// POST /api/channels/:channelId/followers: the text channel the announcements are copied into.
export const followChannelSchema = z.object({ channelId: z.uuid({ error: 'Takip edilecek kanalı seç.' }) });

export interface ChannelFollowInfo {
  id: string;
  // The follower channel the copies land in.
  channelId: string;
  source: { serverId: string; serverName: string; serverIconUrl: string | null; channelId: string; channelName: string };
  createdBy: PublicUser | null;
  createdAt: string;
}

export interface ChannelFollowResponse {
  follow: ChannelFollowInfo;
}
export interface ChannelFollowsResponse {
  follows: ChannelFollowInfo[];
}
// How many servers follow an announcement channel; which ones is not shown to the source.
export interface FollowerCountResponse {
  servers: number;
}

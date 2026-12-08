// Sisoda bot SDK for Node.js 20+: REST with rate-limit handling, the realtime gateway with intents,
// application commands, interaction replies and interactions-URL signature checks.
// Documentation: /developers/docs on your Sisoda site
import { createPublicKey, verify } from 'node:crypto';
import { io } from 'socket.io-client';
// Same bits as @sisoda/shared's Intent, repeated so the single-file build (/sdk/sisoda-bot.mjs) runs without it.
export const Intent = {
    SERVERS: 1 << 0,
    SERVER_MEMBERS: 1 << 1,
    SERVER_MODERATION: 1 << 2,
    SERVER_EXPRESSIONS: 1 << 3,
    SERVER_WEBHOOKS: 1 << 5,
    SERVER_INVITES: 1 << 6,
    SERVER_VOICE_STATES: 1 << 7,
    SERVER_PRESENCES: 1 << 8,
    SERVER_MESSAGES: 1 << 9,
    SERVER_MESSAGE_REACTIONS: 1 << 10,
    SERVER_MESSAGE_TYPING: 1 << 11,
    MESSAGE_CONTENT: 1 << 15,
    SERVER_SCHEDULED_EVENTS: 1 << 16,
    SERVER_MESSAGE_POLLS: 1 << 24,
};
export class SisodaApiError extends Error {
    status;
    code;
    fields;
    constructor(status, body) {
        super(body?.error?.message ?? `HTTP ${status}`);
        this.status = status;
        this.code = body?.error?.code;
        this.fields = body?.error?.fields;
    }
}
const RETRIES_ON_429 = 3;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Calls /api/v1 with the bot token. Waits when a bucket is used up and retries 429 answers.
export function createRest({ token, origin }) {
    // Bucket id per route, and when each bucket opens again; routes share "global" unless they have their own.
    const routeBuckets = new Map();
    const blockedUntil = new Map();
    const routeKey = (method, path) => `${method} ${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`;
    async function request(method, path, body, options = {}) {
        const key = routeKey(method, path);
        const url = new URL(`${origin.replace(/\/+$/, '')}/api/v1${path}`);
        for (const [name, value] of Object.entries(options.query ?? {}))
            if (value !== undefined)
                url.searchParams.set(name, String(value));
        for (let attempt = 0;; attempt++) {
            const bucket = routeBuckets.get(key);
            const wait = bucket ? (blockedUntil.get(bucket) ?? 0) - Date.now() : 0;
            if (wait > 0)
                await sleep(wait);
            const multipart = body instanceof FormData;
            const res = await fetch(url, {
                method,
                headers: {
                    Authorization: `Bot ${token}`,
                    ...(body !== undefined && !multipart && { 'Content-Type': 'application/json' }),
                    ...(options.reason && { 'X-Audit-Log-Reason': encodeURIComponent(options.reason) }),
                },
                body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
            });
            const bucketId = res.headers.get('x-ratelimit-bucket');
            if (bucketId) {
                routeBuckets.set(key, bucketId);
                if (res.headers.get('x-ratelimit-remaining') === '0') {
                    blockedUntil.set(bucketId, Date.now() + Number(res.headers.get('x-ratelimit-reset') ?? 1) * 1000);
                }
            }
            if (res.status === 204)
                return null;
            const data = (await res.json().catch(() => null));
            if (res.status === 429 && attempt < RETRIES_ON_429) {
                await sleep((data?.error?.retryAfter ?? Number(res.headers.get('retry-after') ?? 1)) * 1000);
                continue;
            }
            if (!res.ok)
                throw new SisodaApiError(res.status, data);
            return data;
        }
    }
    return {
        request,
        get: (path, options) => request('GET', path, undefined, options),
        post: (path, body, options) => request('POST', path, body, options),
        put: (path, body, options) => request('PUT', path, body, options),
        patch: (path, body, options) => request('PATCH', path, body, options),
        delete: (path, options) => request('DELETE', path, undefined, options),
    };
}
const asData = (data) => (typeof data === 'string' ? { content: data } : data);
// The calls a bot makes to answer one interaction, bound to its id and token (no bot token needed).
export function interactionReplies(interaction, rest) {
    const base = `/interactions/${interaction.id}/${interaction.token}`;
    const callback = (body) => rest.post(`${base}/callback`, body);
    return {
        reply: (data) => callback({ type: 'message', data: asData(data) }),
        defer: ({ ephemeral = false } = {}) => callback({ type: 'defer', data: { ephemeral } }),
        update: (data) => callback({ type: 'update', data: asData(data) }),
        deferUpdate: () => callback({ type: 'deferUpdate' }),
        showModal: (modal) => callback({ type: 'modal', data: modal }),
        autocomplete: (choices) => callback({ type: 'autocomplete', data: { choices } }),
        getReply: async () => (await rest.get(`${base}/original`)).message,
        editReply: async (data) => (await rest.patch(`${base}/original`, asData(data))).message,
        deleteReply: () => rest.delete(`${base}/original`),
        followUp: async (data) => (await rest.post(`${base}/followup`, asData(data))).message,
        editFollowUp: async (messageId, data) => (await rest.patch(`${base}/messages/${messageId}`, asData(data))).message,
        deleteFollowUp: (messageId) => rest.delete(`${base}/messages/${messageId}`),
    };
}
// Options of a command interaction as { name: value }.
export const optionValues = (interaction) => Object.fromEntries((interaction.command?.options ?? []).map((option) => [option.name, option.value]));
// Connects to the realtime gateway. ready() runs on every connection; ready.recovered is true when the
// events missed during a short disconnect were delivered, false when the bot should reload its state.
export function createBot({ token, origin, intents, ready, interaction }) {
    const rest = createRest({ token, origin });
    const socket = io(origin, {
        path: '/socket.io',
        transports: ['websocket'],
        auth: { token, ...(intents !== undefined && { intents }) },
    });
    socket.on('ready', (payload) => ready?.(payload));
    socket.on('connect_error', (err) => {
        // These won't change by retrying.
        if (['UNAUTHORIZED', 'INVALID_INTENTS', 'DISALLOWED_INTENTS'].includes(err.message))
            socket.disconnect();
        console.error('Sisoda: could not connect:', err.message);
    });
    // A renewed token ends the connection from the server side; socket.io-client does not retry those.
    socket.on('disconnect', (reason) => {
        if (reason === 'io server disconnect')
            console.error('Sisoda: the server closed the connection (token renewed?)');
    });
    if (interaction) {
        socket.on('interaction:create', (payload) => {
            Promise.resolve(interaction(payload, interactionReplies(payload, rest))).catch((err) => console.error('Sisoda: interaction handler failed:', err));
        });
    }
    const commandsPath = (serverId) => (serverId ? `/bots/@me/servers/${serverId}/commands` : '/bots/@me/commands');
    const asContent = (data) => (typeof data === 'string' ? { content: data } : data);
    return {
        rest,
        socket,
        on: (event, handler) => {
            socket.on(event, handler);
            return () => socket.off(event, handler);
        },
        // Global commands, or one server's with serverId. set replaces the whole list of that scope.
        commands: {
            list: async (serverId) => (await rest.get(commandsPath(serverId))).commands,
            set: async (commands, serverId) => (await rest.put(commandsPath(serverId), commands)).commands,
            create: async (command, serverId) => (await rest.post(commandsPath(serverId), command)).command,
            edit: async (commandId, changes, serverId) => (await rest.patch(`${commandsPath(serverId)}/${commandId}`, changes)).command,
            delete: (commandId, serverId) => rest.delete(`${commandsPath(serverId)}/${commandId}`),
        },
        send: async (channelId, data) => (await rest.post(`/channels/${channelId}/messages`, asContent(data))).message,
        edit: async (channelId, messageId, data) => (await rest.patch(`/channels/${channelId}/messages/${messageId}`, asContent(data))).message,
        remove: (channelId, messageId, reason) => rest.delete(`/channels/${channelId}/messages/${messageId}`, reason ? { reason } : undefined),
        react: (channelId, messageId, emoji) => rest.put(`/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`),
        typing: (channelId) => socket.emit('typing:start', { channelId }),
        setPresence: (presence) => rest.patch('/users/me', presence),
        close: () => socket.disconnect(),
    };
}
// For bots that take interactions at their own HTTPS address: true when the request really came from Sisoda.
// body is the raw request body as a string; publicKey is the hex key from the Developer Portal.
export function verifySignature({ publicKey, signature, timestamp, body, maxAgeSeconds = 300, }) {
    if (typeof signature !== 'string' || typeof timestamp !== 'string' || Math.abs(Date.now() / 1000 - Number(timestamp)) > maxAgeSeconds)
        return false;
    const key = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${publicKey}`, 'hex'), format: 'der', type: 'spki' });
    try {
        return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, 'hex'));
    }
    catch {
        return false;
    }
}

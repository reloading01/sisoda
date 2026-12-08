// Stands in for discord.com/api and its CDN in the e2e stack: template "sisliOda1", the Sisoda bot's guild, avatars.
import { createServer } from 'node:http';

const template = {
  code: 'sisliOda1',
  name: 'Sisli şablon',
  description: 'Discord şablonu',
  serialized_source_guild: {
    name: 'Eski Sunucu',
    roles: [
      // @everyone: view, send, read history, connect, speak.
      { id: 0, name: '@everyone', permissions: String((1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 20n) | (1n << 21n)), color: 0, hoist: false },
      { id: 1, name: 'Moderatörler', permissions: String((1n << 13n) | (1n << 1n) | (1n << 40n)), color: 0x3498db, hoist: true },
      { id: 2, name: 'Yöneticiler', permissions: String(1n << 3n), color: 0xe74c3c, hoist: true },
    ],
    channels: [
      { id: 10, type: 4, name: 'Genel Alan', position: 0, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: null, permission_overwrites: [] },
      { id: 11, type: 0, name: 'Genel Sohbet!', position: 0, topic: 'Her şey burada', rate_limit_per_user: 5, user_limit: 0, parent_id: 10, permission_overwrites: [] },
      // Read-only for everyone, writable for moderators; the member overwrite has no person here.
      { id: 12, type: 5, name: 'duyurular', position: 1, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: 10, permission_overwrites: [
        { id: 0, type: 0, allow: '0', deny: String(1n << 11n) },
        { id: 1, type: 0, allow: String(1n << 11n), deny: '0' },
        { id: 99, type: 1, allow: String(1n << 11n), deny: '0' },
      ] },
      { id: 20, type: 4, name: 'Ses', position: 1, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: null, permission_overwrites: [] },
      { id: 21, type: 2, name: 'Oyun Odası', position: 0, topic: null, rate_limit_per_user: 0, user_limit: 5, parent_id: 20, permission_overwrites: [] },
      { id: 22, type: 15, name: 'fikirler', position: 1, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: 20, permission_overwrites: [] },
      // A directory channel has no Sisoda equivalent and is skipped.
      { id: 23, type: 14, name: 'dizin', position: 2, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: 20, permission_overwrites: [] },
      { id: 30, type: 0, name: 'kurallar', position: 0, topic: null, rate_limit_per_user: 0, user_limit: 0, parent_id: null, permission_overwrites: [] },
    ],
  },
};

// A 1x1 PNG for any avatar or server icon under /cdn, like cdn.discordapp.com.
const avatar = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// The Sisoda bot's side (OAuth2 code exchange, guild, channels, messages); the e2e api uses these credentials.
const CLIENT = 'e2e-discord-client';
const SECRET = 'e2e-discord-secret';
const BOT_TOKEN = 'e2e-discord-bot-token';
const BOT_ID = '1570786344995651715';
const GUILD = '100000000000000001';
const VIEW = 1n << 10n;
const SEND = 1n << 11n;
const HISTORY = 1n << 16n;
const roles = [
  { id: GUILD, name: '@everyone', permissions: String(VIEW | SEND | HISTORY) },
  { id: '300000000000000001', name: 'Moderatörler', permissions: String(1n << 13n) },
  { id: '300000000000000002', name: 'Sisoda', permissions: String(VIEW | HISTORY) },
];
const channels = [
  { id: '100000000000000020', type: 4, name: 'Genel Alan', position: 0, parent_id: null, permission_overwrites: [] },
  { id: '100000000000000021', type: 0, name: 'genel-sohbet', position: 0, parent_id: '100000000000000020', permission_overwrites: [] },
  { id: '100000000000000022', type: 5, name: 'duyurular', position: 1, parent_id: '100000000000000020', permission_overwrites: [] },
  // Hidden from @everyone, and the bot's role has no allow: the bot can't read it.
  { id: '100000000000000023', type: 0, name: 'yonetim', position: 2, parent_id: '100000000000000020', permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: String(VIEW) }] },
  { id: '100000000000000024', type: 2, name: 'Sohbet', position: 3, parent_id: '100000000000000020', permission_overwrites: [] },
  { id: '100000000000000025', type: 15, name: 'fikirler', position: 4, parent_id: '100000000000000020', permission_overwrites: [] },
  { id: '100000000000000026', type: 0, name: 'kurallar', position: 0, parent_id: null, permission_overwrites: [] },
];
const zeynep = { id: '200000000000000011', username: 'zeynep', global_name: 'Zeynep', avatar: '0123456789abcdef0123456789abcdef' };
const can = { id: '200000000000000012', username: 'can', global_name: null, avatar: null };
const snowflake = (time, i) => String(((BigInt(time) - 1420070400000n) << 22n) + BigInt(i));
const start = Date.UTC(2022, 0, 1, 9, 0, 0);
const message = (i, fields) => ({
  id: snowflake(start + i * 60_000, i),
  type: 0,
  content: `Eski mesaj ${i}`,
  timestamp: new Date(start + i * 60_000).toISOString(),
  edited_timestamp: null,
  author: zeynep,
  attachments: [],
  embeds: [],
  mentions: [],
  mention_roles: [],
  ...fields,
});
const general = Array.from({ length: 150 }, (_, i) => message(i));
general[0] = message(0, { content: 'Merhaba <@200000000000000012> ve <@&300000000000000001>, kurallar <#100000000000000026> kanalında', mentions: [can] });
general[1] = message(1, {
  type: 19,
  author: can,
  content: 'Teşekkürler, haritayı ekliyorum',
  message_reference: { message_id: general[0].id, channel_id: '100000000000000021', guild_id: GUILD },
  reactions: [{ count: 2, me: false, emoji: { id: null, name: '🎉' } }],
  attachments: [{ id: '400000000000000002', filename: 'harita.png', url: 'https://cdn.discordapp.com/attachments/1/2/harita.png', size: 100 }],
});
// "zeynep joined the server": a system message without text, which is not imported.
general[2] = message(2, { type: 7, content: '' });
general[149] = message(149, { content: 'Sisli kapanış: son mesaj' });
const messages = {
  '100000000000000021': general,
  '100000000000000022': [message(0, { content: 'Duyuru: buluşma cumartesi' }), message(1, { content: 'Duyuru: yer değişti' })],
  '100000000000000026': [],
};
const calls = { throttled: 0, pages: 0, leaves: 0 };

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

function bot(req, res) {
  const url = new URL(req.url ?? '/', 'http://mock');
  const path = url.pathname.replace(/^\/api\/v10/, '');
  if (req.headers.authorization !== `Bot ${BOT_TOKEN}`) return json(res, 401, { message: '401: Unauthorized', code: 0 });
  if (req.method === 'DELETE' && path === `/users/@me/guilds/${GUILD}`) {
    calls.leaves++;
    res.writeHead(204);
    return res.end();
  }
  if (path === '/users/@me') return json(res, 200, { id: BOT_ID, username: 'Sisoda', bot: true });
  if (path === `/guilds/${GUILD}/channels`) return json(res, 200, channels);
  if (path === `/guilds/${GUILD}/roles`) return json(res, 200, roles);
  if (path === `/guilds/${GUILD}/members/${BOT_ID}`) return json(res, 200, { roles: ['300000000000000002'] });
  const channelId = /^\/channels\/(\d+)\/messages$/.exec(path)?.[1];
  const list = channelId && messages[channelId];
  if (!list) return json(res, 403, { message: 'Missing Access', code: 50001 });
  // The first page of #genel-sohbet is refused once, as Discord does when a bucket is used up.
  if (channelId === '100000000000000021' && calls.throttled === 0) {
    calls.throttled++;
    return json(res, 429, { message: 'You are being rate limited.', retry_after: 0.3, global: false }, { 'retry-after': '1' });
  }
  calls.pages++;
  const after = BigInt(url.searchParams.get('after') ?? '0');
  const limit = Number(url.searchParams.get('limit') ?? 50);
  const page = list.filter((m) => BigInt(m.id) > after).slice(0, limit).reverse();
  return json(res, 200, page, { 'x-ratelimit-remaining': calls.pages % 2 ? '0' : '3', 'x-ratelimit-reset-after': '0.2' });
}

function token(req, res) {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const form = new URLSearchParams(body);
    const basic = `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString('base64')}`;
    const valid =
      req.headers.authorization === basic &&
      req.headers['content-type'] === 'application/x-www-form-urlencoded' &&
      form.get('grant_type') === 'authorization_code' &&
      form.get('code') === 'gecerli-kod' &&
      form.get('redirect_uri') === 'https://localhost:8443/api/discord-bot/callback';
    if (!valid) return json(res, 400, { error: 'invalid_grant' });
    json(res, 200, {
      access_token: 'e2e-user-token',
      token_type: 'Bearer',
      expires_in: 604800,
      scope: 'bot',
      guild: { id: GUILD, name: 'Sisli Discord', icon: 'abcdefabcdefabcdefabcdefabcdefab' },
    });
  });
}

createServer((req, res) => {
  const url = req.url ?? '';
  if (/^\/cdn\/(?:embed\/avatars|avatars|icons)\/[\w/]+\.png(?:\?|$)/.test(url)) {
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(avatar);
  }
  if (url === '/_calls') return json(res, 200, calls);
  if (req.method === 'POST' && url === '/api/v10/oauth2/token') return token(req, res);
  const code = /^\/api\/v10\/guilds\/templates\/([A-Za-z0-9]+)$/.exec(url)?.[1];
  if (code === template.code) return json(res, 200, template);
  if (code) return json(res, 404, { message: 'Unknown Guild Template', code: 10057 });
  if (url.startsWith('/api/v10/')) return bot(req, res);
  json(res, 404, { message: '404: Not Found', code: 0 });
}).listen(8080);

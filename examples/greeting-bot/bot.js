import { io } from 'socket.io-client';

const baseUrl = (process.env.SISODA_URL ?? '').replace(/\/+$/, '');
const token = process.env.SISODA_BOT_TOKEN;
if (!baseUrl || !token) {
  console.error('SISODA_URL ve SISODA_BOT_TOKEN ortam değişkenlerini ayarla.');
  process.exit(1);
}

// "sa", "s.a.", "Selamün aleyküm!" and the like all count as the same greeting.
const greetings = new Set(['sa', 'sa.', 's.a', 's.a.', 'selam aleyküm', 'selamün aleyküm', 'selamun aleykum', 'selamünaleyküm']);
const normalize = (text) =>
  text
    .toLocaleLowerCase('tr-TR')
    .replace(/[!?,;:]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };

async function answer(message) {
  const res = await fetch(`${baseUrl}/api/channels/${message.channelId}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ content: 'as', replyToId: message.id }),
  });
  if (!res.ok) console.error(`Yanıt gönderilemedi (${res.status}):`, (await res.json()).error?.message);
}

const socket = io(baseUrl, { path: '/socket.io', transports: ['websocket'], auth: { token } });

socket.on('connect', () => console.log('Bağlandı.'));
socket.on('connect_error', (err) => console.error('Bağlanılamadı:', err.message));
socket.on('disconnect', (reason) => console.log('Bağlantı koptu:', reason));

socket.on('message:created', ({ message }) => {
  // Bots, this one included, are ignored so two bots can't answer each other forever.
  if (!message.author || message.author.bot) return;
  if (greetings.has(normalize(message.content))) answer(message).catch((err) => console.error('Yanıt gönderilemedi:', err));
});

import { io } from 'socket.io-client';

const baseUrl = (process.env.SISODA_URL ?? '').replace(/\/+$/, '');
const token = process.env.SISODA_BOT_TOKEN;
if (!baseUrl || !token) {
  console.error('SISODA_URL ve SISODA_BOT_TOKEN ortam değişkenlerini ayarla.');
  process.exit(1);
}

const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const mention = (user) => `<@${user.id}>`;
const ACCENT = '#d9a55b';

const COMMANDS = [
  { name: 'tahmin', description: '1-100 arası sayıyı bil', options: [{ name: 'sayı', description: 'Tahminin; boş bırakırsan yeni oyun başlar', type: 'integer' }] },
  { name: 'adamasmaca', description: 'Futbolla ilgili kelimeyi bul', options: [{ name: 'tahmin', description: 'Bir harf ya da kelimenin tamamı; boşsa yeni oyun', type: 'string' }] },
  { name: 'tkm', description: 'Benimle taş-kağıt-makas oyna' },
  {
    name: 'zar',
    description: 'Zar at',
    options: [{ name: 'yüz', description: 'Kaç yüzlü', type: 'integer', choices: [6, 20, 100].map((n) => ({ name: String(n), value: n })) }],
  },
  { name: 'skor', description: 'Sunucunun puan tablosu' },
  { name: 'bitir', description: 'Kanaldaki oyunu bitir' },
];

async function api(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (!res.ok) console.error(`${method} ${path} başarısız (${res.status}):`, (await res.json().catch(() => ({}))).error?.message);
  return res;
}

// Every interaction gets exactly one answer within 3 seconds; data is { content, embeds, components, ephemeral }.
const answer = (interaction, data, type = 'message') => api('POST', `/api/interactions/${interaction.id}/${interaction.token}/callback`, { type, data });
const send = (channelId, content) => api('POST', `/api/channels/${channelId}/messages`, { content });

// Scores live in memory per server and start over when the bot restarts.
const scores = new Map();
function addPoints(serverId, user, points) {
  const board = scores.get(serverId) ?? new Map();
  const entry = board.get(user.id) ?? { name: user.username, points: 0 };
  board.set(user.id, { name: user.username, points: entry.points + points });
  scores.set(serverId, board);
}

// One running game per channel; it ends by itself after a few quiet minutes.
const IDLE_MS = 3 * 60_000;
const games = new Map();
function startGame(channelId, game) {
  games.set(channelId, game);
  touch(channelId);
}
function touch(channelId) {
  const game = games.get(channelId);
  if (!game) return;
  clearTimeout(game.timer);
  game.timer = setTimeout(() => {
    games.delete(channelId);
    void send(channelId, `Kimse oynamadı, oyun bitti. ${reveal(game)}`);
  }, IDLE_MS);
}
function endGame(channelId) {
  clearTimeout(games.get(channelId)?.timer);
  games.delete(channelId);
}
const reveal = (game) => (game.kind === 'number' ? `Sayı **${game.target}** idi.` : `Kelime **${game.word}** idi.`);
const busy = (interaction) => answer(interaction, { content: 'Bu kanalda başka bir oyun sürüyor. Bitirmek için `/bitir`.', ephemeral: true });

const WORDS = [
  'futbol', 'kaleci', 'penaltı', 'korner', 'taraftar', 'stadyum', 'forvet', 'defans', 'hakem', 'ofsayt',
  'şampiyon', 'turnuva', 'antrenman', 'transfer', 'kupa', 'tribün', 'frikik', 'golcü', 'kaptan', 'futsal',
  'orta saha', 'kırmızı kart', 'sarı kart', 'devre arası', 'uzatma', 'rövanş', 'asist', 'kale direği',
];
const LETTERS = /^[a-zçğıöşü]$/;
const MAX_MISSES = 6;
const hangmanBoard = (game) =>
  `\`${[...game.word].map((ch) => (ch === ' ' || game.guessed.has(ch) ? ch : '_')).join(' ')}\`  ` +
  `(hata: ${game.misses.length}/${MAX_MISSES}${game.misses.length ? `, ${game.misses.join(' ')}` : ''})`;
const solved = (game) => [...game.word].every((ch) => ch === ' ' || game.guessed.has(ch));

function guessNumber(interaction, guess) {
  const { channelId, serverId, user } = interaction;
  const game = games.get(channelId);
  if (guess === undefined) {
    if (game) return busy(interaction);
    startGame(channelId, { kind: 'number', target: 1 + Math.floor(Math.random() * 100), tries: 0 });
    return answer(interaction, { content: '1 ile 100 arasında bir sayı tuttum. `/tahmin sayı:` ile tahmin et.' });
  }
  if (game?.kind !== 'number') return answer(interaction, { content: 'Süren bir sayı oyunu yok. `/tahmin` ile başlat.', ephemeral: true });
  touch(channelId);
  game.tries++;
  if (guess < game.target) return answer(interaction, { content: `${guess}: daha büyük.` });
  if (guess > game.target) return answer(interaction, { content: `${guess}: daha küçük.` });
  endGame(channelId);
  addPoints(serverId, user, 1);
  return answer(interaction, { content: `${mention(user)} bildin! Sayı **${game.target}** idi, ${game.tries} tahminde bulundu. +1 puan` });
}

function guessHangman(interaction, raw) {
  const { channelId, serverId, user } = interaction;
  const game = games.get(channelId);
  if (raw === undefined) {
    if (game) return busy(interaction);
    const fresh = { kind: 'hangman', word: pick(WORDS), guessed: new Set(), misses: [] };
    startGame(channelId, fresh);
    return answer(interaction, { content: `Adam asmaca! \`/adamasmaca tahmin:\` ile harf ya da kelimeyi yaz.\n${hangmanBoard(fresh)}` });
  }
  if (game?.kind !== 'hangman') return answer(interaction, { content: 'Süren bir adam asmaca yok. `/adamasmaca` ile başlat.', ephemeral: true });
  const guess = raw.toLocaleLowerCase('tr-TR');
  touch(channelId);
  const win = () => {
    endGame(channelId);
    addPoints(serverId, user, 2);
    return answer(interaction, { content: `${mention(user)} bildin! Kelime **${game.word}** idi. +2 puan` });
  };
  if (guess === game.word) return win();
  if (game.guessed.has(guess) || game.misses.includes(guess)) return answer(interaction, { content: `**${guess}** zaten denendi.`, ephemeral: true });
  if (LETTERS.test(guess) && game.word.includes(guess)) {
    game.guessed.add(guess);
    return solved(game) ? win() : answer(interaction, { content: hangmanBoard(game) });
  }
  if (!LETTERS.test(guess) && guess.length !== game.word.length) {
    return answer(interaction, { content: `Tek harf ya da ${game.word.length} harflik kelimenin tamamını yaz.`, ephemeral: true });
  }
  game.misses.push(guess);
  if (game.misses.length >= MAX_MISSES) {
    endGame(channelId);
    return answer(interaction, { content: `**${guess}** değil. Adam asıldı, kelime **${game.word}** idi.` });
  }
  return answer(interaction, { content: `**${guess}** değil.\n${hangmanBoard(game)}` });
}

// The player's id is part of each button, so only they can make the move.
const RPS = { taş: 'makas', kağıt: 'taş', makas: 'kağıt' };
const RPS_EMOJI = { taş: '🪨', kağıt: '📄', makas: '✂️' };
function startRps(interaction) {
  const buttons = Object.keys(RPS).map((choice) => ({
    type: 'button',
    style: 'secondary',
    label: choice[0].toLocaleUpperCase('tr-TR') + choice.slice(1),
    emoji: RPS_EMOJI[choice],
    customId: `tkm:${interaction.user.id}:${choice}`,
  }));
  return answer(interaction, {
    embeds: [{ title: 'Taş, kağıt, makas', description: `${mention(interaction.user)}, seçimini yap.`, color: ACCENT }],
    components: [{ components: buttons }],
  });
}
function playRps(interaction, playerId, mine) {
  if (interaction.user.id !== playerId) return answer(interaction, { content: 'Bu oyun senin değil; kendin için `/tkm` yaz.', ephemeral: true });
  const bot = pick(Object.keys(RPS));
  const won = RPS[mine] === bot;
  if (won) addPoints(interaction.serverId, interaction.user, 1);
  const result = mine === bot ? 'Berabere.' : won ? 'Sen kazandın, +1 puan.' : 'Ben kazandım.';
  return answer(
    interaction,
    {
      embeds: [
        {
          title: 'Taş, kağıt, makas',
          color: mine === bot ? '#7d8894' : won ? '#3a9372' : '#c4584b',
          fields: [
            { name: interaction.user.username, value: `${RPS_EMOJI[mine]} ${mine}`, inline: true },
            { name: 'Ben', value: `${RPS_EMOJI[bot]} ${bot}`, inline: true },
          ],
          footer: { text: result },
        },
      ],
      components: [],
    },
    'update',
  );
}

function scoreboard(interaction) {
  const board = [...(scores.get(interaction.serverId)?.values() ?? [])].sort((a, b) => b.points - a.points).slice(0, 10);
  if (board.length === 0) return answer(interaction, { content: 'Henüz kimse puan almadı. `/tahmin` ya da `/adamasmaca` ile başla.', ephemeral: true });
  return answer(interaction, {
    embeds: [
      {
        title: 'Puan tablosu',
        color: ACCENT,
        fields: board.map((entry, i) => ({ name: `${i + 1}. ${entry.name}`, value: `${entry.points} puan`, inline: true })),
        footer: { text: 'Bot yeniden başlayınca sıfırlanır' },
        timestamp: new Date().toISOString(),
      },
    ],
  });
}

function handle(interaction) {
  if (interaction.type === 'component') {
    const [kind, playerId, choice] = interaction.component.customId.split(':');
    if (kind === 'tkm' && Object.hasOwn(RPS, choice)) return playRps(interaction, playerId, choice);
    return answer(interaction, {}, 'deferUpdate');
  }
  const { name, options } = interaction.command;
  const option = (key) => options.find((o) => o.name === key)?.value;
  switch (name) {
    case 'tahmin':
      return guessNumber(interaction, option('sayı'));
    case 'adamasmaca':
      return guessHangman(interaction, option('tahmin'));
    case 'tkm':
      return startRps(interaction);
    case 'zar': {
      const sides = option('yüz') ?? 6;
      return answer(interaction, { content: `🎲 ${sides} yüzlü zar: **${1 + Math.floor(Math.random() * sides)}**` });
    }
    case 'skor':
      return scoreboard(interaction);
    case 'bitir': {
      const game = games.get(interaction.channelId);
      if (!game) return answer(interaction, { content: 'Bu kanalda süren bir oyun yok.', ephemeral: true });
      endGame(interaction.channelId);
      return answer(interaction, { content: `Oyun bitti. ${reveal(game)}` });
    }
    default:
      return answer(interaction, { content: 'Bu komutu tanımıyorum.', ephemeral: true });
  }
}

// Registering replaces the bot's whole command list, so it's safe to do on every start.
const registered = await api('PUT', '/api/bots/@me/commands', COMMANDS);
if (!registered.ok) process.exit(1);
await api('PATCH', '/api/users/me', { customStatus: { text: 'Oyun için / yaz', expiresInMinutes: null } });

const socket = io(baseUrl, { path: '/socket.io', transports: ['websocket'], auth: { token } });
socket.on('connect', () => console.log('Bağlandı.'));
socket.on('connect_error', (err) => console.error('Bağlanılamadı:', err.message));
socket.on('disconnect', (reason) => console.log('Bağlantı koptu:', reason));
socket.on('interaction:create', (interaction) => {
  Promise.resolve(handle(interaction)).catch((err) => console.error('Oyun hatası:', err));
});

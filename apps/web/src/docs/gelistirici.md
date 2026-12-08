# Geliştirici belgeleri

Sisoda'ya iki yoldan program bağlayabilirsin: **uygulamalar** (botlar) sunucuya üye olarak katılır, mesaj okur ve yazar, slash komutlarına ve düğmelere yanıt verir; **webhook'lar** ise bir dış servisin tek bir kanala mesaj göndermesi için verilen gizli adreslerdir. Bunları kullanan herkes [Geliştirici politikasına](/developers/policy) uyar.

Bütün adresler `{{origin}}` altındadır. API'nin sürümlü adresi `/api/v1`'dir: bu belgedeki her `/api/...` yolu `/api/v1/...` olarak da çalışır ve botlarda bunu kullanman önerilir. İstek ve yanıt gövdeleri JSON'dur (`Content-Type: application/json`). Kimlikler UUID'dir. Hatalar her zaman `{ "error": { "code": "...", "message": "...", "fields": { ... } } }` biçimindedir; `fields`, hangi alanın neden geçersiz olduğunu söyler.

## Başlangıç

1. **Geliştirici Portalı → Uygulamalarım** sayfasında **Uygulama oluştur**'a bas ve bir ad ver. Ad, botun kullanıcı adıdır (küçük harf, rakam, `.` ve `_`), böylece `@` ile bahsedilebilir.
2. Açılan pencerede botun **anahtarını** kopyala. Anahtar yalnızca bir kez gösterilir; kaybedersen **Bot** sekmesinde **Anahtarı yenile** (eski anahtar o an çalışmaz olur ve açık bağlantıları kapanır).
3. **Yükleme** sekmesinde botun ihtiyaç duyduğu izinleri seç ve oluşan bağlantıyı kopyala:

```
{{origin}}/oauth2/authorize?client_id=<uygulamaId>&permissions=<izinler>
```

Bağlantıyı açan kişi, **Sunucuyu yönet** izni olduğu bir sunucu seçer ve **Yetkilendir**'e basar. İzin istediysen bot, kendi adını taşıyan ve yalnızca ona ait bir rolle eklenir. Bu rol silinemez, başka üyelere verilemez ve bot sunucudan çıkınca kendiliğinden silinir; izinleri ve sırası sunucu ayarlarından değiştirilebilir. Kimse sahip olmadığı izni veremez. Rol en alta, varsayılan rolün hemen üstüne yerleşir.

Başkalarının da ekleyebilmesi için **Genel Bilgiler**'de uygulamayı **Herkese açık** yap. Özel uygulamaları yalnızca sahibi ekleyebilir. Sunucu yöneticileri botu **Sunucu ayarları → Entegrasyonlar → Bot ekle** alanına uygulama kimliğini yazarak da ekleyebilir; bu yol ek rol vermez.

`permissions`, aşağıdaki bitlerin toplamıdır (ondalık yazılır):

| İzin | Bit | | İzin | Bit |
| --- | --- | --- | --- | --- |
| Kanalı görüntüle | 1 | | Rolleri yönet | 16384 |
| Mesaj gönder | 2 | | Sunucuyu yönet | 32768 |
| Tepki ekle | 4 | | Üyeleri at | 65536 |
| Dosya ekle | 8 | | Üyeleri yasakla | 131072 |
| @everyone ve @here | 16 | | Zaman aşımı ver | 262144 |
| Mesajları yönet | 32 | | Denetim kaydını gör | 524288 |
| Bağlan (ses) | 64 | | Yönetici | 1048576 |
| Konuş | 128 | | Emojileri yönet | 2097152 |
| Kamera ve ekran | 256 | | Takma adını değiştir | 4194304 |
| Üyeleri sustur (ses) | 512 | | Takma adları yönet | 8388608 |
| Üyeleri sağırlaştır (ses) | 1024 | | Etkinlikleri yönet | 16777216 |
| Üyeleri taşı (ses) | 2048 | | Konu oluştur | 33554432 |
| Davet oluştur | 4096 | | Webhook'ları yönet | 67108864 |
| Kanalları yönet | 8192 | | Sesli okunan mesaj (`tts`) | 134217728 |

Bot başkalarının mesaj içeriğini, üye olaylarını ya da çevrimiçi durumlarını alacaksa **Bot** sekmesinden ilgili [ayrıcalıklı olay gruplarını](#olay-grupları-intents) aç.

Bot sunucuda sıradan bir üye gibidir: rolleri, kanal izinleri, zaman aşımı ve yavaş mod ona da uygulanır. Sunucunun kuralları varsa bot yazmadan önce `POST /api/servers/:serverId/accept-rules` ile kabul etmelidir. Botu çıkarmak için üyeyi atmak yeterlidir.

## Kimlik doğrulama

Her istekte anahtarı `Authorization` başlığında gönder:

```
Authorization: Bot <anahtar>
```

Anahtarı kimseyle paylaşma ve kodun içine gömme; ortam değişkeninde tut. Geçersiz anahtar `401` döner. Aynı IP'den çok sayıda hatalı deneme bir süre `429` ile engellenir.

Botların yapamadıkları: şifreyle giriş, arkadaşlık istekleri, engelleme, özel mesajlar ve DM aramaları, sunucu oluşturma, davet linkiyle katılma, başka bot ekleme, sunucu sahipliği, uygulama yönetimi, slash komutu çalıştırma, veri indirme, hesap silme ve yönetici sayfaları. Bu istekler `403` döner. `/api/bots/@me/...` uç noktaları ise yalnızca bot anahtarıyla çalışır.

## SDK

`@sisoda/sdk`, Node.js 20 ve üstü için TypeScript kütüphanesidir: hız sınırlarını kendisi yöneten tipli REST çağrıları, olay seçimli gerçek zamanlı bağlantı, uygulama komutları, etkileşim yanıtları ve [etkileşim adresi](#etkileşim-adresi) imza kontrolü. Tek bağımlılığı `socket.io-client`. Sisoda deposunun dışında aynı kütüphaneyi tek dosya olarak indir: [sisoda-bot.mjs]({{origin}}/sdk/sisoda-bot.mjs), sonra `./sisoda-bot.mjs`'den içe aktar.

```js
import { createBot, Intent, optionValues } from '@sisoda/sdk';

const bot = createBot({
  origin: '{{origin}}',
  token: process.env.SISODA_BOT_TOKEN,
  intents: Intent.SERVERS | Intent.SERVER_MESSAGES,
  ready: ({ user, serverIds, recovered }) => console.log(recovered ? 'Kaçan olaylar alındı' : `${user.username}, ${serverIds.length} sunucuda`),
  interaction: async (interaction, replies) => {
    if (interaction.command?.name === 'zar') {
      const { yuz = 6 } = optionValues(interaction);
      await replies.reply(`${1 + Math.floor(Math.random() * yuz)}`);
    }
    if (interaction.command?.type === 'message') {
      await replies.reply({ content: `Yazan: ${interaction.command.target.message.author?.username}`, ephemeral: true });
    }
  },
});
await bot.commands.set([
  { name: 'zar', description: 'Zar atar', options: [{ name: 'yuz', description: 'Kaç yüzlü', type: 'integer', minValue: 2, maxValue: 100 }] },
  { type: 'message', name: 'Kim yazdı' },
]);
bot.on('member:joined', ({ member }) => console.log('katıldı', member.user.username));
```

- `replies` içinde `reply`, `defer`, `update`, `deferUpdate`, `showModal`, `autocomplete`, `getReply`, `editReply`, `deleteReply`, `followUp`, `editFollowUp` ve `deleteFollowUp` var.
- `bot.commands` içinde `list`, `set`, `create`, `edit` ve `delete` var; bir sunucunun komutları için son argüman olarak sunucu kimliğini ver.
- Mesajlar için `bot.send`, `bot.edit`, `bot.remove`, `bot.react` ve `bot.typing`, botun durumu için `bot.setPresence({ status, customStatus })`; her uç nokta için `bot.rest.get/post/put/patch/delete(yol, gövde, { reason, query })` (`/api/v1` öneki eklenir, `reason` `X-Audit-Log-Reason` başlığı olur).
- [Hız sınırı kovası](#hız-sınırları) dolunca istek bekler, `429` gelirse yeniden denenir. Hatalar `status`, `code` ve `fields` alanlı `SisodaApiError` olarak gelir.
- API'nin bütün tipleri (`Message`, `Interaction`, `BotCommand`, olay yükleri...) dışa aktarılır; `bot.on` her olay için tiplidir.
- Slash, kişi ve mesaj komutu, düğme ve form içeren örnek bot `examples/sdk-bot` klasöründe.

## Gerçek zamanlı olaylar

Socket.IO ile bağlan; anahtarı ve istediğin [olay gruplarını](#olay-grupları-intents) `auth` içinde gönder:

```js
import { io } from 'socket.io-client';

const socket = io('{{origin}}', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: { token: process.env.SISODA_BOT_TOKEN, intents: (1 << 0) | (1 << 9) },
});
socket.on('connect_error', (err) => console.error('Bağlanılamadı:', err.message));
socket.on('ready', ({ user, serverIds, intents }) => console.log('hazır', user.username, serverIds.length));
socket.on('message:created', ({ serverId, message }) => console.log(message.channelId, message.content));
```

Her bağlantının ilk olayı `ready`'dir: `{ user, application: { id }, serverIds, intents, recovered }`. `connect_error` mesajları: `UNAUTHORIZED` (anahtar yanlış ya da yenilenmiş), `INVALID_INTENTS` (bilinmeyen bit), `DISALLOWED_INTENTS` (açılmamış ayrıcalıklı olay grubu). Anahtar yenilenirse bağlantı kapanır. Bağlı olan bot **çevrimiçi** görünür.

**Kalp atışı ve kaldığı yerden devam**: Socket.IO 25 saniyede bir yoklar, 20 saniye yanıt gelmezse bağlantıyı düşürür; `socket.io-client` kendiliğinden yeniden bağlanır. Kopukluk 2 dakikadan kısa sürdüyse ve anahtar değişmediyse o arada kaçan olaylar sırasıyla, `ready`'den önce teslim edilir (`recovered: true`, `socket.recovered` de `true`). Yoksa bot elinde tuttuğu durumu REST'ten yeniden almalıdır; kaçan mesajlar için `GET /api/channels/:channelId/messages?after=<sonGörülenMesajId>` kullanılır. Bot o arada çıkarıldığı sunucuların olaylarını almaz.

**Parçalama (sharding)** gerekmez: bir bot en fazla 100 sunucuda olabilir ve tek bağlantı hepsini taşır.

### Olay grupları (intents)

`intents` bu bitlerin toplamıdır (Discord'dakilerle aynı). Verilmezse bot izinli olduğu bütün grupları alır. Bir gruba bağlı olmayan olaylar her zaman gelir: `ready`, `interaction:create`, `server:joined`, `server:left`, `server:deleted`.

| Grup | Bit | Olaylar |
| --- | --- | --- |
| `SERVERS` | 1 | `server:updated`, `server:layout`, `server:roles`, `server:permissions`, `thread:*`, `forumPost:upserted`, `forum:updated`, `boardCard:*`, `board:columns`, `stage:*` |
| `SERVER_MEMBERS` (ayrıcalıklı) | 2 | `member:joined`, `member:updated`, `member:left`, `user:updated` |
| `SERVER_MODERATION` | 4 | `ban:added`, `ban:removed`, `auditLog:created` |
| `SERVER_EXPRESSIONS` | 8 | `emojis:updated`, `stickers:updated`, `soundboard:updated` |
| `SERVER_WEBHOOKS` | 32 | `webhooks:updated` |
| `SERVER_INVITES` | 64 | `invite:created`, `invite:deleted` |
| `SERVER_VOICE_STATES` | 128 | `voice:state`, `soundboard:played`, `focus:state`, `activity:state` |
| `SERVER_PRESENCES` (ayrıcalıklı) | 256 | `presence:updated` |
| `SERVER_MESSAGES` | 512 | `message:created`, `message:updated`, `message:deleted` |
| `SERVER_MESSAGE_REACTIONS` | 1024 | `reaction:updated` |
| `SERVER_MESSAGE_TYPING` | 2048 | `typing:started` |
| `MESSAGE_CONTENT` (ayrıcalıklı) | 32768 | Kendi olayı yok; aşağıya bak |
| `SERVER_SCHEDULED_EVENTS` | 65536 | `event:upserted`, `event:reminder`, `event:rsvp` |
| `SERVER_MESSAGE_POLLS` | 16777216 | `poll:updated` |

**Ayrıcalıklı gruplar** Geliştirici Portalı'nda uygulamanın **Bot** sekmesinden açılır; yükleme sayfası açık olanları botu ekleyen kişiye gösterir. Kapatılan grup açık bağlantılara hemen uygulanır. Olay grupları gelmeden önce oluşturulmuş uygulamalarda üçü de açıktır.

**`MESSAGE_CONTENT`** kapalıyken başkalarının mesajları bota (bağlantıda ve `GET .../messages`, tek mesaj ve sabitlenenler isteklerinde) `content`, `embeds`, `richEmbeds`, `attachments`, `components` ve `poll` alanları boşaltılmış, `replyTo` ve `forward` içerikleri çıkarılmış olarak gelir. Botun kendi mesajları, botu etiketleyen mesajlar, etkileşimdeki bileşen mesajı ve mesaj komutunun hedefi her zaman tam gelir.

### Olaylar

| Olay | Yük |
| --- | --- |
| `interaction:create` | Bir üye botun komutunu çalıştırdı ya da düğmesine bastı; bkz. [Etkileşimler](#etkileşimler) |
| `message:created`, `message:updated` | `{ serverId, message }` |
| `message:deleted` | `{ serverId, channelId, messageId }` (toplu silmede mesaj başına bir tane) |
| `reaction:updated` | `{ serverId, channelId, messageId, reactions: [{ emoji, burst, count, userIds }] }` |
| `typing:started` | `{ serverId, channelId, userId }` |
| `poll:updated` | `{ serverId, channelId, messageId, poll }` |
| `thread:upserted`, `thread:deleted` | `{ serverId, thread }`, `{ serverId, threadId, parentId }` |
| `forumPost:upserted`, `forum:updated` | Forum gönderisi açıldı ya da başlığı, etiketleri, kilidi, sabitlemesi değişti (`{ serverId, post }`); forumun kuralları, etiketleri ya da varsayılanları değişti (`{ serverId, forum }`). Gönderinin silinmesi ve yanıt sayısı `thread:deleted` ve `thread:upserted` ile gelir |
| `boardCard:upserted`, `boardCard:moved`, `boardCard:deleted`, `board:columns` | Pano kartı açıldı ya da değişti (`{ serverId, card }`); taşındı (`{ serverId, card, columns: [{ id, cardIds }] }`, dokunulan sütunların yeni sırası); silindi (`{ serverId, channelId, cardId }`); sütunlar değişti (`{ serverId, channelId, columns }`) |
| `server:joined`, `server:left` | Bot bir sunucuya eklendi (`{ server }`) ya da çıkarıldı (`{ serverId }`) |
| `server:updated`, `server:deleted` | `{ server }`, `{ serverId }` |
| `server:layout` | `{ serverId, categories, channels }`: botun gördüğü kanal düzeni |
| `server:roles`, `server:permissions` | Roller (`{ serverId, roles }`) ya da izinler değişti; izin değişince sunucu ayrıntısını yeniden al |
| `member:joined`, `member:updated`, `member:left` | `{ serverId, member }`, `{ serverId, member }`, `{ serverId, userId }` |
| `user:updated`, `presence:updated` | `{ user }`, `{ userId, presence, customStatus }` |
| `ban:added`, `ban:removed` | `{ serverId, user, reason }`, `{ serverId, user }`; yalnızca **Üyeleri yasakla** izni olan botlara |
| `auditLog:created` | `{ serverId, entry }`: [denetim kaydına](#denetim-kaydı) yeni kayıt; yalnızca **Denetim kaydını gör** izni olan botlara |
| `invite:created`, `invite:deleted` | `{ serverId, invite }`, `{ serverId, inviteId, code }`; yalnızca **Sunucuyu yönet** izni olan botlara |
| `webhooks:updated` | `{ serverId, channelId }`: kanalın bir webhook'u oluştu, değişti ya da silindi; yalnızca **Webhook'ları yönet** izni olan botlara |
| `emojis:updated` | `{ serverId, emojis }` |
| `stickers:updated`, `soundboard:updated` | `{ serverId, stickers }`, `{ serverId, sounds }` |
| `soundboard:played` | `{ serverId, channelId, userId, sound }`: botun bağlı olduğu ses kanalında biri ses panelinden ses çaldı |
| `event:upserted`, `event:reminder` | `{ event }`: etkinlik oluştu ya da değişti / botun katılacağı etkinlik başlamak üzere |
| `event:rsvp` | `{ serverId, eventId, userId, going, status, waitlisted }`: biri etkinliğe yanıt verdi (`GOING`, `MAYBE`, `NOT_GOING`) ya da yanıtını geri aldı (`status: null`); `going` yer ayrılmış katılımcı demek, dolu etkinlikte `GOING` diyen yedek listeye girer (`waitlisted: true`) |
| `voice:state` | `{ serverId, channelId, participants, status, activeSince }`: ses kanalındakiler, kanalın durumu ve odanın açıldığı an |
| `activity:state` | `{ serverId, channelId, activity }`: ses kanalındaki etkinlik (birlikte izleme, Dört Taş, Çiz Bil); `null` bitti demek |
| `stage:state` | `{ serverId, channelId, live, speakerIds, hands, invitedIds }`: sahne kanalının konusu (`live` canlı değilken `null`), konuşmacıları, el kaldıranlar ve bekleyen konuşma davetleri |

Bot kendi gönderdiği mesajları da `message:created` olarak alır; döngüye girmemek için `message.author?.bot` olan mesajları yoksay. Yazmak için bağlantıya değil REST uç noktalarına istek atılır; tek istisna `socket.emit('typing:start', { channelId })` ile "yazıyor…" göstermektir. Botun durumu ve özel durumu `PATCH /api/users/me` ile ayarlanır.

Bir `message` nesnesinin başlıca alanları: `id`, `channelId`, `author` (`{ id, username, avatarUrl, bot }` ya da webhook mesajlarında `null`), `content`, `createdAt`, `editedAt`, `replyTo`, `attachments`, `reactions`, `mentionIds`, `mentionRoleIds` (etiketlenen roller), `embeds` (link önizlemeleri), `richEmbeds` ([embed'ler](#embedler)), `components` ([bileşenler](#bileşenler)), `interaction` (komut yanıtıysa `{ commandName, user }`), `webhook` (`{ id, name, avatarUrl }`), `poll`, `thread`, `forward`, `publishedAt`, `crosspost` ([duyuru kanalları](#duyuru-kanalları)), `silent`, `suppressEmbeds` ve `tts` ([bahsetmeler ve bayraklar](#bahsetmeler-ve-bayraklar)). Resim eklerinde `description` alt metindir (yoksa `null`). Discord'dan içe aktarılan mesajlarda `webhook` asıl yazarın adını taşır (`id` `null`) ve `imported` alanı `{ reactions: [{ emoji, count }] }` olarak gelir; diğer mesajlarda bu alan yoktur.

Çıkartmalı bir mesajda `sticker` `{ id, name, url }` olur (diğerlerinde `null`). Çıkartma sunucudan silindiyse `id` ve `url` `null` olur, `name` kalır; istemciler yerine "Çıkartma silindi" gösterir. Çıkartma göndermek için mesaja `stickerId` ekle; yazıyla birlikte ya da tek başına gönderilebilir. Çıkartmalar yalnızca kendi sunucusunun kanallarında kullanılabilir (DM'lerde ve başka sunucularda `400` döner).

İletilen bir mesajda `forward` doludur (diğer mesajlarda `null`): `{ content, author, webhookName, createdAt, sourceChannelName, sourceServerName, source, attachments }`. `content` ve `attachments` iletilen mesajın o anki kopyasıdır; asıl mesaj sonradan düzenlense ya da silinse de değişmez. Kopyadaki bahsetmeler düz `@ad` yazısına çevrilir ve kimseyi etiketlemez. `source` `{ serverId, channelId, parentId, messageId }` asıl mesajın yeridir (konularda `parentId` dolu); bir DM'den sunucu kanalına iletilince `null`. İleten kişinin kendi notu mesajın `content` alanındadır ve boş olabilir; iletilen eklerin hepsi `forward.attachments` içindedir, mesajın kendi `attachments` alanı boş kalır.

## REST uç noktaları

| İstek | Ne yapar |
| --- | --- |
| `GET /api/users/me` | Botun kendi hesabı |
| `PATCH /api/users/me` | Durum, özel durum ve hakkında (ad ve görünüm sahibinden değişir, başka alan `403` döner): `{ "status": "ONLINE" \| "IDLE" \| "DND" \| "INVISIBLE", "customStatus": { "text": "/yardım yaz", "expiresInMinutes": null }, "about": "..." }` |
| `GET /api/servers` | Botun üye olduğu sunucular |
| `GET /api/servers/:serverId` | Sunucu ayrıntısı: kategoriler, botun görebildiği kanallar, roller ve her kanaldaki izinleri |
| `POST /api/servers/:serverId/accept-rules` | Sunucu kurallarını kabul eder |
| `GET /api/servers/:serverId/members` | Üye listesi (rolleri, takma adları, çevrimiçi durumları) |
| `GET /api/servers/:serverId/members/:userId` | Tek üye: `{ member }`; sunucuda değilse `404` |
| `GET /api/servers/:serverId/roles` | Roller |
| `GET /api/servers/:serverId/emojis` | Sunucuya özel emojiler |
| `GET /api/servers/:serverId/stickers` | Sunucunun çıkartmaları: `{ stickers: [{ id, name, emoji, description, url, animated }] }` |
| `GET /api/servers/:serverId/soundboard` | Ses paneli sesleri: `{ sounds: [{ id, name, emoji, volume, url, durationMs }] }` |
| `GET /api/soundboard/defaults` | Sisoda'nın her sunucuda çalınabilen kendi sesleri, aynı biçimde; `serverId` alanları `null` |
| `PATCH /api/servers/:serverId/members/me/nickname` | Botun takma adı: `{ "nickname": "Hakem" }` |
| `GET /api/channels/:channelId/messages?before=<mesajId>&limit=50` | Mesajlar, en yeniden geriye (en fazla 100); `after=<mesajId>` verilen mesajdan sonrakileri ileri doğru getirir. Her iki durumda da liste eskiden yeniye sıralıdır ve `hasMore` o yönde devamı olup olmadığını söyler |
| `GET /api/channels/:channelId/messages/:messageId` | Tek bir mesaj |
| `POST /api/channels/:channelId/messages` | Mesaj gönderir: `{ "content", "replyToId", "stickerId", "attachmentIds", "embeds", "components", "allowedMentions", "silent", "suppressEmbeds", "tts" }` |
| `PATCH /api/channels/:channelId/messages/:messageId` | Botun kendi mesajını düzenler; gönderilmeyen alanlar olduğu gibi kalır |
| `DELETE /api/channels/:channelId/messages/:messageId` | Mesaj siler (başkasınınki için **Mesajları yönet** gerekir) |
| `PUT` / `DELETE /api/channels/:channelId/messages/:messageId/reactions/:emoji` | Botun tepkisini ekler / kaldırır (emoji URL'de kodlanmış olmalı; `.../:emoji/@me` de çalışır). Özel emojiler `<:ad:kimlik>` biçiminde yazılır; `?burst=true` süper tepki ekler (süper tepkiler `reactions` içinde `burst: true` ile ayrı listelenir) |
| `GET /api/channels/:channelId/messages/:messageId/reactions/:emoji?after=<userId>&limit=25&burst=` | O emojiyle tepki verenler: `{ users }` (sayfa başına en fazla 100; `burst=true` yalnızca süper, `false` yalnızca normal tepkiler) |
| `DELETE .../reactions/:emoji/:userId`, `DELETE .../reactions/:emoji/all`, `DELETE .../reactions` | Başkasının tepkisini, o emojideki bütün tepkileri, mesajdaki bütün tepkileri kaldırır (**Mesajları yönet**) |
| `PUT` / `DELETE /api/channels/:channelId/messages/:messageId/pin` | Sabitler / kaldırır (**Mesajları yönet**) |
| `GET /api/channels/:channelId/pins` | Sabitlenmiş mesajlar |
| `POST /api/channels/:channelId/polls` | Anket: `{ "question", "options": ["..."], "multiple": false, "durationHours": 24 }` |
| `POST /api/channels/:channelId/messages/:messageId/forward` | Mesajı en fazla 5 yere iletir: `{ "channelIds": ["..."], "comment": "..." }` (`comment` isteğe bağlı). Her hedefte mesaj gönderme izni (ekler varsa dosya gönderme izni de) gerekir; biri reddedilirse hiçbir yere gönderilmez. Yanıt `{ messages }` |
| `POST /api/channels/:channelId/messages/:messageId/threads` | Mesajdan konu açar: `{ "name": "..." }`; konu bir kanal gibi kullanılır |
| `POST /api/channels/:channelId/threads` | Mesajsız, boş bir konu açar: `{ "name": "..." }` |
| `GET /api/channels/:channelId/threads` | Kanaldaki konular |
| `PATCH /api/threads/:threadId` | Konuyu değiştirir: `{ "name", "archived", "locked" }`; forum gönderilerinde ayrıca `{ "tagIds": ["..."], "pinned" }`. Açan kişi ad, etiket ve kilidi değiştirebilir; kilidi açmak, sabitlemek ve moderatörlere özel etiketler **Mesajları yönet** ya da **Kanalları yönet** ister |
| `GET /api/channels/:channelId/forum` | Forumun kuralları (`guidelines`), etiketleri (`tags: [{ id, name, emoji, moderated }]`), `defaultSort` (`LATEST_ACTIVITY` \| `CREATION_DATE`), `defaultLayout` (`LIST` \| `GALLERY`) ve `requireTag` |
| `GET /api/channels/:channelId/posts?sort=&tagIds=a,b&q=&offset=0` | Forum gönderileri, 25'er; sabitlenenler önce. `tagIds` etiketlerden birini taşıyanları, `q` başlıkta ve gönderilerde arar |
| `GET /api/channels/:channelId/posts/:postId` | Tek gönderi: konu bilgileri, `author`, `tagIds`, `pinned`, `preview`, `thumbnail` |
| `POST /api/channels/:channelId/posts` | Gönderi açar: `{ "title", "content", "tagIds", "attachmentIds" }`. Dosyaları önce forum kanalına yükle. **Mesaj gönder** ve **Konu aç** gerekir, yavaş mod forumda da geçerlidir. Gönderi bir konudur: yanıtlar `POST /api/channels/:postId/messages` ile gider |
| `GET /api/channels/:channelId/board?archived=false` | Panonun sütunları (`columns: [{ id, name }]`, son sütun "bitti" sütunudur) ve kartları: `{ id, columnId, position, title, description, assigneeIds, dueAt, labels: [{ name, color }], creatorId, threadId, commentCount, archived }` |
| `POST /api/channels/:channelId/board/cards` | Kart açar: `{ "columnId", "title", "description", "assigneeIds", "dueAt", "labels" }`. En fazla 5 kişi ve 5 etiket; etiket rengi rol renklerinden biri olmalı. **Mesaj gönder** gerekir |
| `PATCH /api/channels/:channelId/board/cards/:cardId` | Kartı değiştirir (aynı alanlar ve `archived`). Yeni atananlara kartın konusunda bir bahsetme ve bildirim gider. Arşivlemek kartı açan kişiye ya da **Mesajları yönet** iznine bağlıdır |
| `POST /api/channels/:channelId/board/cards/:cardId/move` | `{ "columnId", "index" }`: sütundaki arşivlenmemiş kartlar arasında sıra. Aynı panodaki taşımalar sırayla işlenir |
| `DELETE /api/channels/:channelId/board/cards/:cardId` | Kartı ve konusunu siler; kartı açan kişi ya da **Mesajları yönet** |
| `POST /api/channels/:channelId/board/cards/:cardId/comments` | Karta yorum: `{ "content" }`. Kartın konusu yoksa açılır; sonraki yorumlar `POST /api/channels/:threadId/messages` ile de gider |
| `PUT /api/channels/:channelId/board/columns` | Sütunların tam listesi, sırasıyla: `{ "columns": [{ "id"?, "name" }] }`, 1 ile 10 arası. Kaldırılan sütunların kartları ilk sütunun sonuna geçer. **Kanalları yönet** gerekir |
| `POST /api/channels/:channelId/messages/:messageId/crosspost` | Duyuru kanalındaki mesajı takip eden kanallara yayınlar; bkz. [Duyuru kanalları](#duyuru-kanalları) |
| `GET` / `PUT` / `POST /api/bots/@me/commands`, `GET` / `PATCH` / `DELETE .../commands/:commandId` | Genel komutlar; tek sunucu için aynısı `/api/bots/@me/servers/:serverId/commands` altında. Bkz. [Slash komutları](#slash-komutları) |
| `GET /api/servers/:serverId/events/:eventId/users` | Etkinliğe katılacaklar: `{ users }`; `?status=MAYBE`, `NOT_GOING` ya da `WAITLIST` (sırasıyla) diğer yanıtları listeler |

Bot, yetkisi olan bir üyenin yapabildiği yönetim işlerini de yapar. Her istek botun rolündeki izni ister ve bot yalnızca kendi en yüksek rolünün altındaki üyelere işlem yapabilir:

| İstek | Ne yapar | İzin |
| --- | --- | --- |
| `POST /api/channels/:channelId/attachments` | Dosya yükler (`multipart/form-data`, alan adı `file`, en fazla 25 MB); dönen `attachment.id` değerlerini mesajda `attachmentIds` ile gönder (en fazla 10) | Dosya ekle |
| `POST /api/channels/:channelId/messages/bulk-delete` | Kanaldaki son mesajları (`{ "count": 50 }`, en fazla 100) ya da verilenleri (`{ "messageIds": ["..."] }`, 2-100, hepsi bu kanalda) siler; `{ deleted }` döner | Mesajları yönet |
| `DELETE /api/servers/:serverId/members/:userId` | Üyeyi atar | Üyeleri at |
| `GET /api/servers/:serverId/bans`, `PUT` / `DELETE /api/servers/:serverId/bans/:userId` | Yasaklar: `{ "reason": "...", "deleteMessagesHours": 0 }` (en fazla 168) / yasağı kaldırır | Üyeleri yasakla |
| `PUT /api/servers/:serverId/members/:userId/timeout` | Zaman aşımı: `{ "minutes": 60, "reason": "..." }`; `"minutes": null` kaldırır | Zaman aşımı ver |
| `PATCH /api/servers/:serverId/members/:userId/nickname` | Üyenin takma adı | Takma adları yönet |
| `PUT` / `DELETE /api/servers/:serverId/members/:userId/roles/:roleId` | Rol verir / alır | Rolleri yönet |
| `POST /api/servers/:serverId/roles`, `PATCH` / `DELETE .../roles/:roleId` | Rol oluşturur, düzenler, siler | Rolleri yönet |
| `POST /api/servers/:serverId/channels`, `PATCH` / `DELETE .../channels/:channelId` | Kanal oluşturur (`{ "name", "type": "TEXT" \| "ANNOUNCEMENT" \| "VOICE" \| "STAGE" \| "FORUM" \| "MEDIA" \| "BOARD", "categoryId" }`), düzenler, siler; kategoriler için `/categories` | Kanalları yönet |
| `PATCH /api/channels/:channelId/forum` | Forum ayarları; gönderilen alanlar değişir, `tags` tam listedir (var olanlar `id` ile, listede olmayanlar silinir, en fazla 20) | Kanalları yönet |
| `POST /api/servers/:serverId/emojis`, `PATCH` / `DELETE .../emojis/:emojiId` | Emoji yükler (`multipart/form-data`: resim `emoji`, alan `name`; en fazla 512 KB, sunucu başına 100), yeniden adlandırır (`{ "name" }`), siler | Emoji, çıkartma ve sesleri yönet |
| `POST /api/servers/:serverId/stickers`, `PATCH` / `DELETE .../stickers/:stickerId` | Çıkartma yükler (`multipart/form-data`: resim `sticker`, alanlar `name`, `emoji`, `description`; PNG, APNG, WebP veya GIF, en fazla 512 KB, sunucu başına 30), düzenler (`{ "name", "emoji", "description" }`), siler | Emoji, çıkartma ve sesleri yönet |
| `POST /api/servers/:serverId/soundboard`, `PATCH` / `DELETE .../soundboard/:soundId` | Ses yükler (`multipart/form-data`: dosya `sound`, alanlar `name`, `emoji`, `volume` 0-1; MP3, OGG, WAV veya M4A, en fazla 1 MB ve 5 saniye, sunucu başına 24), düzenler, siler | Emoji, çıkartma ve sesleri yönet |
| `POST /api/voice/:channelId/soundboard` | Bağlı olduğun ses kanalında ses çalar: `{ "soundId" }`. Kişi başına 3 saniyede bir; sunucuda susturulmuşken ya da sağırlaştırılmışken `403` | Konuş |
| `GET` / `POST /api/servers/:serverId/events`, `PATCH` / `DELETE .../events/:eventId` | Etkinlikleri listeler, oluşturur, düzenler, siler | Etkinlikleri yönet (listeleme hariç) |
| `GET /api/servers/:serverId/audit-log?before=<kayıtId>&actorId=&action=` | Denetim kaydı, sayfa başına 50 | Denetim kaydını gör |
| `GET` / `POST /api/servers/:serverId/invites`, `DELETE .../invites/:inviteId` | Davetler (`{ "maxUses", "expiresInMinutes", "channelId" }`) | Davet oluştur (başkalarınınki için Sunucuyu yönet) |
| `GET` / `PUT /api/channels/:channelId/overwrites`, `DELETE .../overwrites/:overwriteId` (ve `/api/categories/:categoryId/overwrites`) | Kanal ya da kategori izin istisnaları: `{ "roleId" ya da "userId", "allow", "deny" }` (ondalık bitler) | Kanalları yönet ve Rolleri yönet |
| `GET /api/servers/:serverId/webhooks`, `POST /api/channels/:channelId/webhooks`, `GET` / `PATCH` / `DELETE /api/webhooks/:webhookId`, `PUT` / `DELETE .../avatar` | Webhook'lar; bkz. [Webhook'lar](#webhooklar) | Webhook'ları yönet |
| `POST /api/voice/:channelId/token` | Ses kanalının oda anahtarı: `{ token }` | Bağlan |

Oda anahtarıyla bir LiveKit istemcisi (`livekit-client` ya da sunucu tarafı SDK'ları) `{{origin}}/livekit` adresine (`https` yerine `wss` ile) bağlanıp ses yayınlayabilir; müzik ya da duyuru botu bu yolla yazılır.

Sahne kanallarında (`STAGE`) aynı uç nokta kullanılır, ama bot dinleyici olarak katılır ve anahtarı yayın izni taşımaz. Bota **Üyeleri sustur** ve **Üyeleri taşı** izinlerini (ikisi birden, sunucuda ya da o kanalda) verirsen sahne moderatörü olur ve boş konuşmacı yeri varsa konuşmacı olarak katılır. Moderatör bot sahneyi `POST /api/stages/:channelId/start` (`{ "topic", "notify" }`) ile başlatıp `DELETE /api/stages/:channelId` ile bitirebilir; dinleyiciyi `POST /api/stages/:channelId/speakers/:userId` ile konuşmaya davet eder, `DELETE` ile dinleyicilere geri alır. Moderatör olmayan bot `PUT /api/stages/:channelId/hand` (`{ "raised": true }`) ile el kaldırır ve davet gelince (`stage:state` içindeki `invitedIds`) `POST /api/stages/:channelId/invitation` (`{ "accept": true }`) ile konuşmacı olur; LiveKit yayın izni bağlantı sürerken açılır.

Mesaj içeriği en fazla 4000 karakterdir ve basit markdown destekler (kalın, italik, kod, bağlantı, `||spoiler||`). Kullanıcıdan bahsetmek için içerikte `<@kullanıcıId>`, rolden bahsetmek için `<@&rolId>` yaz; yalnızca kanalı görebilenler bildirim alır. Rolde "Herkes bu rolden bahsedebilsin" (`mentionable: true`) kapalıysa, `@everyone`, `@here` ve rollerin hepsi için bota **@everyone, @here ve tüm rollerden bahset** izni gerekir; izin yoksa `<@&rolId>` yine rol olarak görünür ama kimseye bildirim gitmez. Rol nesnesindeki `mentionable` alanı bunu gösterir, `POST`/`PATCH .../roles` ile ayarlanır.

## Denetim kaydı

Yönetim ve moderasyon istekleri (atma, yasaklama, zaman aşımı, roller, kanallar, moderatörün sildiği mesajlar, webhook'lar, emojiler, davetler...) sunucunun denetim kaydına yazılır. Sebebi `X-Audit-Log-Reason` başlığında, URL'de kodlanmış (`encodeURIComponent`) ve en fazla 512 karakter olarak gönder; kaydın `details.reason` alanına yazılır ve sunucu ayarlarında görünür. Yasaklamada gövdede sebep yoksa bu başlık yasağın sebebi de olur.

```sh
curl -X DELETE '{{origin}}/api/v1/servers/<serverId>/members/<userId>' \
  -H "Authorization: Bot $SISODA_BOT_TOKEN" -H "X-Audit-Log-Reason: $(node -p 'encodeURIComponent(\"spam\")')"
```

**Denetim kaydını gör** izni olan botlar her yeni kaydı `auditLog:created` olarak alır (`SERVER_MODERATION` grubu).

## Bahsetmeler ve bayraklar

Bot mesajları, etkileşim yanıtları ve düzenlemeler şu alanları alır:

- `allowedMentions`: mesajın kimleri etiketleyebileceği. Mesajda verilmezse `<@kullanıcıId>` ile anılan herkes ve `<@&rolId>` ile anılan roller (izin varsa `@everyone`/`@here` da) etiketlenir; etkileşim yanıtları yalnızca anılan kişileri etiketler. `{ "parse": ["users", "roles", "everyone"] }` kendiliğinden etiketleyen türleri, `{ "users": ["<id>"] }` yalnızca o kişileri, `{ "roles": ["<rolId>"] }` yalnızca o rolleri (her biri en fazla 100, aynı tür `parse` içindeyken verilemez) etiketler, `{ "parse": [] }` kimseyi etiketlemez. `"repliedUser": false` yanıtlanan mesajın yazarına bildirim göndermeden yanıtlar; verilmezse o yazar etiketlenmiş sayılır. `mentionIds` içinde yalnızca etiketlenen kişiler (yanıtlanan yazar dahil), `mentionRoleIds` içinde etiketlenen roller olur. Rol bahsetmelerini sunucuda susturan üyeler ("Tüm rol bahsetmelerini sustur") bildirim almaz.
- `silent: true`: etiketlenenlere anlık bildirim ve ses gitmez; bahsetme yine sayılır.
- `suppressEmbeds: true`: link önizlemesi oluşmaz; düzenlerken açılıp kapatılabilir.
- `tts: true`: metin okumayı açmış kişilerin uygulaması mesajı sesli okur. Sunucu kanallarında "Sesli okunan mesaj" izni gerekir.

## Embed'ler

Embed, mesajın altında görünen renkli kenarlı bir karttır. Botlar ve webhook'lar mesaj başına en fazla 10 embed gönderebilir; embed varsa `content` boş olabilir.

```json
{
  "content": "",
  "embeds": [
    {
      "title": "Haftalık skor tablosu",
      "url": "https://ornek.com/skor",
      "description": "**3 oyun** oynandı. Tebrikler!",
      "color": "#d9a55b",
      "author": { "name": "Oyun Botu", "iconUrl": "https://ornek.com/ikon.png" },
      "fields": [
        { "name": "1. ali", "value": "12 puan", "inline": true },
        { "name": "2. ayşe", "value": "9 puan", "inline": true }
      ],
      "thumbnailUrl": "https://ornek.com/kupa.png",
      "imageUrl": "https://ornek.com/grafik.png",
      "footer": { "text": "Her pazartesi sıfırlanır" },
      "timestamp": "2026-11-07T12:00:00Z"
    }
  ]
}
```

| Alan | Sınır |
| --- | --- |
| `title` | 256 karakter |
| `description` | 4096 karakter, mesajlar gibi markdown |
| `url`, `author.url` | Başlığı ve yazar adını bağlantı yapar |
| `color` | `#rrggbb`; sol kenarın rengi |
| `author.name` | 256 karakter |
| `fields` | En fazla 25; `name` 256, `value` 1024 karakter. `inline: true` olanlar yan yana dizilir |
| `imageUrl`, `thumbnailUrl`, `author.iconUrl`, `footer.iconUrl` | Resim adresleri |
| `footer.text` | 2048 karakter |
| `timestamp` | ISO 8601 zaman; altbilginin yanında gösterilir |

Bütün embed'lerdeki başlık, açıklama, alanlar, yazar ve altbilgi metinlerinin toplamı en fazla 6000 karakterdir. Bütün adresler `https://` ile başlamalı ve herkese açık bir alan adına gitmelidir. Resimler gönderildiği anda Sisoda'nın kendi deposuna kopyalanır ve oradan gösterilir (en fazla 5 MB, PNG/JPEG/WebP/GIF, 640 piksele küçültülür); indirilemeyen resim embed'den düşer. Aynı adres 24 saat boyunca yeniden indirilmez.

Mesajdaki `richEmbeds` alanı, gönderdiğin embed'i resim adresleri Sisoda'daki kopyalarla değişmiş olarak verir: `image` ve `thumbnail` `{ url, width, height }`, `author.iconUrl` ve `footer.iconUrl` ise kopyanın adresidir.

## Bileşenler

Bileşenler mesajın altındaki düğmeler ve seçim menüleridir. Yalnızca botlar gönderebilir; webhook'lar yalnızca link düğmesi gönderebilir, kullanıcıların gönderdiği bileşenler yok sayılır. Bir mesajda en fazla 5 satır olur; bir satırda en fazla 5 düğme ya da tek bir seçim menüsü bulunur.

```json
{
  "content": "Seçimini yap:",
  "components": [
    {
      "components": [
        { "type": "button", "style": "primary", "label": "Taş", "emoji": "🪨", "customId": "tkm:tas" },
        { "type": "button", "style": "secondary", "label": "Kağıt", "customId": "tkm:kagit" },
        { "type": "button", "style": "link", "label": "Kurallar", "url": "https://ornek.com/kurallar" }
      ]
    },
    {
      "components": [
        {
          "type": "select",
          "customId": "zorluk",
          "placeholder": "Zorluk seç",
          "options": [
            { "label": "Kolay", "value": "kolay", "description": "1-10 arası" },
            { "label": "Zor", "value": "zor" }
          ],
          "minValues": 1,
          "maxValues": 1
        }
      ]
    }
  ]
}
```

**Düğme**: `style` `primary`, `secondary`, `success`, `danger` ya da `link` olur. `label` (80 karakter) ya da `emoji` (tek bir Unicode emoji) gerekir. Link düğmesinde `url` (https), diğerlerinde `customId` (100 karakter) bulunur. `disabled: true` düğmeyi soluk ve tıklanmaz yapar.

**Seçim menüsü**: `customId`, `placeholder` (150 karakter), `options` (1-25 seçenek; `label` ve `value` 100, `description` 100 karakter, menü açılınca seçili gelmesi için `default: true`), `minValues` (varsayılan 1) ve `maxValues` (varsayılan 1, en fazla seçenek sayısı), `disabled`.

**Kişi, rol ve kanal menüleri**: `type` `userSelect`, `roleSelect`, `mentionableSelect` (kişiler ve roller) ya da `channelSelect` olur; seçenekleri üye sunucunun üyeleri, rolleri ve görebildiği kanallar arasından seçer. `customId`, `placeholder`, `minValues` (0-25, varsayılan 1), `maxValues` (1-25, varsayılan 1), `disabled`, `defaultValues` (`[{ "id", "type": "user" | "role" | "channel" }]`, menü açılınca seçili gelir) ve `channelSelect` için `channelTypes` (`["TEXT", "VOICE"]` gibi) alır. Etkileşimde `values` seçilen kimliklerdir ve `component.resolved` içinde `users`, `roles` ve `channels` nesneleri gelir.

`customId` değerleri bir mesajda tekrar edemez. Link düğmesi tarayıcıda adresi açar; diğer düğmeler ve menüler bota bir [bileşen etkileşimi](#etkileşimler) gönderir. Bileşenleri değiştirmek ya da kaldırmak için mesajı düzenle (`components: []` hepsini kaldırır).

## Slash komutları

Bot komutlarını kendi anahtarıyla kaydeder. `PUT /api/bots/@me/commands` botun bütün komut listesini verilen listeyle değiştirir: listede olmayan komutlar silinir, adı aynı kalan komutun kimliği değişmez. Komutlar botun üye olduğu her sunucuda, mesaj kutusuna `/` yazınca listelenir.

```sh
curl -X PUT '{{origin}}/api/v1/bots/@me/commands' \
  -H "Authorization: Bot $SISODA_BOT_TOKEN" -H 'Content-Type: application/json' \
  -d '[
    { "name": "zar", "description": "Zar atar", "options": [
      { "name": "yüz", "description": "Kaç yüzlü", "type": "integer", "minValue": 2, "maxValue": 100 } ] },
    { "name": "oyun", "description": "Oyun komutları", "options": [
      { "type": "subcommand", "name": "başlat", "description": "Yeni oyun", "options": [
        { "name": "ad", "description": "Oyun", "type": "string", "required": true, "autocomplete": true } ] },
      { "type": "subcommandGroup", "name": "ayar", "description": "Ayarlar", "options": [
        { "type": "subcommand", "name": "sıfırla", "description": "Puanları sıfırlar" } ] } ] },
    { "name": "temizle", "description": "Kanalı temizler", "defaultMemberPermissions": "32" }
  ]'
```

- `name`: 1-32 karakter; küçük harf (Türkçe harfler dahil), rakam, `-` ve `_`. `description`: 1-100 karakter.
- `options`: en fazla 25. Zorunlu (`required: true`) seçenekler isteğe bağlılardan önce gelmelidir.
- Bir bot genelde ve her sunucu için ayrıca en fazla 100 slash, 15 kişi ve 15 mesaj komutu kaydedebilir. Kayıtlı komutlar Geliştirici Portalı'nda uygulamanın **Komutlar** sekmesinde görünür.
- Komutlarda, seçeneklerde, alt komutlarda ve seçimlerde (yalnızca `nameLocalizations`) `nameLocalizations` ve `descriptionLocalizations` (`{ "en": "...", "tr": "..." }`) o dili kullanan üyelere gösterilir. Etkileşimde her zaman kayıtlı adlar gelir.

**Seçenek türleri** (`type`):

| Tür | Üyenin verdiği | Bota giden |
| --- | --- | --- |
| `string` | Metin (en fazla 1000 karakter) | `value` |
| `integer`, `number` | Tam sayı / sayı | `value` |
| `boolean` | Evet ya da hayır | `value` |
| `user` | Sunucudan bir üye | `value` kimlik, `user` nesnesi (`nickname` ile) |
| `channel` | Üyenin görebildiği bir kanal (verildiyse yalnızca `channelTypes` türleri, `["TEXT", "ANNOUNCEMENT"]` gibi) | `value` kimlik, `channel` (`{ id, name, type }`) |
| `role` | Bir rol | `value` kimlik, `role` (`{ id, name, color }`) |
| `mentionable` | Bir üye ya da bir rol | `value` kimlik, `user` ya da `role` |
| `attachment` | Bir dosya | `value` kimlik, `attachment` (`{ id, filename, contentType, size, url, ... }`) |

**Kısıtlar**: `choices` (`string`, `integer`, `number` için en fazla 25 hazır değer; üye yalnızca bunlardan birini seçebilir), `minValue` ve `maxValue` (sayı seçenekleri), `minLength` ve `maxLength` (metin seçenekleri, 0-1000). Sunucu bunları denetler; uymayan değer `400` ve `fields` içinde `options.<ad>` döner.

**Otomatik tamamlama**: `autocomplete: true` olan `string`, `integer` ya da `number` seçeneğinde (`choices` ile birlikte olamaz) üye yazdıkça bot öneri listesi gönderir; bkz. [Otomatik tamamlama](#otomatik-tamamlama).

**Alt komutlar**: Bir komutun seçenekleri ya yalnızca değer seçenekleridir ya da yalnızca `subcommand` ve `subcommandGroup` öğeleridir. `subcommand` kendi `options` listesini taşır; `subcommandGroup` yalnızca alt komut içerir (iç içe en fazla bu kadar). Üye `/oyun başlat` ya da `/oyun ayar sıfırla` çalıştırır; alt komutu olan bir komutun kendisi çalıştırılamaz. Etkileşimde `command.group` ve `command.subcommand` çalışan yolu, `command.options` da o alt komutun seçeneklerini verir.

**Komut izinleri**: `defaultMemberPermissions`, ondalık [izin bitlerinin](#başlangıç) toplamıdır. Üyenin kanalda bu izinlerin hepsi yoksa komut onun `/` listesinde görünmez ve çalıştırmak `404` döner (`"32"` = **Mesajları yönet**). `null` ya da yazılmazsa herkes kullanır; `"0"` kabul edilmez.

Üyelerin listeyi gördüğü uç nokta `GET /api/servers/:serverId/commands?channelId=<kanalId>&type=chatInput|user|message|all` adresidir (varsayılan slash komutları). Komutu çalıştırmak için üyenin kanala **Mesaj gönder** iznine, botun da kanalı görme ve mesaj gönderme iznine sahip olması gerekir.

### Kişi ve mesaj komutları

`"type": "user"` ya da `"type": "message"` olan komutlar, bir üye bir kişiye ya da mesaja sağ tıklayınca **Uygulamalar** altında listelenir. `name` 1-32 karakterdir (büyük harf ve boşluk olabilir, `"Rapor et"` gibi); açıklamaları ve seçenekleri olmaz. Form açmadan çalışırlar; etkileşimde `command.type` ve `command.target` gelir: `{ user }` (kişi, `nickname` ile) ya da `{ message }` (mesajın tamamı, `MESSAGE_CONTENT` kapalı olsa bile).

```json
[{ "type": "user", "name": "Profili göster" }, { "type": "message", "name": "Çevir", "nameLocalizations": { "en": "Translate" } }]
```

### Sunucuya özel komutlar ve tek komut uç noktaları

`/api/bots/@me/servers/:serverId/commands`, botun bulunduğu bir sunucunun komutlarını genel komutların yanında tutar; sunucu komutu genel bir komutla aynı adı taşıyabilir, ikisi de listelenir. Değişiklikler her iki durumda da hemen görünür.

| İstek | Ne yapar |
| --- | --- |
| `GET .../commands` | O kapsamın komutları |
| `PUT .../commands` | Bütün listeyi değiştirir (türü ve adı aynı kalan komutun kimliği değişmez) |
| `POST .../commands` | Tek komut oluşturur, ya da aynı tür ve addaki komutu değiştirir; yeniyse `201` |
| `GET` / `PATCH` / `DELETE .../commands/:commandId` | Tek komut; `PATCH` yalnızca gönderilen alanları değiştirir, tür değişmez |

## Etkileşimler

Bir üye komut çalıştırdığında, bileşene tıkladığında ya da botun açtığı formu gönderdiğinde bot `interaction:create` olayını alır:

```json
{
  "id": "<etkileşimId>",
  "token": "<gizli-anahtar>",
  "type": "command",
  "serverId": "...",
  "channelId": "...",
  "user": { "id": "...", "username": "ali", "avatarUrl": null, "bot": false },
  "member": { "nickname": "Ali", "roleIds": ["..."], "permissions": "1567" },
  "locale": "tr",
  "appPermissions": "3",
  "command": {
    "id": "...",
    "type": "chatInput",
    "name": "oyun",
    "group": null,
    "subcommand": "başlat",
    "options": [{ "name": "ad", "type": "string", "value": "Satranç" }],
    "target": null
  },
  "component": null,
  "modal": null,
  "message": null
}
```

| `type` | Ne zaman | Dolu alanlar |
| --- | --- | --- |
| `command` | Slash komutu çalıştırıldı | `command` |
| `component` | Düğmeye basıldı ya da menüden seçildi | `component` (`{ customId, type, values, resolved }`), `message` (bileşenin mesajı) |
| `modalSubmit` | Botun açtığı form gönderildi | `modal` (`{ customId, fields: [{ customId, value }] }`); form bir bileşenden açıldıysa `message` |
| `autocomplete` | Üye öneri bekleyen seçeneğe yazıyor | `command`; yazılan seçenekte `focused: true`, değerler ham metindir |

`member.permissions` üyenin, `appPermissions` botun o kanaldaki izinleridir (ondalık bit alanı). `locale` üyenin arayüz dilidir (`tr` ya da `en`).

Bot **3 saniye içinde** bir kez yanıt vermelidir; yoksa üye "Uygulama yanıt vermedi." uyarısını görür ve geç gelen yanıt `409` ile reddedilir. Yanıt adresi bot anahtarı istemez; adresteki `token` yeterlidir ve 15 dakika geçerlidir. Bu yüzden onu gizli tut.

```
POST /api/v1/interactions/<id>/<token>/callback
```

| `type` | Ne yapar |
| --- | --- |
| `message` | Yeni bir mesajla yanıt verir: `{ "type": "message", "data": { "content", "embeds", "components", "ephemeral", "allowedMentions", "silent", "suppressEmbeds" } }` |
| `update` | Bileşen etkileşiminde (ya da bileşenden açılan formun gönderiminde) bileşenin bulunduğu mesajı değiştirir. `data` içinde gönderilmeyen alanlar olduğu gibi kalır |
| `defer` | "Bot düşünüyor…" gösterir; asıl yanıt sonra `PATCH .../original` ile gönderilir. `{ "type": "defer", "data": { "ephemeral": true } }` geçici yanıt hazırlar |
| `deferUpdate` | `update` ile aynı durumlarda: tıklamayı onaylar, şimdilik bir şey değiştirmez |
| `modal` | Üyeye bir form açar; bkz. [Formlar](#formlar). Form gönderimine form ile yanıt verilemez |
| `autocomplete` | Yalnızca `autocomplete` etkileşiminde: `{ "type": "autocomplete", "data": { "choices": [{ "name", "value" }] } }` (en fazla 25) |

Başarılı yanıt `204` döner. Sonrası için:

| İstek | Ne yapar |
| --- | --- |
| `GET /api/v1/interactions/<id>/<token>/original` | Yanıtın kendisi (yalnızca üyeye görünen yanıt da, etkileşim sürdükçe) |
| `PATCH /api/v1/interactions/<id>/<token>/original` | `defer`den sonra asıl yanıtı gönderir; zaten yanıt varsa onu düzenler (`message`/`update`/`deferUpdate` sonrasında da) |
| `DELETE /api/v1/interactions/<id>/<token>/original` | Yanıtı siler (yalnızca üyeye görünen yanıt da kalkar) |
| `POST /api/v1/interactions/<id>/<token>/followup` | Ek mesaj gönderir (`message` gövdesiyle aynı alanlar, `ephemeral` dahil); etkileşim başına en fazla 10 |
| `GET` / `PATCH` / `DELETE /api/v1/interactions/<id>/<token>/messages/<mesajId>` | Bu etkileşimle gönderilen bir ek mesajı getirir / düzenler / siler (yalnızca üyeye görünenler dahil) |

**Yalnızca üyeye görünen mesajlar**: `ephemeral: true` olan yanıtlar kaydedilmez, kanaldaki diğer kişilere gitmez; yalnızca komutu çalıştıran üye "Yalnızca sen görebilirsin · Kapat" notuyla görür ve sayfa yenilenince kaybolur. Bu mesajlarda düğme ve menü olabilir: 15 dakika boyunca o üye için çalışırlar, başlattıkları etkileşimde `message.ephemeral: true` olur ve `update` mesajı yerinde değiştirir.

Komutla oluşan yanıtın üstünde "ali /oyun başlat kullandı" yazar; mesajın `interaction` alanı `{ commandName, user }` olur. Yanıtlar botun kendi kanal izinleriyle gönderilir; kanalda yavaş mod varsa ve botta **Mesajları yönet** yoksa ek mesajlar da yavaş moda takılır.

### Formlar

`modal` yanıtı üyeye bir pencere açar:

```json
{
  "type": "modal",
  "data": {
    "customId": "basvuru",
    "title": "Moderatör başvurusu",
    "fields": [
      { "customId": "yas", "label": "Yaşın", "style": "short", "maxLength": 3 },
      { "customId": "neden", "label": "Neden?", "style": "paragraph", "minLength": 20, "placeholder": "Kısaca anlat" }
    ]
  }
}
```

- `title` ve alanların `label` değerleri en fazla 45 karakterdir; en fazla 5 alan olur.
- Metin alanları (`"type": "textInput"`, varsayılan): `style` `short` tek satır, `paragraph` çok satır. `required` (varsayılan `true`), `minLength` ve `maxLength` (en fazla 4000), `placeholder` (100) ve önceden dolu `value` alınır.
- Seçim menüleri (`"type": "select"`): `label`, `options` (1-25, `{ label, value, description, default }`), `minValues`, `maxValues`, `required`, `placeholder`. Gönderimde alanın `values` (seçilen değerler) ve `value` (virgülle birleşik hâli) alanları olur.
- Metin (`"type": "text"`, en fazla 2000 karakter markdown `"content"`) formda gösterilir, giriş alanı değildir.
- Üye formu bir kez gönderebilir; bot ayrı bir `modalSubmit` etkileşimi alır ve ona yine 3 saniye içinde yanıt verir. Form 15 dakika içinde gönderilmezse düşer. Üye pencereyi kapatırsa bota bir şey gitmez.

### Otomatik tamamlama

`autocomplete: true` olan bir seçeneğe üye yazdıkça bot `type: "autocomplete"` etkileşimi alır. `command.options` içinde o ana kadar yazılanlar ham metin olarak gelir; üyenin yazdığı seçenekte `focused: true` bulunur. Bot **2,5 saniye içinde** `autocomplete` yanıtıyla en fazla 25 öneri döner; geç kalırsa üye öneri görmez. Öneriler yalnızca yardımcıdır: üye listeden seçmeden de kendi değerini gönderebilir ve komut çalışınca seçenek her zamanki gibi denetlenir.

```js
if (interaction.type === 'autocomplete') {
  const typed = String(interaction.command.options.find((o) => o.focused)?.value ?? '').toLocaleLowerCase('tr');
  const games = ['Satranç', 'Sayı avı', 'Tabu'].filter((g) => g.toLocaleLowerCase('tr').includes(typed));
  await replies.autocomplete(games.map((g) => ({ name: g, value: g })));
}
```

### Etkileşim adresi

Bot sürekli açık bir Socket.IO bağlantısı tutmak istemiyorsa (sunucusuz ortamlar gibi) etkileşimleri bir HTTPS adresinde alabilir. Geliştirici Portalı'nda uygulamanın **Genel Bilgiler** sekmesinde **Etkileşim adresi**'ni yaz; aynı yerde uygulamanın **açık anahtarı** görünür. Adres kaydedilince etkileşimler bota soket yerine bu adrese gider (adresi silince sokete döner).

- Her istek `POST` ile gelir; gövde `interaction:create` yüküyle aynıdır.
- `X-Signature-Ed25519` başlığı, `X-Signature-Timestamp` başlığının ve ham gövdenin art arda yazılmış hâlinin Ed25519 imzasıdır (onaltılık). İmzayı açık anahtarla doğrula, doğrulanmayan isteğe `401` dön. [SDK](#sdk)'daki `verifySignature` bunu yapar.
- Adres kaydedilirken `{ "type": "ping" }` gönderilir; adres imzayı doğrulayıp `{ "type": "pong" }` ile yanıt vermezse kayıt `400` ile reddedilir.
- Yanıtın gövdesine bir callback (`{ "type": "message", "data": { ... } }` gibi) yazarsan etkileşim hemen yanıtlanmış olur. Başka bir `2xx` dönersen yanıtı yine `callback` adresinden 3 saniye içinde gönderebilirsin.
- Adres herkese açık bir HTTPS adresi olmalıdır; yerel ağ adresleri ve 443 dışındaki portlar kabul edilmez.

```js
import http from 'node:http';
import { verifySignature } from './sisoda-bot.mjs';

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const ok = verifySignature({
      publicKey: process.env.SISODA_PUBLIC_KEY,
      signature: req.headers['x-signature-ed25519'],
      timestamp: req.headers['x-signature-timestamp'],
      body,
    });
    if (!ok) return res.writeHead(401).end();
    const interaction = JSON.parse(body);
    const answer = interaction.type === 'ping' ? { type: 'pong' } : { type: 'message', data: { content: 'Merhaba!' } };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
}).listen(8080);
```

## Hız sınırları

- Her hesap (bot da) dakikada en fazla 300 istek atabilir.
- Mesaj gönderme: 10 saniyede 10 mesaj. Kanalda yavaş mod açıksa o da geçerlidir.
- Komut kaydetme: dakikada 10 kez.
- Duyuru yayınlama: kanal başına saatte 10 mesaj.
- Etkileşim başlatma: üye başına 10 saniyede 10; yanıt adresleri IP başına dakikada 120 istek.
- Sınır aşılınca `429` ve `RATE_LIMITED` kodu döner. Ne kadar bekleneceği her zaman `Retry-After` başlığında ve gövdedeki `error.retryAfter` alanında saniye olarak yazar.
- Her yanıtta `X-RateLimit-Bucket` olur: hesap başına ortak sınırı kullanan yollarda `global`, kendi sınırı olan yollarda o kovanın kimliği. Yanında `X-RateLimit-Limit`, `X-RateLimit-Remaining` ve `X-RateLimit-Reset` (kova dolana kadar saniye) gelir. `429` yanıtında ayrıca `X-RateLimit-Scope` vardır: hesabın kendi sınırları için `user`, bir kaynağın sınırı için (yavaş mod, bir webhook, bir etkileşimin ek mesajları) `shared`.
- Otomatik tamamlama: üye başına 10 saniyede 30 istek.
- Bir kullanıcı en fazla 10 uygulama oluşturabilir, bir bot en fazla 100 sunucuda olabilir.

## AutoMod

Sunucunun AutoMod kuralları bot mesajlarına da uygulanır: gönderme, düzenleme, anket, konu adı ve forum gönderisi başlığı. Botun rolünde **Yönetici** veya **Sunucuyu yönet** izni varsa bot muaftır. Webhook mesajları kelime ve link kurallarından geçer.

Kurala takılan mesaj kaydedilmez; istek `403` ve `AUTOMOD_BLOCKED` koduyla döner, `error.message` sunucunun belirlediği uyarıdır. Aynı mesajı tekrar göndermek yine engellenir. Kural zaman aşımı veriyorsa bot da zaman aşımına düşer.

```json
{ "error": { "code": "AUTOMOD_BLOCKED", "message": "Mesajın sunucunun AutoMod kurallarına takıldı." } }
```

## Webhook'lar

Webhook, bir dış servisin (CI, izleme aracı, form) tek bir metin kanalına mesaj göndermesini sağlar. **Webhook'ları yönet** izni olanlar **Sunucu ayarları → Entegrasyonlar** veya kanal ayarlarındaki **Webhook'lar** sayfasından webhook oluşturur. Oluştururken gösterilen adres gizlidir ve bir daha gösterilmez; adres sızarsa **Adresi yenile**.

```sh
curl -X POST '{{origin}}/api/webhooks/<webhookId>/<gizli-anahtar>' \
  -H 'Content-Type: application/json' \
  -d '{"content": "Yayın tamamlandı: **v1.4.0**", "username": "Dağıtım",
       "embeds": [{ "title": "Değişiklikler", "description": "- Hızlı arama\n- Koyu tema düzeltmeleri", "color": "#3a9372" }],
       "components": [{ "components": [{ "type": "button", "style": "link", "label": "Sürüm notları", "url": "https://ornek.com/v1.4.0" }] }]}'
```

- `content` en fazla 4000 karakterdir; embed varsa boş olabilir. [Embed'ler](#embedler) botlardakiyle aynıdır; [bileşenlerden](#bileşenler) yalnızca link düğmesi kullanılabilir.
- `username` ve `avatarUrl` (https) isteğe bağlıdır; yalnızca bu mesajda görünen adı ve resmi değiştirir. Webhook'un kendi resmi `PUT /api/webhooks/:webhookId/avatar` ile ayarlanır (multipart, `avatar` alanı; **Webhook'ları yönet**).
- `?threadId=<id>` webhook'un kanalındaki bir konuya gönderir. `suppressEmbeds: true` link önizlemesini kapatır.
- Başarılı istek `204` döner. Adresin sonuna `?wait=true` eklersen oluşan mesaj `{ "message": ... }` olarak döner.
- Webhook mesajları kimseyi bildirimle uyarmaz; `@` bahsetmeleri düz yazı olarak kalır.
- Her webhook dakikada 30, iki saniyede 5 mesaj gönderebilir; aşılırsa `429` döner. Yanlış adres `401` döner.

Webhook, yalnızca gizli adresiyle kendini ve mesajlarını da yönetir:

| İstek | Ne yapar |
| --- | --- |
| `GET /api/webhooks/<webhookId>/<gizli>` | Webhook'un bilgileri (`createdBy` `null`) |
| `PATCH` / `DELETE /api/webhooks/<webhookId>/<gizli>` | Adını değiştirir (`{ "name" }`) / siler |
| `GET` / `PATCH` / `DELETE /api/webhooks/<webhookId>/<gizli>/messages/<mesajId>` | Kendi mesajlarından birini getirir, düzenler (`content`, `embeds`, `components`), siler |
| `POST /api/webhooks/<webhookId>/<gizli>/slack` | Slack'in gelen webhook biçimini alır (`text`, `username`, `icon_url`, embed olarak `attachments`) ve mesajı döner |

**Webhook'ları yönet** izni olan botlar, bir kanalın webhook'u değişince `webhooks:updated` alır.

## OAuth2

Uygulamalar, "Discord ile giriş yap" gibi kişilerin Sisoda hesabıyla giriş yapmasını ve hesabını okumasını sağlayabilir: OAuth2 yetkilendirme kodu akışı ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749)), isteğe bağlı PKCE ile ([RFC 7636](https://www.rfc-editor.org/rfc/rfc7636)). İstemci kimliği uygulama kimliğidir. Yönlendirme adreslerini ve istemci gizli anahtarını Geliştirici Portalı'nın **OAuth2** sekmesinden ayarla; gizli anahtar bir kez gösterilir.

| Kapsam | Ne verir |
| --- | --- |
| `identify` | `GET /api/oauth2/@me` içinde `user` (kimlik, kullanıcı adı, görünen ad, avatar) |
| `email` | `user` içinde ayrıca `email` ve `emailVerified` |
| `servers` | `GET /api/oauth2/@me/servers`: kişinin bulunduğu sunucular, `owner` ve `permissions` ile |
| `bot` | Botu kişinin yönettiği bir sunucuya ekler (`permissions` ile); yönlendirme gerekmez |
| `applications.commands` | `bot` ile gelir; tek başına bir şey vermez |

1. Kişiyi yetkilendirme sayfasına gönder:

```
{{origin}}/oauth2/authorize?client_id=<uygulamaId>&response_type=code&scope=identify%20email&redirect_uri=<kayıtlı adres>&state=<rastgele>&code_challenge=<S256 değeri>&code_challenge_method=S256
```

2. Kişi uygulamayı ve neler istediğini görür, **Yetkilendir**'e basar; tarayıcı `redirect_uri?code=...&state=...` adresine döner (vazgeçerse `?error=access_denied&state=...`). `state` değerini kontrol et. Kod bir kez ve 10 dakika içinde kullanılır. Kapsamlarda `bot` varsa sayfa bir sunucu da sorar ve dönüş adresinde `server_id` olur.

3. Kodu kendi sunucunda anahtarla değiştir (form ya da JSON gövdeyle):

```sh
curl -X POST '{{origin}}/api/oauth2/token' -u "<uygulamaId>:<gizliAnahtar>" \
  -d grant_type=authorization_code -d code=<kod> -d redirect_uri=<aynı adres>
```

```json
{ "access_token": "...", "token_type": "Bearer", "expires_in": 604800, "refresh_token": "...", "scope": "identify email" }
```

Gizli anahtar saklayamayan uygulamalar (tarayıcıda, telefonda) gizli anahtar yerine `client_id` ve `code_verifier` gönderir; bunun için yetkilendirme bağlantısında `code_challenge` gerekir.

4. API'ye `Authorization: Bearer <access_token>` başlığıyla istek at. Erişim anahtarı 7 gün geçerlidir ve yalnızca `/api/oauth2/@me` ile `/api/oauth2/@me/servers` adreslerinde çalışır, API'nin geri kalanında asla.

- Yenileme: `POST /api/oauth2/token`, `grant_type=refresh_token&refresh_token=...`; iki anahtar da değişir, eskiler çalışmaz olur. Uygulamanın gizli anahtarı varsa yenilemede gönderilmesi gerekir.
- İptal: `POST /api/oauth2/token/revoke`, `token=...` yetkilendirmenin tamamını bitirir.
- Bu iki uç noktanın hataları RFC 6749 biçimindedir: `{ "error": "invalid_grant", "error_description": "..." }`.
- Kişiler yetki verdikleri uygulamaları **Ayarlar → Hesap → Yetkili uygulamalar**'da görür ve kaldırır.

Sisoda'da kullanıcıya kurulan uygulamalar, uygulamaya ait emojiler, satın alımlar ve ücretli abonelikler yoktur: botlar doğrudan mesaj kullanamaz, her emoji bir sunucuya aittir ve Sisoda'da ödeme sistemi bulunmaz.

## Duyuru kanalları

`ANNOUNCEMENT` türündeki kanal bir metin kanalı gibi çalışır; oluşturulurken @everyone için mesaj gönderme ve konu açma kapatılır. Kanaldaki bir mesaj **yayınlanınca** bu kanalı takip eden her kanala bir kopyası gider.

| İstek | Ne yapar | İzin |
| --- | --- | --- |
| `POST /api/channels/:channelId/messages/:messageId/crosspost` | Mesajı yayınlar, yanıt `{ message }` (`publishedAt` dolu). Her mesaj bir kez yayınlanır; ikinci istek `409` döner. Anketler ve iletilen mesajlar yayınlanamaz | Mesajları yönet, ya da kendi mesajı için Mesaj gönder |
| `POST /api/channels/:channelId/followers` | Duyuru kanalını bir metin kanalına bağlar: `{ "channelId": "<hedef kanal>" }`, yanıt `{ follow }`. Kaynağı görebiliyor olmalısın; göremediğin kanal `404` döner. Bir kanal en fazla 10 duyuru kanalını takip eder | Hedef kanalda Webhook'ları yönet |
| `GET /api/channels/:channelId/follows` | Bir metin kanalının takip ettiği duyuru kanalları: `{ follows: [{ id, channelId, source: { serverId, serverName, serverIconUrl, channelId, channelName }, createdBy, createdAt }] }` | Webhook'ları yönet |
| `DELETE /api/channel-follows/:followId` | Takibi bırakır; gelmiş kopyalar kalır | Hedef kanalda Webhook'ları yönet |
| `GET /api/channels/:channelId/followers` | Duyuru kanalını takip eden sunucu sayısı: `{ servers }`. Hangi sunucular olduğu gösterilmez | Kanalları yönet |

Kopyalar hedef kanalda webhook mesajı gibi görünür: `author` `null`, `webhook.name` `"<Sunucu> #<kanal>"` ve `crosspost` doludur: `{ serverId, serverName, serverIconUrl, channelId, channelName, messageId }` (kaynak mesaj silinirse `null`). Kopyalar hedef kanalda normal `message:created` olayıyla gelir. Bahsetmeler düz `@ad` yazısına çevrilir; kopyalar kimseyi etiketlemez, `@everyone` de çalışmaz.

- Asıl mesaj düzenlenince kopyalar da `message:updated` ile değişir; silinince kopyalar da silinir (`message:deleted`).
- Kopyalar hedef sunucunun AutoMod kelime ve link kurallarından geçer. Takılan kopya o sunucuya gönderilmez ve o sunucunun denetim kaydına yazılır; yayınlayan için hata sayılmaz. Düzenlenen mesaj hedefte artık kurala takılıyorsa oradaki kopya silinir.
- Ekler ve embed'ler kopyalanır; düğmeler ve menüler kopyalanmaz.

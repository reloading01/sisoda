# Developer documentation

There are two ways to connect a program to Sisoda: **applications** (bots) join servers as members, read and write messages, and answer slash commands and buttons; **webhooks** are secret addresses an outside service uses to post into a single channel. Everyone who uses them follows the [Developer Policy](/developers/policy).

Every address is under `{{origin}}`. The versioned API address is `/api/v1`: every `/api/...` path in this document also works as `/api/v1/...`, and bots should use that. Request and response bodies are JSON (`Content-Type: application/json`). IDs are UUIDs. Errors always look like `{ "error": { "code": "...", "message": "...", "fields": { ... } } }`; `fields` says which field is invalid and why.

## Getting started

1. On **Developer Portal → My applications**, press **Create application** and give it a name. The name is the bot's username (lowercase letters, numbers, `.` and `_`), so it can be `@`-mentioned.
2. Copy the bot's **token** from the dialog. It's shown only once; if you lose it, use **Renew token** on the **Bot** tab (the old token stops working at once and its open connections close).
3. On the **Installation** tab, pick the permissions the bot needs and copy the generated link:

```
{{origin}}/oauth2/authorize?client_id=<applicationId>&permissions=<permissions>
```

Whoever opens the link picks a server where they have **Manage server** and presses **Authorize**. If you asked for permissions, the bot is added with a role named after it that only the bot holds. That role can't be deleted or given to other members and is removed when the bot leaves the server; its permissions and position can be changed in the server settings. Nobody can grant a permission they don't have. The role is placed at the bottom, just above the default role.

To let others add it too, make the application **Public** under **General Information**. Only the owner can add a private application. Server managers can also add a bot by entering its application ID under **Server settings → Integrations → Add bot**; that way gives no extra role.

`permissions` is the sum of these bits, written in decimal:

| Permission | Bit | | Permission | Bit |
| --- | --- | --- | --- | --- |
| View channel | 1 | | Manage roles | 16384 |
| Send messages | 2 | | Manage server | 32768 |
| Add reactions | 4 | | Kick members | 65536 |
| Attach files | 8 | | Ban members | 131072 |
| @everyone and @here | 16 | | Time out members | 262144 |
| Manage messages | 32 | | View audit log | 524288 |
| Connect (voice) | 64 | | Administrator | 1048576 |
| Speak | 128 | | Manage emojis | 2097152 |
| Camera and screen | 256 | | Change nickname | 4194304 |
| Mute members (voice) | 512 | | Manage nicknames | 8388608 |
| Deafen members (voice) | 1024 | | Manage events | 16777216 |
| Move members (voice) | 2048 | | Create threads | 33554432 |
| Create invite | 4096 | | Manage webhooks | 67108864 |
| Manage channels | 8192 | | Text-to-speech messages (`tts`) | 134217728 |

If the bot needs other people's message content, member events or presence, turn on those [privileged intents](#intents) on the **Bot** tab.

In a server the bot is an ordinary member: roles, channel permissions, timeouts and slow mode apply to it too. If the server has rules, the bot must accept them with `POST /api/servers/:serverId/accept-rules` before writing. Kicking the member removes the bot.

## Authentication

Send the token in the `Authorization` header on every request:

```
Authorization: Bot <token>
```

Don't share the token or put it in your code; keep it in an environment variable. An invalid token returns `401`. Many failed attempts from one IP are blocked with `429` for a while.

Bots can't: log in with a password, send friend requests, block, use direct messages or DM calls, create servers, join with invite links, add other bots, own a server, manage applications, run slash commands, export data, delete their account or use admin pages. Those requests return `403`. The `/api/bots/@me/...` endpoints only work with a bot token.

## SDK

`@sisoda/sdk` is the TypeScript library for Node.js 20 and later: typed REST calls with rate-limit handling, the realtime gateway with intents, application commands, interaction replies and the [interactions URL](#interactions-url) signature check. Its only dependency is `socket.io-client`. Outside the Sisoda repository download the same library as a single file, [sisoda-bot.mjs]({{origin}}/sdk/sisoda-bot.mjs), and import it from `./sisoda-bot.mjs`.

```js
import { createBot, Intent, optionValues } from '@sisoda/sdk';

const bot = createBot({
  origin: '{{origin}}',
  token: process.env.SISODA_BOT_TOKEN,
  intents: Intent.SERVERS | Intent.SERVER_MESSAGES,
  ready: ({ user, serverIds, recovered }) => console.log(recovered ? 'Missed events delivered' : `${user.username} in ${serverIds.length} servers`),
  interaction: async (interaction, replies) => {
    if (interaction.command?.name === 'dice') {
      const { sides = 6 } = optionValues(interaction);
      await replies.reply(`${1 + Math.floor(Math.random() * sides)}`);
    }
    if (interaction.command?.type === 'message') {
      await replies.reply({ content: `Message by ${interaction.command.target.message.author?.username}`, ephemeral: true });
    }
  },
});
await bot.commands.set([
  { name: 'dice', description: 'Rolls a die', options: [{ name: 'sides', description: 'How many sides', type: 'integer', minValue: 2, maxValue: 100 }] },
  { type: 'message', name: 'Who wrote this' },
]);
bot.on('member:joined', ({ member }) => console.log('joined', member.user.username));
```

- `replies` has `reply`, `defer`, `update`, `deferUpdate`, `showModal`, `autocomplete`, `getReply`, `editReply`, `deleteReply`, `followUp`, `editFollowUp` and `deleteFollowUp`.
- `bot.commands` has `list`, `set`, `create`, `edit` and `delete`; pass a server id as the last argument for that server's commands.
- `bot.send`, `bot.edit`, `bot.remove`, `bot.react` and `bot.typing` cover messages, `bot.setPresence({ status, customStatus })` the bot's status; `bot.rest.get/post/put/patch/delete(path, body, { reason, query })` calls any endpoint (the `/api/v1` prefix is added; `reason` becomes `X-Audit-Log-Reason`).
- Requests wait when their [rate limit bucket](#rate-limits) is used up and are retried after a `429`. Errors are `SisodaApiError` with `status`, `code` and `fields`.
- Every type of the API (`Message`, `Interaction`, `BotCommand`, the event payloads, ...) is exported, and `bot.on` is typed per event.
- An example bot with a slash command, a user command, a message command, buttons and a form is in `examples/sdk-bot`.

## Realtime events

Connect with Socket.IO and send the token in `auth`, with the [intents](#intents) you want:

```js
import { io } from 'socket.io-client';

const socket = io('{{origin}}', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: { token: process.env.SISODA_BOT_TOKEN, intents: (1 << 0) | (1 << 9) },
});
socket.on('connect_error', (err) => console.error('Could not connect:', err.message));
socket.on('ready', ({ user, serverIds, intents }) => console.log('ready', user.username, serverIds.length));
socket.on('message:created', ({ serverId, message }) => console.log(message.channelId, message.content));
```

The first event of every connection is `ready`: `{ user, application: { id }, serverIds, intents, recovered }`. `connect_error` messages: `UNAUTHORIZED` (wrong or renewed token), `INVALID_INTENTS` (unknown bits), `DISALLOWED_INTENTS` (a privileged intent that isn't turned on). When the token is renewed the connection closes. A connected bot shows as **online**.

**Heartbeat and resuming**: Socket.IO pings every 25 seconds and drops the connection after 20 seconds without an answer; `socket.io-client` reconnects on its own. If it was down for less than 2 minutes and the token didn't change, the events missed meanwhile are delivered in order before `ready` (with `recovered: true`, and `socket.recovered` is `true`). Otherwise reload whatever state the bot keeps from REST; for missed messages use `GET /api/channels/:channelId/messages?after=<lastSeenMessageId>`. The bot gets no events from servers it was removed from meanwhile.

**Sharding** isn't needed: a bot can be in at most 100 servers and one connection carries all of them.

### Intents

`intents` is the sum of these bits (the same as Discord's). Leave it out and the bot gets every intent it is allowed. Events without an intent always arrive: `ready`, `interaction:create`, `server:joined`, `server:left`, `server:deleted`.

| Intent | Bit | Events |
| --- | --- | --- |
| `SERVERS` | 1 | `server:updated`, `server:layout`, `server:roles`, `server:permissions`, `thread:*`, `forumPost:upserted`, `forum:updated`, `boardCard:*`, `board:columns`, `stage:*` |
| `SERVER_MEMBERS` (privileged) | 2 | `member:joined`, `member:updated`, `member:left`, `user:updated` |
| `SERVER_MODERATION` | 4 | `ban:added`, `ban:removed`, `auditLog:created` |
| `SERVER_EXPRESSIONS` | 8 | `emojis:updated`, `stickers:updated`, `soundboard:updated` |
| `SERVER_WEBHOOKS` | 32 | `webhooks:updated` |
| `SERVER_INVITES` | 64 | `invite:created`, `invite:deleted` |
| `SERVER_VOICE_STATES` | 128 | `voice:state`, `soundboard:played`, `focus:state`, `activity:state` |
| `SERVER_PRESENCES` (privileged) | 256 | `presence:updated` |
| `SERVER_MESSAGES` | 512 | `message:created`, `message:updated`, `message:deleted` |
| `SERVER_MESSAGE_REACTIONS` | 1024 | `reaction:updated` |
| `SERVER_MESSAGE_TYPING` | 2048 | `typing:started` |
| `MESSAGE_CONTENT` (privileged) | 32768 | No events of its own; see below |
| `SERVER_SCHEDULED_EVENTS` | 65536 | `event:upserted`, `event:reminder`, `event:rsvp` |
| `SERVER_MESSAGE_POLLS` | 16777216 | `poll:updated` |

**Privileged intents** are turned on per application on the Developer Portal's **Bot** tab; the install page shows the ones that are on to the person adding the bot. Turning one off applies to open connections at once. Applications created before intents existed have all three on.

Without **`MESSAGE_CONTENT`**, other people's messages reach the bot (over the socket and from `GET .../messages`, a single message and pins) with `content`, `embeds`, `richEmbeds`, `attachments`, `components` and `poll` emptied, and the content of `replyTo` and `forward` removed. The bot's own messages, those that mention it, the components' message of its interactions and the target of its message commands are always complete.

### Events

| Event | Payload |
| --- | --- |
| `interaction:create` | A member ran one of the bot's commands or pressed one of its buttons; see [Interactions](#interactions) |
| `message:created`, `message:updated` | `{ serverId, message }` |
| `message:deleted` | `{ serverId, channelId, messageId }` (bulk deletes send one per message) |
| `reaction:updated` | `{ serverId, channelId, messageId, reactions: [{ emoji, burst, count, userIds }] }` |
| `typing:started` | `{ serverId, channelId, userId }` |
| `poll:updated` | `{ serverId, channelId, messageId, poll }` |
| `thread:upserted`, `thread:deleted` | `{ serverId, thread }`, `{ serverId, threadId, parentId }` |
| `forumPost:upserted`, `forum:updated` | A forum post was created or its title, tags, lock or pin changed (`{ serverId, post }`); the forum's guidelines, tags or defaults changed (`{ serverId, forum }`). Post deletion and reply counts arrive as `thread:deleted` and `thread:upserted` |
| `boardCard:upserted`, `boardCard:moved`, `boardCard:deleted`, `board:columns` | A board card was created or changed (`{ serverId, card }`), moved (`{ serverId, card, columns: [{ id, cardIds }] }`, the new order of the columns it touched) or deleted (`{ serverId, channelId, cardId }`); the columns changed (`{ serverId, channelId, columns }`) |
| `server:joined`, `server:left` | The bot was added to a server (`{ server }`) or removed (`{ serverId }`) |
| `server:updated`, `server:deleted` | `{ server }`, `{ serverId }` |
| `server:layout` | `{ serverId, categories, channels }`: the channel layout the bot sees |
| `server:roles`, `server:permissions` | Roles (`{ serverId, roles }`) or permissions changed; after a permission change fetch the server detail again |
| `member:joined`, `member:updated`, `member:left` | `{ serverId, member }`, `{ serverId, member }`, `{ serverId, userId }` |
| `user:updated`, `presence:updated` | `{ user }`, `{ userId, presence, customStatus }` |
| `ban:added`, `ban:removed` | `{ serverId, user, reason }`, `{ serverId, user }`; only to bots with **Ban members** |
| `auditLog:created` | `{ serverId, entry }`: a new [audit log](#audit-log) entry; only to bots with **View audit log** |
| `invite:created`, `invite:deleted` | `{ serverId, invite }`, `{ serverId, inviteId, code }`; only to bots with **Manage server** |
| `webhooks:updated` | `{ serverId, channelId }`: a webhook of the channel was created, changed or deleted; only to bots with **Manage webhooks** |
| `emojis:updated` | `{ serverId, emojis }` |
| `stickers:updated`, `soundboard:updated` | `{ serverId, stickers }`, `{ serverId, sounds }` |
| `soundboard:played` | `{ serverId, channelId, userId, sound }`: someone played a soundboard sound in the voice channel the bot is connected to |
| `event:upserted`, `event:reminder` | `{ event }`: an event was created or changed / an event the bot is going to is about to start |
| `event:rsvp` | `{ serverId, eventId, userId, going, status, waitlisted }`: someone answered an event (`GOING`, `MAYBE`, `NOT_GOING`) or took the answer back (`status: null`); `going` means they hold a spot, and a `GOING` answer on a full event joins the waitlist (`waitlisted: true`) |
| `voice:state` | `{ serverId, channelId, participants, status, activeSince }`: who is in a voice channel, its status and when the room opened |
| `activity:state` | `{ serverId, channelId, activity }`: the activity in a voice channel (watch together, connect four, draw and guess); `null` means it ended |
| `stage:state` | `{ serverId, channelId, live, speakerIds, hands, invitedIds }`: a stage channel's topic (`live` is `null` while it isn't live), speakers, raised hands and pending invitations to speak |

The bot also gets its own messages as `message:created`; ignore messages where `message.author?.bot` is set to avoid loops. Writing goes through the REST endpoints, not the socket; the one exception is `socket.emit('typing:start', { channelId })` to show "typing…". The bot's status and custom status are set with `PATCH /api/users/me`.

The main fields of a `message`: `id`, `channelId`, `author` (`{ id, username, avatarUrl, bot }`, or `null` for webhook messages), `content`, `createdAt`, `editedAt`, `replyTo`, `attachments`, `reactions`, `mentionIds`, `mentionRoleIds` (pinged roles), `embeds` (link previews), `richEmbeds` ([embeds](#embeds)), `components` ([components](#components)), `interaction` (`{ commandName, user }` on a command's answer), `webhook` (`{ id, name, avatarUrl }`), `poll`, `thread`, `forward`, `publishedAt`, `crosspost` ([announcement channels](#announcement-channels)), `silent`, `suppressEmbeds` and `tts` ([mentions and flags](#mentions-and-flags)). On image attachments `description` is the alt text (`null` when none). Messages imported from Discord carry the original author's name in `webhook` (with `id` `null`) and an `imported` field, `{ reactions: [{ emoji, count }] }`; other messages have no such field.

A message with a sticker has `sticker` set to `{ id, name, url }` (`null` on other messages). Once the sticker is deleted from its server, `id` and `url` are `null` and `name` stays; clients show "Sticker deleted" instead. To send one, add `stickerId` to the message, with or without text. Stickers only work in their own server's channels (DMs and other servers answer `400`).

A forwarded message has `forward` set (it is `null` on other messages): `{ content, author, webhookName, createdAt, sourceChannelName, sourceServerName, source, attachments }`. `content` and `attachments` are a copy taken at forwarding time; they stay the same when the original is edited or deleted. Mentions in the copy are turned into plain `@name` text and don't ping anyone. `source` is `{ serverId, channelId, parentId, messageId }`, where the original was posted (`parentId` is set for threads); it is `null` when a DM message was forwarded into a server channel. The forwarder's own note is the message's `content` and may be empty; all forwarded attachments are in `forward.attachments`, and the message's own `attachments` stays empty.

## REST endpoints

| Request | What it does |
| --- | --- |
| `GET /api/users/me` | The bot's own account |
| `PATCH /api/users/me` | Status, custom status and about (name and looks are changed by the owner; other fields return `403`): `{ "status": "ONLINE" \| "IDLE" \| "DND" \| "INVISIBLE", "customStatus": { "text": "type /help", "expiresInMinutes": null }, "about": "..." }` |
| `GET /api/servers` | The servers the bot is in |
| `GET /api/servers/:serverId` | Server detail: categories, the channels the bot can see, roles and its permissions in each channel |
| `POST /api/servers/:serverId/accept-rules` | Accepts the server rules |
| `GET /api/servers/:serverId/members` | Member list (roles, nicknames, presence) |
| `GET /api/servers/:serverId/members/:userId` | One member: `{ member }`; `404` if they aren't in the server |
| `GET /api/servers/:serverId/roles` | Roles |
| `GET /api/servers/:serverId/emojis` | The server's custom emoji |
| `GET /api/servers/:serverId/stickers` | The server's stickers: `{ stickers: [{ id, name, emoji, description, url, animated }] }` |
| `GET /api/servers/:serverId/soundboard` | Soundboard sounds: `{ sounds: [{ id, name, emoji, volume, url, durationMs }] }` |
| `GET /api/soundboard/defaults` | Sisoda's own sounds, playable in every server, in the same shape; their `serverId` is `null` |
| `PATCH /api/servers/:serverId/members/me/nickname` | The bot's nickname: `{ "nickname": "Referee" }` |
| `GET /api/channels/:channelId/messages?before=<messageId>&limit=50` | Messages, newest first going back (at most 100); `after=<messageId>` pages forward from the given message. Either way the list is oldest first and `hasMore` says whether there is more in that direction |
| `GET /api/channels/:channelId/messages/:messageId` | One message |
| `POST /api/channels/:channelId/messages` | Sends a message: `{ "content", "replyToId", "stickerId", "attachmentIds", "embeds", "components", "allowedMentions", "silent", "suppressEmbeds", "tts" }` |
| `PATCH /api/channels/:channelId/messages/:messageId` | Edits the bot's own message; fields left out stay as they are |
| `DELETE /api/channels/:channelId/messages/:messageId` | Deletes a message (someone else's needs **Manage messages**) |
| `PUT` / `DELETE /api/channels/:channelId/messages/:messageId/reactions/:emoji` | Adds / removes the bot's reaction (the emoji must be URL-encoded; `.../:emoji/@me` works too). Custom emoji are written `<:name:id>`; `?burst=true` adds a super reaction (super reactions are listed apart in `reactions`, with `burst: true`) |
| `GET /api/channels/:channelId/messages/:messageId/reactions/:emoji?after=<userId>&limit=25&burst=` | Who reacted with that emoji: `{ users }` (up to 100 per page; `burst=true` only super, `false` only normal reactions) |
| `DELETE .../reactions/:emoji/:userId`, `DELETE .../reactions/:emoji/all`, `DELETE .../reactions` | Removes someone else's reaction, every reaction with that emoji, every reaction on the message (**Manage messages**) |
| `PUT` / `DELETE /api/channels/:channelId/messages/:messageId/pin` | Pins / unpins (**Manage messages**) |
| `GET /api/channels/:channelId/pins` | Pinned messages |
| `POST /api/channels/:channelId/polls` | Poll: `{ "question", "options": ["..."], "multiple": false, "durationHours": 24 }` |
| `POST /api/channels/:channelId/messages/:messageId/forward` | Forwards a message to up to 5 places: `{ "channelIds": ["..."], "comment": "..." }` (`comment` is optional). Each target needs permission to send messages (and to send files when there are attachments); if one is refused, nothing is sent. Returns `{ messages }` |
| `POST /api/channels/:channelId/messages/:messageId/threads` | Starts a thread from a message: `{ "name": "..." }`; a thread works like a channel |
| `POST /api/channels/:channelId/threads` | Starts an empty thread without a message: `{ "name": "..." }` |
| `GET /api/channels/:channelId/board?archived=false` | The board's columns (`columns: [{ id, name }]`, the last one is the "done" column) and cards: `{ id, columnId, position, title, description, assigneeIds, dueAt, labels: [{ name, color }], creatorId, threadId, commentCount, archived }` |
| `POST /api/channels/:channelId/board/cards` | Creates a card: `{ "columnId", "title", "description", "assigneeIds", "dueAt", "labels" }`. Up to 5 assignees and 5 labels; label colors must be role color presets. Needs **Send messages** |
| `PATCH /api/channels/:channelId/board/cards/:cardId` | Changes a card (the same fields and `archived`). New assignees get a mention in the card's thread and a push. Archiving needs the card's creator or **Manage messages** |
| `POST /api/channels/:channelId/board/cards/:cardId/move` | `{ "columnId", "index" }`: the place among the column's unarchived cards. Moves on one board are handled one at a time |
| `DELETE /api/channels/:channelId/board/cards/:cardId` | Deletes the card and its thread; the card's creator or **Manage messages** |
| `POST /api/channels/:channelId/board/cards/:cardId/comments` | Comments on a card: `{ "content" }`. Opens the card's thread when it has none; later comments can also go to `POST /api/channels/:threadId/messages` |
| `PUT /api/channels/:channelId/board/columns` | The complete column list in order: `{ "columns": [{ "id"?, "name" }] }`, 1 to 10. Cards of removed columns move to the end of the first one. Needs **Manage channels** |
| `POST /api/channels/:channelId/messages/:messageId/crosspost` | Publishes a message of an announcement channel to the channels following it; see [Announcement channels](#announcement-channels) |
| `GET /api/channels/:channelId/threads` | Threads of a channel |
| `PATCH /api/threads/:threadId` | Changes a thread: `{ "name", "archived", "locked" }`; forum posts also take `{ "tagIds": ["..."], "pinned" }`. The author may change the name, tags and lock it; unlocking, pinning and moderator-only tags need **Manage messages** or **Manage channels** |
| `GET /api/channels/:channelId/forum` | The forum's `guidelines`, `tags: [{ id, name, emoji, moderated }]`, `defaultSort` (`LATEST_ACTIVITY` \| `CREATION_DATE`), `defaultLayout` (`LIST` \| `GALLERY`) and `requireTag` |
| `GET /api/channels/:channelId/posts?sort=&tagIds=a,b&q=&offset=0` | Forum posts, 25 at a time, pinned first. `tagIds` matches posts with any of the tags, `q` searches titles and post text |
| `GET /api/channels/:channelId/posts/:postId` | One post: the thread fields plus `author`, `tagIds`, `pinned`, `preview`, `thumbnail` |
| `POST /api/channels/:channelId/posts` | Starts a post: `{ "title", "content", "tagIds", "attachmentIds" }`. Upload files to the forum channel first. Needs **Send messages** and **Create threads**; slow mode applies to the forum too. A post is a thread: replies go to `POST /api/channels/:postId/messages` |
| `GET` / `PUT` / `POST /api/bots/@me/commands`, `GET` / `PATCH` / `DELETE .../commands/:commandId` | Global commands; the same under `/api/bots/@me/servers/:serverId/commands` for one server. See [Slash commands](#slash-commands) |
| `GET /api/servers/:serverId/events/:eventId/users` | Who is going to an event: `{ users }`; `?status=MAYBE`, `NOT_GOING` or `WAITLIST` (in order) lists the other answers |

A bot can also do the management work a member with the right permissions can. Each request needs the permission on the bot's role, and the bot can only act on members below its own highest role:

| Request | What it does | Permission |
| --- | --- | --- |
| `POST /api/channels/:channelId/attachments` | Uploads a file (`multipart/form-data`, field `file`, up to 25 MB); send the returned `attachment.id` values in a message as `attachmentIds` (up to 10) | Attach files |
| `POST /api/channels/:channelId/messages/bulk-delete` | Deletes the latest messages of the channel (`{ "count": 50 }`, up to 100) or the given ones (`{ "messageIds": ["..."] }`, 2-100, all in this channel); returns `{ deleted }` | Manage messages |
| `DELETE /api/servers/:serverId/members/:userId` | Kicks the member | Kick members |
| `GET /api/servers/:serverId/bans`, `PUT` / `DELETE /api/servers/:serverId/bans/:userId` | Bans: `{ "reason": "...", "deleteMessagesHours": 0 }` (up to 168) / lifts the ban | Ban members |
| `PUT /api/servers/:serverId/members/:userId/timeout` | Timeout: `{ "minutes": 60, "reason": "..." }`; `"minutes": null` lifts it | Time out members |
| `PATCH /api/servers/:serverId/members/:userId/nickname` | The member's nickname | Manage nicknames |
| `PUT` / `DELETE /api/servers/:serverId/members/:userId/roles/:roleId` | Gives / takes a role | Manage roles |
| `POST /api/servers/:serverId/roles`, `PATCH` / `DELETE .../roles/:roleId` | Creates, edits, deletes roles | Manage roles |
| `POST /api/servers/:serverId/channels`, `PATCH` / `DELETE .../channels/:channelId` | Creates a channel (`{ "name", "type": "TEXT" \| "ANNOUNCEMENT" \| "VOICE" \| "STAGE" \| "FORUM" \| "MEDIA" \| "BOARD", "categoryId" }`), edits, deletes; `/categories` for categories | Manage channels |
| `PATCH /api/channels/:channelId/forum` | Forum settings; only sent fields change, `tags` is the full list (existing ones keep their `id`, missing ones are deleted, at most 20) | Manage channels |
| `POST /api/servers/:serverId/emojis`, `PATCH` / `DELETE .../emojis/:emojiId` | Uploads an emoji (`multipart/form-data`: image `emoji`, field `name`; up to 512 KB, 100 per server), renames it (`{ "name" }`), deletes it | Manage emojis, stickers and sounds |
| `POST /api/servers/:serverId/stickers`, `PATCH` / `DELETE .../stickers/:stickerId` | Uploads a sticker (`multipart/form-data`: image `sticker`, fields `name`, `emoji`, `description`; PNG, APNG, WebP or GIF, up to 512 KB, 30 per server), edits it (`{ "name", "emoji", "description" }`), deletes it | Manage emojis, stickers and sounds |
| `POST /api/servers/:serverId/soundboard`, `PATCH` / `DELETE .../soundboard/:soundId` | Uploads a sound (`multipart/form-data`: file `sound`, fields `name`, `emoji`, `volume` 0-1; MP3, OGG, WAV or M4A, up to 1 MB and 5 seconds, 24 per server), edits it, deletes it | Manage emojis, stickers and sounds |
| `POST /api/voice/:channelId/soundboard` | Plays a sound in the voice channel you are connected to: `{ "soundId" }`. Once every 3 seconds per person; `403` while server-muted or deafened | Speak |
| `GET` / `POST /api/servers/:serverId/events`, `PATCH` / `DELETE .../events/:eventId` | Lists, creates, edits, deletes events | Manage events (not for listing) |
| `GET /api/servers/:serverId/audit-log?before=<entryId>&actorId=&action=` | Audit log, 50 entries a page | View audit log |
| `GET` / `POST /api/servers/:serverId/invites`, `DELETE .../invites/:inviteId` | Invites (`{ "maxUses", "expiresInMinutes", "channelId" }`) | Create invite (Manage server for others' invites) |
| `GET` / `PUT /api/channels/:channelId/overwrites`, `DELETE .../overwrites/:overwriteId` (and `/api/categories/:categoryId/overwrites`) | Permission overwrites of a channel or category: `{ "roleId" or "userId", "allow", "deny" }` (decimal bits) | Manage channels and Manage roles |
| `GET /api/servers/:serverId/webhooks`, `POST /api/channels/:channelId/webhooks`, `GET` / `PATCH` / `DELETE /api/webhooks/:webhookId`, `PUT` / `DELETE .../avatar` | Webhooks; see [Webhooks](#webhooks) | Manage webhooks |
| `POST /api/voice/:channelId/token` | Room token of a voice channel: `{ token }` | Connect |

With the room token a LiveKit client (`livekit-client` or the server SDKs) can connect to `{{origin}}/livekit` (with `wss` instead of `https`) and publish audio; music or announcement bots work this way.

Stage channels (`STAGE`) use the same endpoint, but the bot joins as a listener and its token cannot publish. Give the bot **Mute members** and **Move members** (both, server-wide or in that channel) and it is a stage moderator, joining as a speaker while a speaker seat is free. A moderator bot starts the stage with `POST /api/stages/:channelId/start` (`{ "topic", "notify" }`) and ends it with `DELETE /api/stages/:channelId`; it invites a listener to speak with `POST /api/stages/:channelId/speakers/:userId` and moves them back with `DELETE`. A bot that is not a moderator raises its hand with `PUT /api/stages/:channelId/hand` (`{ "raised": true }`) and, once invited (`invitedIds` in `stage:state`), takes the floor with `POST /api/stages/:channelId/invitation` (`{ "accept": true }`); LiveKit lets it publish without reconnecting.

Message content is at most 4000 characters and supports simple markdown (bold, italic, code, links, `||spoilers||`). To mention someone write `<@userId>` in the content, for a role `<@&roleId>`; only people who can see the channel are notified. Roles with "Allow anyone to @mention this role" off (`mentionable: false`), `@everyone` and `@here` need the **Mention @everyone, @here and all roles** permission; without it `<@&roleId>` still shows as the role but notifies nobody. The role object's `mentionable` field tells which, and `POST`/`PATCH .../roles` sets it.

## Audit log

Moderation and management requests (kick, ban, timeout, roles, channels, messages deleted by a moderator, webhooks, emoji, invites, ...) write an entry to the server's audit log. Send the reason in the `X-Audit-Log-Reason` header, URL-encoded (`encodeURIComponent`), up to 512 characters; it is stored as the entry's `details.reason` and shown in the server settings. For bans the header is also the ban's reason when the body has none.

```sh
curl -X DELETE '{{origin}}/api/v1/servers/<serverId>/members/<userId>' \
  -H "Authorization: Bot $SISODA_BOT_TOKEN" -H "X-Audit-Log-Reason: $(node -p 'encodeURIComponent(\"spam\")')"
```

Bots with **View audit log** get each new entry as `auditLog:created` (intent `SERVER_MODERATION`).

## Mentions and flags

Bot messages, interaction answers and edits take these fields:

- `allowedMentions`: who the message may ping. Left out on a message, everyone mentioned with `<@userId>` and the roles mentioned with `<@&roleId>` are pinged (and `@everyone`/`@here` with the permission); interaction answers ping only the people mentioned. `{ "parse": ["users", "roles", "everyone"] }` names the kinds that ping by themselves, `{ "users": ["<id>"] }` pings only those people and `{ "roles": ["<roleId>"] }` only those roles (up to 100 each, not together with the same kind in `parse`), `{ "parse": [] }` pings nobody. `"repliedUser": false` replies without notifying the author of the replied-to message; otherwise that author is pinged like a mention. Only pinged people (the replied-to author included) are in `mentionIds`, pinged roles in `mentionRoleIds`. Members who suppressed role mentions for the server ("Suppress all role @mentions") get no notification.
- `silent: true`: no push notification or sound for the people it pings; the mention still counts.
- `suppressEmbeds: true`: no link previews; can be turned on and off when editing.
- `tts: true`: clients of people who turned text-to-speech on read the message aloud. Server channels need the "Text-to-speech messages" permission.

## Embeds

An embed is a card with a colored edge below the message. Bots and webhooks can send up to 10 embeds per message; with embeds, `content` may be empty.

```json
{
  "content": "",
  "embeds": [
    {
      "title": "Weekly scoreboard",
      "url": "https://example.com/scores",
      "description": "**3 games** played. Well done!",
      "color": "#d9a55b",
      "author": { "name": "Game Bot", "iconUrl": "https://example.com/icon.png" },
      "fields": [
        { "name": "1. ali", "value": "12 points", "inline": true },
        { "name": "2. ayşe", "value": "9 points", "inline": true }
      ],
      "thumbnailUrl": "https://example.com/cup.png",
      "imageUrl": "https://example.com/chart.png",
      "footer": { "text": "Resets every Monday" },
      "timestamp": "2026-11-07T12:00:00Z"
    }
  ]
}
```

| Field | Limit |
| --- | --- |
| `title` | 256 characters |
| `description` | 4096 characters, markdown like messages |
| `url`, `author.url` | Turn the title and the author name into links |
| `color` | `#rrggbb`; the color of the left edge |
| `author.name` | 256 characters |
| `fields` | Up to 25; `name` 256, `value` 1024 characters. `inline: true` fields sit side by side |
| `imageUrl`, `thumbnailUrl`, `author.iconUrl`, `footer.iconUrl` | Image addresses |
| `footer.text` | 2048 characters |
| `timestamp` | ISO 8601 time; shown next to the footer |

The titles, descriptions, fields, author names and footers of all embeds together are at most 6000 characters. Every address must start with `https://` and point to a public domain name. Images are copied into Sisoda's own storage when the message is sent and shown from there (at most 5 MB, PNG/JPEG/WebP/GIF, scaled down to 640 pixels); an image that can't be downloaded is left out of the embed. The same address isn't downloaded again for 24 hours.

A message's `richEmbeds` field returns your embed with the image addresses replaced by Sisoda's copies: `image` and `thumbnail` are `{ url, width, height }`, `author.iconUrl` and `footer.iconUrl` are the copy's address.

## Components

Components are the buttons and select menus below a message. Only bots can send them; webhooks may send link buttons only, and components sent by users are ignored. A message has at most 5 rows; a row holds up to 5 buttons or a single select menu.

```json
{
  "content": "Make your pick:",
  "components": [
    {
      "components": [
        { "type": "button", "style": "primary", "label": "Rock", "emoji": "🪨", "customId": "rps:rock" },
        { "type": "button", "style": "secondary", "label": "Paper", "customId": "rps:paper" },
        { "type": "button", "style": "link", "label": "Rules", "url": "https://example.com/rules" }
      ]
    },
    {
      "components": [
        {
          "type": "select",
          "customId": "difficulty",
          "placeholder": "Pick a difficulty",
          "options": [
            { "label": "Easy", "value": "easy", "description": "1 to 10" },
            { "label": "Hard", "value": "hard" }
          ],
          "minValues": 1,
          "maxValues": 1
        }
      ]
    }
  ]
}
```

**Button**: `style` is `primary`, `secondary`, `success`, `danger` or `link`. It needs a `label` (80 characters) or an `emoji` (a single Unicode emoji). Link buttons have a `url` (https), the others a `customId` (100 characters). `disabled: true` greys the button out.

**Select menu**: `customId`, `placeholder` (150 characters), `options` (1-25; `label` and `value` 100, `description` 100 characters, `default: true` to pick it when the menu opens), `minValues` (default 1) and `maxValues` (default 1, at most the number of options), `disabled`.

**People, role and channel menus**: `type` is `userSelect`, `roleSelect`, `mentionableSelect` (people and roles) or `channelSelect`; the member picks from the server's members, roles or the channels they can see. They take `customId`, `placeholder`, `minValues` (0-25, default 1), `maxValues` (1-25, default 1), `disabled`, `defaultValues` (`[{ "id", "type": "user" | "role" | "channel" }]`, picked when the menu opens) and, for `channelSelect`, `channelTypes` (like `["TEXT", "VOICE"]`). In the interaction `values` are the picked IDs and `component.resolved` holds the `users`, `roles` and `channels` objects.

`customId` values can't repeat within a message. A link button opens its address in the browser; other buttons and menus send the bot a [component interaction](#interactions). To change or remove components, edit the message (`components: []` removes them all).

## Slash commands

The bot registers its commands with its own token. `PUT /api/bots/@me/commands` replaces the bot's whole command list with the given one: commands missing from the list are deleted, and a command that keeps its name keeps its ID. The commands are listed in every server the bot is in when someone types `/` in the message box.

```sh
curl -X PUT '{{origin}}/api/v1/bots/@me/commands' \
  -H "Authorization: Bot $SISODA_BOT_TOKEN" -H 'Content-Type: application/json' \
  -d '[
    { "name": "dice", "description": "Rolls a die", "options": [
      { "name": "sides", "description": "How many sides", "type": "integer", "minValue": 2, "maxValue": 100 } ] },
    { "name": "game", "description": "Game commands", "options": [
      { "type": "subcommand", "name": "start", "description": "New game", "options": [
        { "name": "title", "description": "Game", "type": "string", "required": true, "autocomplete": true } ] },
      { "type": "subcommandGroup", "name": "settings", "description": "Settings", "options": [
        { "type": "subcommand", "name": "reset", "description": "Resets the scores" } ] } ] },
    { "name": "purge", "description": "Clears the channel", "defaultMemberPermissions": "32" }
  ]'
```

- `name`: 1-32 characters; lowercase letters (Turkish letters too), digits, `-` and `_`. `description`: 1-100 characters.
- `options`: at most 25. Required options (`required: true`) must come before optional ones.
- A bot can register at most 100 slash commands, 15 user commands and 15 message commands, globally and again for each server. Registered commands show on the application's **Commands** tab in the Developer Portal.
- `nameLocalizations` and `descriptionLocalizations` (`{ "en": "...", "tr": "..." }`) on commands, options, subcommands and choices (`nameLocalizations` only) are shown to members using that language. The interaction always carries the registered names.

**Option types** (`type`):

| Type | The member gives | The bot gets |
| --- | --- | --- |
| `string` | Text (up to 1000 characters) | `value` |
| `integer`, `number` | Whole number / number | `value` |
| `boolean` | Yes or no | `value` |
| `user` | A member of the server | `value` ID, `user` object (with `nickname`) |
| `channel` | A channel the member can see (only the `channelTypes` given, like `["TEXT", "ANNOUNCEMENT"]`) | `value` ID, `channel` (`{ id, name, type }`) |
| `role` | A role | `value` ID, `role` (`{ id, name, color }`) |
| `mentionable` | A member or a role | `value` ID, `user` or `role` |
| `attachment` | A file | `value` ID, `attachment` (`{ id, filename, contentType, size, url, ... }`) |

**Limits**: `choices` (for `string`, `integer`, `number`: up to 25 fixed values; the member can only pick one of them), `minValue` and `maxValue` (number options), `minLength` and `maxLength` (text options, 0-1000). The server checks them; a value that doesn't fit returns `400` with `options.<name>` in `fields`.

**Autocomplete**: on a `string`, `integer` or `number` option with `autocomplete: true` (not together with `choices`) the bot sends suggestions while the member types; see [Autocomplete](#autocomplete).

**Subcommands**: a command's options are either only value options or only `subcommand` and `subcommandGroup` items. A `subcommand` carries its own `options`; a `subcommandGroup` holds only subcommands (that's as deep as it goes). The member runs `/game start` or `/game settings reset`; a command with subcommands can't be run by itself. In the interaction `command.group` and `command.subcommand` give the path that ran and `command.options` that subcommand's options.

**Command permissions**: `defaultMemberPermissions` is a sum of decimal [permission bits](#getting-started). A member without all of them in the channel doesn't see the command in their `/` list and running it returns `404` (`"32"` = **Manage messages**). `null` or leaving it out lets everyone use it; `"0"` is refused.

Members get the list from `GET /api/servers/:serverId/commands?channelId=<channelId>&type=chatInput|user|message|all` (slash commands by default). Running a command needs **Send messages** in the channel for the member, and seeing the channel and sending messages for the bot.

### User and message commands

Commands with `"type": "user"` or `"type": "message"` are listed under **Apps** when a member right-clicks a person or a message. They have a `name` (1-32 characters, capitals and spaces allowed, like `"Report"`) and no description or options. They run without a form; the interaction has `command.type` and `command.target`: `{ user }` (the person, with `nickname`) or `{ message }` (the whole message, even without `MESSAGE_CONTENT`).

```json
[{ "type": "user", "name": "Show profile" }, { "type": "message", "name": "Translate", "nameLocalizations": { "tr": "Çevir" } }]
```

### Server commands and single commands

`/api/bots/@me/servers/:serverId/commands` holds the commands of one server the bot is in, next to the global ones; a server command may have the same name as a global one, and both are listed. Changes show up at once either way.

| Request | What it does |
| --- | --- |
| `GET .../commands` | The commands of the scope |
| `PUT .../commands` | Replaces the whole list (a command keeps its ID while its type and name stay) |
| `POST .../commands` | Creates one command, or replaces the one with the same type and name; `201` when new |
| `GET` / `PATCH` / `DELETE .../commands/:commandId` | One command; `PATCH` changes only the fields sent, the type stays |

## Interactions

When a member runs a command, clicks a component or submits a form the bot opened, the bot gets an `interaction:create` event:

```json
{
  "id": "<interactionId>",
  "token": "<secret>",
  "type": "command",
  "serverId": "...",
  "channelId": "...",
  "user": { "id": "...", "username": "ali", "avatarUrl": null, "bot": false },
  "member": { "nickname": "Ali", "roleIds": ["..."], "permissions": "1567" },
  "locale": "en",
  "appPermissions": "3",
  "command": {
    "id": "...",
    "type": "chatInput",
    "name": "game",
    "group": null,
    "subcommand": "start",
    "options": [{ "name": "title", "type": "string", "value": "Chess" }],
    "target": null
  },
  "component": null,
  "modal": null,
  "message": null
}
```

| `type` | When | Filled fields |
| --- | --- | --- |
| `command` | A slash command ran | `command` |
| `component` | A button was clicked or a menu choice made | `component` (`{ customId, type, values, resolved }`), `message` (the component's message) |
| `modalSubmit` | A form the bot opened was submitted | `modal` (`{ customId, fields: [{ customId, value }] }`); `message` if the form was opened from a component |
| `autocomplete` | The member is typing in an option that wants suggestions | `command`; the option being typed has `focused: true`, values are raw text |

`member.permissions` are the member's permissions in that channel and `appPermissions` the bot's (decimal bit fields). `locale` is the member's interface language (`tr` or `en`).

The bot must answer once **within 3 seconds**, or the member sees "The app did not respond." and a late answer is refused with `409`. The answer URL needs no bot token; the `token` in it is enough and is valid for 15 minutes, so keep it secret.

```
POST /api/v1/interactions/<id>/<token>/callback
```

| `type` | What it does |
| --- | --- |
| `message` | Answers with a new message: `{ "type": "message", "data": { "content", "embeds", "components", "ephemeral", "allowedMentions", "silent", "suppressEmbeds" } }` |
| `update` | For a component interaction (or the submit of a form opened from one): changes the message the component is on. Fields left out of `data` stay as they are |
| `defer` | Shows "The bot is thinking…"; the real answer comes later with `PATCH .../original`. `{ "type": "defer", "data": { "ephemeral": true } }` prepares an ephemeral answer |
| `deferUpdate` | Where `update` is allowed: acknowledges the click and changes nothing yet |
| `modal` | Opens a form for the member; see [Forms](#forms). A form submit can't be answered with another form |
| `autocomplete` | Only for `autocomplete` interactions: `{ "type": "autocomplete", "data": { "choices": [{ "name", "value" }] } }` (up to 25) |

A successful answer returns `204`. After that:

| Request | What it does |
| --- | --- |
| `GET /api/v1/interactions/<id>/<token>/original` | The answer (an ephemeral one too, while the interaction lives) |
| `PATCH /api/v1/interactions/<id>/<token>/original` | After `defer` posts the real answer; if there already is an answer it edits it (also after `message`/`update`/`deferUpdate`) |
| `DELETE /api/v1/interactions/<id>/<token>/original` | Deletes the answer (an ephemeral answer goes away too) |
| `POST /api/v1/interactions/<id>/<token>/followup` | Sends another message (same fields as `message`, `ephemeral` included); at most 10 per interaction |
| `GET` / `PATCH` / `DELETE /api/v1/interactions/<id>/<token>/messages/<messageId>` | Gets / edits / deletes a follow-up sent for this interaction (ephemeral ones too) |

**Messages only the member sees**: answers with `ephemeral: true` aren't stored and don't reach anyone else in the channel; only the member who ran the command sees them, with "Only you can see this · Dismiss", and they're gone after a reload. They can have buttons and menus: those work for that member for 15 minutes, and the interaction they start has `message.ephemeral: true`; `update` changes the ephemeral message in place.

An answer to a command shows "ali used /game start" above it; the message's `interaction` field is `{ commandName, user }`. Answers are sent with the bot's own channel permissions; with slow mode on and no **Manage messages** on the bot, follow-ups are slowed down too.

### Forms

A `modal` answer opens a window for the member:

```json
{
  "type": "modal",
  "data": {
    "customId": "apply",
    "title": "Moderator application",
    "fields": [
      { "customId": "age", "label": "Your age", "style": "short", "maxLength": 3 },
      { "customId": "why", "label": "Why?", "style": "paragraph", "minLength": 20, "placeholder": "Tell us briefly" }
    ]
  }
}
```

- `title` and the fields' `label` are at most 45 characters; there are at most 5 fields.
- Text inputs (`"type": "textInput"`, the default): `style` `short` is one line, `paragraph` several. They take `required` (default `true`), `minLength` and `maxLength` (up to 4000), `placeholder` (100) and a prefilled `value`.
- Select menus (`"type": "select"`): `label`, `options` (1-25, `{ label, value, description, default }`), `minValues`, `maxValues`, `required`, `placeholder`. In the submit the field has `values` (the picked values) and `value` (them joined with commas).
- Text (`"type": "text"`, `"content"` up to 2000 characters of markdown) is shown in the form and isn't an input.
- The member can submit the form once; the bot gets a separate `modalSubmit` interaction and answers it within 3 seconds as usual. A form not submitted within 15 minutes lapses. If the member closes the window nothing reaches the bot.

### Autocomplete

While the member types into an option with `autocomplete: true` the bot gets `type: "autocomplete"` interactions. `command.options` holds what has been typed so far as raw text; the option being typed has `focused: true`. The bot answers **within 2.5 seconds** with an `autocomplete` callback of up to 25 suggestions; if it is late the member sees none. Suggestions only help: the member can still send their own value, and when the command runs the option is checked as always.

```js
if (interaction.type === 'autocomplete') {
  const typed = String(interaction.command.options.find((o) => o.focused)?.value ?? '').toLowerCase();
  const games = ['Chess', 'Charades', 'Taboo'].filter((g) => g.toLowerCase().includes(typed));
  await replies.autocomplete(games.map((g) => ({ name: g, value: g })));
}
```

### Interactions URL

A bot that doesn't want to keep a Socket.IO connection open (serverless platforms, for example) can take interactions at an HTTPS address. Enter the **Interactions URL** on the application's **General Information** tab in the Developer Portal; the application's **public key** is shown there too. Once the URL is saved interactions go there instead of the bot's socket (clearing it goes back to the socket).

- Every request is a `POST`; the body is the same as the `interaction:create` payload.
- The `X-Signature-Ed25519` header is the Ed25519 signature (hex) of the `X-Signature-Timestamp` header followed by the raw body. Check it with the public key and answer `401` when it doesn't verify. The [SDK](#sdk)'s `verifySignature` does this.
- Saving the URL sends `{ "type": "ping" }`; unless the address checks the signature and answers `{ "type": "pong" }` saving fails with `400`.
- Put a callback (like `{ "type": "message", "data": { ... } }`) in the response body to answer right away. With any other `2xx` you can still answer through the `callback` URL within 3 seconds.
- The address must be a public HTTPS address; local network addresses and ports other than 443 are refused.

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
    const answer = interaction.type === 'ping' ? { type: 'pong' } : { type: 'message', data: { content: 'Hello!' } };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
}).listen(8080);
```

## Rate limits

- Every account (bots too) can make at most 300 requests a minute.
- Sending messages: 10 messages in 10 seconds. A channel's slow mode applies as well.
- Registering commands: 10 times a minute.
- Publishing announcements: 10 messages an hour per channel.
- Starting interactions: 10 in 10 seconds per member; the answer addresses take 120 requests a minute per IP.
- Going over a limit returns `429` with the `RATE_LIMITED` code. How long to wait is always given in seconds in the `Retry-After` header and the body's `error.retryAfter` field.
- Every answer has `X-RateLimit-Bucket`: `global` for routes that share the per-account limit, otherwise the ID of the route's own bucket. With it come `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (seconds until the bucket fills again). A `429` also has `X-RateLimit-Scope`: `user` for the account's own limits, `shared` for limits of a resource (slow mode, a webhook, an interaction's follow-ups).
- Autocomplete: 30 requests per 10 seconds per member.
- A user can create up to 10 applications, and a bot can be in up to 100 servers.

## AutoMod

A server's AutoMod rules apply to bot messages too: sends, edits, polls, thread names and forum post titles. A bot whose role has **Administrator** or **Manage server** is exempt. Webhook messages go through the keyword and link rules.

A message that triggers a rule isn't saved; the request returns `403` with the `AUTOMOD_BLOCKED` code, and `error.message` is the notice the server set. Sending the same message again is blocked again. If the rule times members out, the bot is timed out as well.

```json
{ "error": { "code": "AUTOMOD_BLOCKED", "message": "Your message was blocked by this server's AutoMod rules." } }
```

## Webhooks

A webhook lets an outside service (CI, monitoring, a form) post into one text channel. People with **Manage webhooks** create them under **Server settings → Integrations** or on a channel's **Webhooks** settings page. The address shown on creation is secret and isn't shown again; if it leaks, **Renew address**.

```sh
curl -X POST '{{origin}}/api/webhooks/<webhookId>/<secret>' \
  -H 'Content-Type: application/json' \
  -d '{"content": "Release finished: **v1.4.0**", "username": "Deploy",
       "embeds": [{ "title": "Changes", "description": "- Quick search\n- Dark theme fixes", "color": "#3a9372" }],
       "components": [{ "components": [{ "type": "button", "style": "link", "label": "Release notes", "url": "https://example.com/v1.4.0" }] }]}'
```

- `content` is at most 4000 characters and may be empty when there are embeds. [Embeds](#embeds) work as for bots; of the [components](#components) only link buttons can be used.
- `username` and `avatarUrl` (https) are optional and change the shown name and picture for this one message. The webhook's own picture is set with `PUT /api/webhooks/:webhookId/avatar` (multipart, field `avatar`; **Manage webhooks**).
- `?threadId=<id>` posts into a thread of the webhook's channel. `suppressEmbeds: true` turns off link previews.
- A successful request returns `204`. Add `?wait=true` to the address to get the created message back as `{ "message": ... }`.
- Webhook messages never notify anyone; `@` mentions stay plain text.
- Each webhook can post 30 messages a minute and 5 in two seconds; beyond that it gets `429`. A wrong address returns `401`.

With only its secret, a webhook also manages itself and its messages:

| Request | What it does |
| --- | --- |
| `GET /api/webhooks/<webhookId>/<secret>` | The webhook (`createdBy` is `null`) |
| `PATCH` / `DELETE /api/webhooks/<webhookId>/<secret>` | Renames it (`{ "name" }`) / deletes it |
| `GET` / `PATCH` / `DELETE /api/webhooks/<webhookId>/<secret>/messages/<messageId>` | One of its messages: gets, edits (`content`, `embeds`, `components`), deletes |
| `POST /api/webhooks/<webhookId>/<secret>/slack` | Takes Slack's incoming webhook format (`text`, `username`, `icon_url`, `attachments` as embeds) and returns the message |

Bots with **Manage webhooks** get `webhooks:updated` when a webhook of a channel changes.

## OAuth2

Applications can let people sign in with Sisoda and read their account, the way "Log in with Discord" works, using the OAuth2 authorization code grant ([RFC 6749](https://www.rfc-editor.org/rfc/rfc6749)) with optional PKCE ([RFC 7636](https://www.rfc-editor.org/rfc/rfc7636)). The client ID is the application ID. Set the redirect URIs and create the client secret on the **OAuth2** tab of the Developer Portal; the secret is shown once.

| Scope | Gives |
| --- | --- |
| `identify` | `GET /api/oauth2/@me` with `user` (ID, username, display name, avatar) |
| `email` | Also `email` and `emailVerified` in `user` |
| `servers` | `GET /api/oauth2/@me/servers`: the servers the person is in, with `owner` and `permissions` |
| `bot` | Adds the bot to a server the person manages (with `permissions`); needs no redirect |
| `applications.commands` | Comes with `bot`; grants nothing on its own |

1. Send the person to the authorize page:

```
{{origin}}/oauth2/authorize?client_id=<applicationId>&response_type=code&scope=identify%20email&redirect_uri=<registered address>&state=<random>&code_challenge=<S256 challenge>&code_challenge_method=S256
```

2. They see the application, what it asks for and press **Authorize**; the browser comes back to `redirect_uri?code=...&state=...` (or `?error=access_denied&state=...` when they cancel). Check `state`. The code works once, within 10 minutes. With `bot` in the scopes the page also asks for a server, and the redirect has `server_id`.

3. Exchange the code on your server (form-encoded or JSON):

```sh
curl -X POST '{{origin}}/api/oauth2/token' -u "<applicationId>:<clientSecret>" \
  -d grant_type=authorization_code -d code=<code> -d redirect_uri=<the same address>
```

```json
{ "access_token": "...", "token_type": "Bearer", "expires_in": 604800, "refresh_token": "...", "scope": "identify email" }
```

Apps that can't keep a secret (in the browser, on a phone) send `client_id` and `code_verifier` instead of the secret; then `code_challenge` was required on the authorize link.

4. Call the API with `Authorization: Bearer <access_token>`. The access token is valid for 7 days and only works on `/api/oauth2/@me` and `/api/oauth2/@me/servers`, never on the rest of the API.

- Renew: `POST /api/oauth2/token` with `grant_type=refresh_token&refresh_token=...`; both tokens change and the old ones stop working. An application that has a client secret must send it here.
- Revoke: `POST /api/oauth2/token/revoke` with `token=...` ends the whole authorization.
- Errors of these two endpoints follow RFC 6749: `{ "error": "invalid_grant", "error_description": "..." }`.
- People see and remove the applications they authorized under **Settings → Account → Authorized apps**.

Sisoda has no user-installed applications, application-owned emoji, entitlements or paid subscriptions: bots can't use direct messages, every emoji belongs to a server and Sisoda has no payment system.

## Announcement channels

A channel of type `ANNOUNCEMENT` works like a text channel; when it is created, sending messages and starting threads are turned off for @everyone. When a message in it is **published**, a copy goes to every channel following it. Publishing has its own [rate limit](#rate-limits).

| Request | What it does | Permission |
| --- | --- | --- |
| `POST /api/channels/:channelId/messages/:messageId/crosspost` | Publishes the message and returns `{ message }` (with `publishedAt` set). A message is published once; a second request returns `409`. Polls and forwarded messages can't be published | Manage messages, or Send messages for your own message |
| `POST /api/channels/:channelId/followers` | Follows the announcement channel into a text channel: `{ "channelId": "<target channel>" }`, returns `{ follow }`. You must be able to see the source; a channel you can't see returns `404`. A channel follows at most 10 announcement channels | Manage webhooks in the target channel |
| `GET /api/channels/:channelId/follows` | The announcement channels a text channel follows: `{ follows: [{ id, channelId, source: { serverId, serverName, serverIconUrl, channelId, channelName }, createdBy, createdAt }] }` | Manage webhooks |
| `DELETE /api/channel-follows/:followId` | Unfollows; copies already delivered stay | Manage webhooks in the target channel |
| `GET /api/channels/:channelId/followers` | How many servers follow the announcement channel: `{ servers }`. Which servers isn't shown | Manage channels |

Copies look like webhook messages in the target channel: `author` is `null`, `webhook.name` is `"<Server> #<channel>"` and `crosspost` is set: `{ serverId, serverName, serverIconUrl, channelId, channelName, messageId }` (`null` once the original is deleted). They arrive as ordinary `message:created` events in the target channel. Mentions become plain `@name` text; copies never ping anyone and `@everyone` doesn't work in them.

- When the original is edited, the copies change too (`message:updated`); when it is deleted, they are deleted (`message:deleted`).
- Copies go through the target server's AutoMod keyword and link rules. A blocked copy isn't delivered to that server and is written to that server's audit log; it isn't an error for the publisher. If an edit now breaks a target's rules, the copy there is deleted.
- Attachments and embeds are copied; buttons and menus are not.

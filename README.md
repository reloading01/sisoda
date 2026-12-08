<p align="center"><img src="logo.png" width="80" alt=""></p>

<h1 align="center">Sisoda</h1>

<p align="center">
  Chat for small communities: text channels, voice rooms, video and screen sharing.<br>
  <a href="https://sisoda.app">sisoda.app</a> · <a href="https://apps.apple.com/tr/app/sisoda/id6835062689">App Store</a> · <a href="https://play.google.com/store/apps/details?id=app.sisoda">Google Play</a> · <a href="README.tr.md">Türkçe</a>
</p>

![A text channel in Sisoda](docs/screenshots/chat.png)

Sisoda runs in the browser, as a desktop app and on Android and iOS. The interface is in Turkish and English.

Servers have categories and text, voice, stage, forum and announcement channels. Messages support replies, threads, reactions, pins, polls, files, link previews and custom emoji. Voice rooms have camera, screen sharing and push-to-talk, and friends can talk in group DMs or call each other. Roles carry per-channel permission overwrites, and moderators get timeouts, bans, automod and an audit log. Bots and webhooks use a public API.

<p align="center">
  <img src="apps/mobile/store/play/phone/2-ses.png" width="24%" alt="Voice room">
  <img src="apps/mobile/store/play/phone/3-kanallar.png" width="24%" alt="Channel list">
  <img src="apps/mobile/store/play/phone/4-dm.png" width="24%" alt="Direct messages">
  <img src="apps/mobile/store/play/phone/5-etkinlik.png" width="24%" alt="Events">
</p>

## How it's built

The API is Fastify with Socket.IO and Prisma on PostgreSQL, with Redis for presence and rate limits. The web client is React, Vite and Tailwind; the desktop app wraps it in Electron, and the phone apps are Expo. Files go to SeaweedFS, and voice and video run on LiveKit with its built-in TURN server. Caddy sits in front and handles HTTPS.

- Permissions are resolved on the server for every route and socket event, including role and channel overwrites. LiveKit tokens are issued only after that check.
- Noise suppression is DeepFilterNet3. One Rust crate in `packages/dfn3` is compiled to WebAssembly for the browser and to native libraries for Android and iOS.
- Link previews are fetched by the API from public addresses on ports 80 and 443 only, and every redirect is checked again.
- Sessions are httpOnly cookies with short-lived access tokens and refresh tokens kept server side. Passwords are hashed with Argon2.

Setting it up on your own server is described in [KURULUM.md](KURULUM.md). The bot API is documented in [gelistirici.en.md](apps/web/src/docs/gelistirici.en.md), with sample bots in [examples](examples).

## License

[AGPL-3.0](LICENSE). Security issues: see [SECURITY.md](SECURITY.md).

Bundled third-party assets keep their licenses: the Figtree font (OFL 1.1), sound effects from Kenney and Freesound (CC0) and DeepFilterNet (MIT / Apache-2.0).

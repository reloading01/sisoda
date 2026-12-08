# Yankı botu

Gördüğü kanallarda biri `!ping` yazınca `pong` diye yanıt veren küçük bir Sisoda botu. Kendi botunu yazarken başlangıç noktası olarak kullanabilirsin.

## Gerekenler

- Node.js 22 veya üstü
- Sisoda'da bir uygulama: **Geliştirici Portalı (`/developers`) → Uygulama oluştur**. Gösterilen anahtarı kopyala, **Bot** sekmesinde **Mesaj içeriği**'ni aç (yoksa bot başkalarının mesajlarını boş görür), sonra **Yükleme** sekmesindeki bağlantıyla botu bir sunucuya ekle.

## Çalıştırma

```sh
cd examples/echo-bot
npm install
SISODA_URL=https://sohbet.ornek.com SISODA_BOT_TOKEN='<anahtar>' npm start
```

`SISODA_URL` Sisoda'yı tarayıcıda açtığın adrestir. Bağlantı kurulunca terminalde `Bağlandı.` yazar. Sunucudaki bir kanala `!ping` yaz; bot `pong` diye yanıtlar.

Yerel geliştirme kurulumunda (kendinden imzalı sertifika) Node sertifikayı reddeder; yalnızca yerelde denerken komutun başına `NODE_TLS_REJECT_UNAUTHORIZED=0` ekleyebilirsin.

## Nasıl çalışıyor

- Bot, Socket.IO bağlantısında anahtarını `auth: { token }` ile gönderir ve görebildiği kanallardaki `message:created` olaylarını alır.
- Yanıtı REST ile gönderir: `POST /api/channels/:channelId/messages`, `Authorization: Bot <anahtar>` başlığıyla.
- Botların mesajlarını (kendisininki dahil) yoksayar, böylece iki bot birbirine sonsuza dek yanıt vermez.

Diğer uç noktalar ve olaylar için Sisoda'daki `/developers/docs` sayfasına bak.

Anahtarı kimseyle paylaşma. Sızarsa portalda uygulamanın **Bot** sekmesinde **Anahtarı yenile**'ye bas; eski anahtar hemen çalışmaz olur.

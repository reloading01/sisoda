# SDK botu

`@sisoda/sdk` ile yazılmış örnek bot. Gösterdikleri:

- `/zar` slash komutu (İngilizce arayüzde `/dice`), sonucun altında "Tekrar at" düğmesi; düğme aynı mesajı günceller.
- Kişiye sağ tık → **Uygulamalar → Kimliği göster**: yalnızca kullanana görünen yanıt.
- Mesaja sağ tık → **Uygulamalar → Not ekle**: mesajı gösteren, metin alanı ve seçim menüsü olan bir form; gönderilince not kanala yazılır ve kimseyi etiketlemez.
- Yalnızca gereken olaylar (`intents`) istenir; mesaj içeriği izni gerekmez, çünkü komutlar ve hedef mesaj bota zaten tam gelir.

## Çalıştırma

```sh
npm run build -w @sisoda/sdk   # depo kökünde, bir kez
cd examples/sdk-bot
npm install
SISODA_URL=https://sohbet.ornek.com SISODA_BOT_TOKEN='<anahtar>' npm start
```

Bot için önce **Geliştirici Portalı → Uygulama oluştur** ile anahtar al ve **Yükleme** sekmesindeki bağlantıyla botu bir sunucuya ekle. Yerel geliştirme kurulumunda (kendinden imzalı sertifika) komutun başına `NODE_TLS_REJECT_UNAUTHORIZED=0` ekleyebilirsin.

Depo dışında çalışıyorsan SDK'nın tek dosyalık hâlini (`/sdk/sisoda-bot.mjs`) indirip `import { createBot } from './sisoda-bot.mjs'` diyebilirsin; tek bağımlılığı `socket.io-client`.

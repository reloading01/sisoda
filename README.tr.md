<p align="center"><img src="logo.png" width="80" alt=""></p>

<h1 align="center">Sisoda</h1>

<p align="center">
  Topluluklar için sohbet: metin kanalları, sesli odalar, görüntü ve ekran paylaşımı.<br>
  <a href="https://sisoda.app">sisoda.app</a> · <a href="https://apps.apple.com/tr/app/sisoda/id6835062689">App Store</a> · <a href="https://play.google.com/store/apps/details?id=app.sisoda">Google Play</a> · <a href="README.md">English</a>
</p>

![Sisoda'da bir metin kanalı](docs/screenshots/chat.png)

Sisoda tarayıcıda, masaüstü uygulaması olarak ve Android ile iOS'ta çalışır. Arayüz Türkçe ve İngilizce.

Sunucularda kategoriler ve metin, ses, sahne, forum ve duyuru kanalları var. Mesajlarda yanıt, thread, tepki, sabitleme, anket, dosya, link önizlemesi ve sunucuya özel emoji kullanılabilir. Sesli odalarda kamera, ekran paylaşımı ve bas-konuş var; arkadaşlar grup DM'lerinde yazışıp birbirini arayabilir. Roller kanal bazında geçersiz kılınabilir; moderatörlerin elinde zaman aşımı, yasaklama, otomatik moderasyon ve denetim kaydı var. Botlar ve webhook'lar açık bir API kullanır.

<p align="center">
  <img src="apps/mobile/store/play/phone/2-ses.png" width="24%" alt="Ses odası">
  <img src="apps/mobile/store/play/phone/3-kanallar.png" width="24%" alt="Kanal listesi">
  <img src="apps/mobile/store/play/phone/4-dm.png" width="24%" alt="Özel mesajlar">
  <img src="apps/mobile/store/play/phone/5-etkinlik.png" width="24%" alt="Etkinlikler">
</p>

## Nasıl yapıldı

API, Fastify, Socket.IO ve PostgreSQL üzerinde Prisma ile yazıldı; çevrimiçi durumu ve istek sınırları Redis'te tutuluyor. Web istemcisi React, Vite ve Tailwind ile yapıldı; masaüstü uygulaması onu Electron ile sarıyor, telefon uygulamaları Expo. Dosyalar SeaweedFS'te duruyor, ses ve görüntü yerleşik TURN sunucusuyla LiveKit üzerinden gidiyor. En önde HTTPS'i Caddy sağlıyor.

- İzinler her istek ve socket olayında, rol ve kanal istisnalarıyla birlikte sunucuda hesaplanır. LiveKit anahtarı ancak bu kontrolden sonra verilir.
- Gürültü engelleme DeepFilterNet3 ile yapılır. `packages/dfn3` içindeki tek bir Rust paketi tarayıcı için WebAssembly'ye, Android ve iOS için yerel kütüphaneye derlenir.
- Link önizlemelerini API çeker: yalnızca herkese açık adreslerden, 80 ve 443 portlarından; her yönlendirme yeniden kontrol edilir.
- Oturumlar httpOnly çerezlerde kısa ömürlü erişim anahtarı ve sunucuda tutulan yenileme anahtarıyla yürür. Şifreler Argon2 ile saklanır.

Kendi sunucuna kurulum [KURULUM.md](KURULUM.md) dosyasında. Bot API'si [gelistirici.md](apps/web/src/docs/gelistirici.md) dosyasında, örnek botlar [examples](examples) klasöründe.

## Lisans

[AGPL-3.0](LICENSE). Güvenlik açıkları için [SECURITY.md](SECURITY.md).

Pakete dahil üçüncü taraf dosyalar kendi lisanslarıyla gelir: Figtree yazı tipi (OFL 1.1), Kenney ve Freesound ses efektleri (CC0) ve DeepFilterNet (MIT / Apache-2.0).

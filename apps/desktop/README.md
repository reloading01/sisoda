# Sisoda masaüstü uygulaması

Windows, macOS ve Linux için Sisoda. Uygulama arayüzü kendi içinde taşımaz, https://sisoda.app sitesinin `/app` adresini açar (giriş yapılmamışsa site giriş sayfasına yönlendirir; tanıtım sayfası masaüstünde hiç açılmaz). Siteye gelen her güncelleme uygulamaya da anında gelir. Masaüstüne özel olanlar:

- Kendi başlık çubuğu yok: pencere, uygulamanın en üstteki ince çubuğuyla taşınır, çift tıklayınca büyür. macOS'ta trafik ışıkları bu çubuğun içinde, Windows ve Linux'ta pencere düğmeleri sağda ve temanın renginde (açık temada açık).
- Açılışta yerel bir başlangıç ekranı (bakır Sisoda işareti) site yüklenene kadar görünür; site hazır olunca yumuşakça kaybolur. İnternet yoksa aynı ekran "Sisoda'ya ulaşılamıyor" der, geri sayımla kendisi tekrar dener (5, 10, 20 saniye... en fazla 1 dakika), "Tekrar dene" ile hemen dener.
- Masaüstünde sitenin tanıtım sayfası, çerez bildirimi, Google reklam ölçümü ve web push anahtarı yok.
- Ayarlar → Masaüstü (yalnızca uygulamada görünür): oturum açınca başlat, küçültülmüş başlat, kapatınca arka planda çalış, genel bas-konuş durumu (macOS Erişilebilirlik izni ve Sistem Ayarları düğmesi), donanım hızlandırma (yeniden başlatınca uygulanır), sürüm ve "Güncellemeleri denetle".
- Uygulama menüsü (macOS menü çubuğu: Sisoda / Düzen / Görünüm / Pencere / Yardım), uygulamanın dilinde. Cmd/Ctrl+, Masaüstü ayarlarını açar, Cmd/Ctrl+R yeniden yükler, Cmd/Ctrl+0/+/- yakınlaştırır; Cmd/Ctrl+K web uygulamasının hızlı geçişi.
- Tek pencere; ikinci kez açınca var olan pencere öne gelir. Pencerenin yeri ve boyutu hatırlanır, en küçük boyut 940×600.
- Menü çubuğunda / sistem tepsisinde Sisoda simgesi (göster, ayarlar, çık). Okunmamış mesaj varsa Dock'ta veya görev çubuğunda rozet, tepside nokta ya da bahsetme sayısı.
- Pencereyi kapatınca uygulama menü çubuğunda / tepside çalışmaya devam eder (Masaüstü ayarlarından kapatılabilir).
- Ekran paylaşımı için kendi seçim penceresi: ekranlar ve pencereler küçük önizlemeyle. Windows'ta bilgisayarın sesi de paylaşılabilir; macOS ve Linux'ta şimdilik yalnızca görüntü gider (macOS'ta Electron'un verdiği ses kaydı görüntüyle birlikte açılınca hemen kapanıyor).
- Pencere arkadayken de çalışan bas-konuş tuşu (web tarafının bağlanması gerekiyor, aşağıya bak).
- `sisoda://invite/KOD` gibi linkler uygulamada açılır.
- Bildirime tıklayınca pencere öne gelir.
- Güncelleme kontrolü (aşağıda).

Uygulamanın kendi ekranları (başlangıç, bağlantı yok, ekran paylaşma seçici) `resources/` altında; renkler `resources/tokens.css` içinde web'deki `apps/web/src/index.css` değerlerinin kopyası, yazı tipi web'deki Figtree (OFL lisansı `resources/fonts/OFL.txt`). Web'de bir renk değişirse burada da değiştir. Menüler ve bu ekranlar web uygulamasının seçili dilinde (ilk açılışta sistem dilinde).

## Geliştirirken çalıştırma

Gerekenler: Node.js 22 veya üstü. Bu klasör kök `npm install`'a dahil değil, kendi paketleri var.

```bash
cd apps/desktop
npm install
npm start
```

`npm start` canlı siteyi (https://sisoda.app) açar. Yerelde çalışan Sisoda'ya bağlamak için önce kökte `docker compose up -d`, sonra:

```bash
npm run dev
```

Bu `https://localhost:8443` adresini açar ve yalnızca localhost'un kendi imzalı sertifikasını kabul eder. Başka adres için `npx electron . --url=https://localhost:8443` veya `SISODA_URL=... npm start`. Paketlenmiş uygulama bu ayarları yok sayar, hep sisoda.app'i açar.

Web tarafında yaptığın değişikliği masaüstünde görmek için web'i Vite ile çalıştır (`npm run dev -w @sisoda/web`, http://localhost:5173) ve uygulamayı ona bağla: `SISODA_URL=http://localhost:5173 npm start`. Vite'in `/api` yönlendirmesi API'nin 3000 portunda açık olmasını bekler.

Tip denetimi: `npm run typecheck`.

## Kurulum dosyası üretme

| Hedef | Komut | Çıktı (`apps/desktop/release/`) | Nerede çalışır |
|---|---|---|---|
| macOS (Apple Silicon + Intel) | `npm run dist:mac` | `Sisoda-<sürüm>-arm64.dmg`, `Sisoda-<sürüm>-x64.dmg` | Yalnızca Mac'te |
| Windows x64 | `npm run dist:win` | `Sisoda-Setup-<sürüm>.exe` | Windows'ta veya Mac'te |
| Linux x64 | `npm run dist:linux` | `Sisoda-<sürüm>-x86_64.AppImage` | Linux'ta veya Mac'te |

Üçü de bu Mac'te üretildi. Windows ve Linux dosyaları Mac'te üretilebiliyor ama orada denenmedi; ilk sürümden önce bir Windows ve bir Linux bilgisayarda kurup açmak gerekir. Mac'in yoksa ücretsiz yol:

- GitHub Actions: GitHub'da Actions → desktop-release → Run workflow (`.github/workflows/desktop-release.yml`). Üç işletim sisteminin dosyaları da işin sonunda "Artifacts" altında indirilebilir. Açık depolarda ücretsiz, özel depolarda aylık ücretsiz dakika kotasından düşer.

## Kullanıcıların göreceği uyarılar

Windows ve Linux sürümleri imzasız olduğu için ilk açılışta işletim sistemi uyarır; uygulama zararlı olduğu için değil, yayıncısı doğrulanmadığı için.

**macOS:** Uygulama Apple'ın Developer ID sertifikasıyla imzalı ve Apple onaylı (notarized). DMG'yi açıp Sisoda'yı Uygulamalar klasörüne sürüklemek yeterli, uyarı çıkmaz. Derlemek için `Developer ID Application` sertifikası anahtarlıkta olmalı ve onay için App Store Connect API anahtarı ortam değişkenlerinde verilmeli: `APPLE_API_KEY` (.p8 dosyasının yolu), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`. Sertifika `build/sign.cjs` içinde parmak iziyle seçilir; sertifika yenilenirse oradaki parmak izini güncelle.

İlk kullanımda macOS mikrofon, kamera ve ekran kaydı izni ister. Ekran kaydı iznini verdikten sonra Sisoda'yı kapatıp açmak gerekir. Bas-konuş tuşu için Erişilebilirlik izni istenir (Sistem Ayarları → Gizlilik ve Güvenlik → Erişilebilirlik → Sisoda).

**Windows:** Kurulumda "Windows kişisel bilgisayarınızı korudu" (SmartScreen) çıkar. **Ek bilgi** → **Yine de çalıştır**. Kurulum yönetici izni istemez, kullanıcı klasörüne kurulur.

**Linux:** AppImage dosyasını indir, çalıştırılabilir yap ve aç:
```bash
chmod +x Sisoda-*.AppImage
./Sisoda-*.AppImage
```
Bazı dağıtımlarda `libfuse2` paketi gerekir. Wayland oturumunda pencere arkadayken bas-konuş çalışmaz (yalnızca X11).

## Güncellemeler

Uygulama açılışta ve 6 saatte bir `https://sisoda.app/desktop/` adresine bakar (Ayarlar → Masaüstü'nde ve Sisoda menüsünde elle de denetlenir). Orada dosya yoksa ya da internet yoksa sessizce geçer.

- **Windows ve Linux:** yeni sürümü arka planda indirir, uygulamanın sol altında "Yeniden başlat ve güncelle" diye sorar. "Sonra" denirse uygulama kapanınca kurulur.
- **macOS:** 1.2.0'dan itibaren Windows'taki gibi kendini günceller. 1.1.3 ve öncesi imzasız olduğu için onlarda "İndir" düğmesi yeni DMG'yi tarayıcıda açar; kullanıcı bir kez eskisinin üstüne sürükler.

Yeni sürüm yayınlama:
1. `package.json` içindeki `version` değerini artır (ör. `1.0.0` → `1.0.1`).
2. Kurulum dosyalarını üret: Mac'te sırayla `npm run dist:mac`, `npm run dist:win`, `npm run dist:linux` (her komut `release/` klasörüne ekler; temiz başlamak için önce `release/` klasörünü sil).
3. `release/` klasöründeki şu dosyaları sunucuda `https://sisoda.app/desktop/` altına koy (eskilerin üstüne yaz):
   - `latest.yml`, `Sisoda-Setup-<sürüm>.exe`, `Sisoda-Setup-<sürüm>.exe.blockmap`
   - `latest-mac.yml`, iki `.dmg`, iki `.zip` ve `.blockmap` dosyaları
   - `latest-linux.yml`, `Sisoda-<sürüm>-x86_64.AppImage`
4. `.yml` dosyalarını en son yükle; uygulamalar sürümü onlardan okur.

Sunucunun bu klasörü dosya olarak sunması gerekir (Caddy'de `/desktop/*` için `file_server`). Bu henüz ayarlı değil.

## Web tarafının kullandığı API

Masaüstünde sayfada `window.sisodaDesktop` vardır (tarayıcıda yoktur). Tam tanım `src/api.ts` içindeki `SisodaDesktopApi`; web'deki kopyası `apps/web/src/desktop.ts` (ikisi birlikte değişmeli). Web `desktop.ts` yüklenince `<html>`'e `data-desktop` ve `data-platform` koyar; çerçevesiz pencere stilleri (`apps/web/src/index.css`) bunlara bakar. Başlıcaları:

- `ready()`: site ilk ekranını çizdi, başlangıç ekranı kalkar (çağrılmazsa sayfa yüklendikten 2,5 saniye sonra kalkar).
- `setTitleBarColors({ theme, background, symbol })` ve `setLanguage('tr' | 'en')`: Windows/Linux pencere düğmelerinin rengi, menülerin dili; bir sonraki açılışın başlangıç ekranı da bunlarla boyanır.
- `getSettings()` / `updateSettings()`, `relaunch()`, `getUpdateState()` / `checkForUpdates()` / `installUpdate()` / `onUpdateState()`, `getPushToTalkState()` / `openAccessibilitySettings()`, `onOpenSettings()`.
- Bas-konuş: `setPushToTalkKey(code)` ve `onPushToTalk(callback)`, aşağıda.

`code` web'in zaten sakladığı `KeyboardEvent.code` değeridir (`Backquote`, `ControlLeft`, `F13`...). Electron'un "accelerator" biçimi yerine bu seçildi çünkü accelerator tek başına Sol Ctrl gibi bir tuşu ifade edemiyor ve web zaten `code` saklıyor. Basma ve bırakma ayrı ayrı gelir; tuş basılı tutulunca tekrar olay gelmez.

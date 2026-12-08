# Sisoda mobil (Android ve iOS)

Sisoda'nın telefon uygulaması. Expo SDK 58 + React Native 0.88 ile yazıldı, ekranlar tamamen yerel (web sayfası gömülü değil). Her şey bu bilgisayarda ücretsiz derlenir; Expo'nun ücretli bulut derleme hizmeti (EAS) kullanılmaz.

Bu klasör kök `package.json`'daki npm workspace'lerinin dışında; kendi `package.json` ve `package-lock.json` dosyası var. Ortak tipler ve doğrulama şemaları `packages/shared` paketinden, onun derlenmiş hâlinden (`packages/shared/dist`) okunur.

## Gerekenler (bir kez)

- Node.js 22 ve npm
- Java 17 (JDK)
- Android Studio, içinden kurulan Android SDK ve bir emülatör (örneğin "Medium Phone"). `ANDROID_HOME` değişkeni `~/Library/Android/sdk` olmalı.

## İlk kurulum

Proje kökünde (sisoda klasöründe):

```bash
npm install
npm run build -w @sisoda/shared
```

Sonra mobil klasöründe:

```bash
cd apps/mobile
npm ci
```

`packages/shared` içinde bir şey değişirse `npm run build -w @sisoda/shared` komutunu kökte tekrar çalıştır.

## Kendi sunucuna bağlanan APK

Uygulamanın bağlanacağı site `EXPO_PUBLIC_API_URL` ile verilir (verilmezse `https://localhost:8443`, yereldeki ortam). Telefona kurup denemek ya da başkalarına dağıtmak için:

```bash
cd apps/mobile
export EXPO_PUBLIC_API_URL=https://sohbet.ornek.com
npx expo prebuild --platform android --clean
cp ANAHTAR.keystore android/app/debug.keystore
cd android
./gradlew assembleRelease
```

Çıkan dosya: `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`. Bunu telefona at ve aç (Android "bilinmeyen kaynaklardan yükleme" izni ister).

APK'yı küçük tutan ayarlar `plugins/with-release-size.js` içinde; `prebuild --clean` her seferinde bunları `android/gradle.properties` dosyasına yeniden yazar, elle bir şey eklemen gerekmez:

- Yalnızca 64 bit ARM (`arm64-v8a`) için derlenir. 2019'dan beri satılan telefonların hepsi bu. Çok eski, 32 bit bir telefona kurulamaz; öyle biri çıkarsa o kişiye ayrı bir APK derle: `./gradlew assembleRelease -PreactNativeArchitectures=armeabi-v7a`.
- Yerel kütüphaneler APK içinde sıkıştırılır (`expo.useLegacyPackaging=true`): indirme yarı yarıya küçülür, kurulumdan sonra telefonda biraz daha fazla yer tutar.
- Kullanılmayan kaynaklar atılır (`android.enableShrinkResourcesInReleaseBuilds=true`).

Üçü birlikte APK'yı 80 MB'tan 30,5 MB'a indirdi (Kasım 2026 ölçümü).

İmza: APK, sana özel bir anahtarla (`ANAHTAR.keystore`, git'e koyma) imzalanır. Prebuild'in hazır imza ayarı kullanılsın diye anahtarın takma adı `androiddebugkey`, şifresi `android` olmalı; gizliliği dosyanın kendisinde. Anahtarı bir kez üretmek için: `keytool -genkeypair -v -keystore ANAHTAR.keystore -alias androiddebugkey -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname CN=Sisoda`. `cp` adımı atlanırsa APK şablonun herkese açık anahtarıyla imzalanır: telefondaki uygulamanın üzerine kurulmaz, passkey ve davet linkleri çalışmaz. Bu dosyayı yedekle; kaybolursa yeni anahtarla çıkan uygulama eskisinin üzerine kurulamaz, herkes bir kez kaldırıp yeniden kurmak zorunda kalır. Anahtar değişirse "Passkey" bölümündeki iki yeri de güncelle.

### Uygulama içi güncelleme

Uygulama açılışta (ve açık kaldıkça en fazla 6 saatte bir) sitenin `/desktop/android.json` dosyasına bakar; oradaki `versionCode` kurulu olandan büyükse APK'yı sormadan arka planda indirir, SHA-256'sını kontrol eder ve önbellekte tutar. Bitince "Sisoda güncellemesi hazır" bildirimi gelir (uygulama açıksa üstte "Kur" düğmeli küçük bir şerit de çıkar); bildirime dokununca Android'in kurulum ekranı açılır. Aynı sürüm iki kez indirilmez, eski APK'lar silinir, yarım kalan indirme bir sonraki denetimde baştan yapılır. Her yeni sürümde:

1. `app.config.ts` içindeki `android.versionCode` değerini bir artır, APK'yı yukarıdaki gibi derle.
2. APK'yı sunucudaki `./desktop-releases/Sisoda.apk` olarak yayınla (site `/desktop/Sisoda.apk` adresinde sunar; web'deki indirme sayfası da buna bağlanır), yanına şu biçimde `android.json` koy (`shasum -a 256 Sisoda.apk` ile özeti al):

```json
{ "versionCode": 3, "versionName": "1.0.0", "url": "https://sohbet.ornek.com/desktop/Sisoda.apk", "sha256": "…64 karakter…", "notes": "Kısa Türkçe not ya da boş" }
```

`url` uygulamanın bağlandığı site altında ve https olmalı; özet tutmazsa uygulama dosyayı kurmaz. Dosya yoksa ya da ağ yoksa uygulama sessizce geçer (yalnızca loga yazar).

### Google Play paketi

Play'e giden paket uygulama içi güncelleyiciyi ve APK kurma iznini içermez, güncellemeleri Play verir. `SISODA_STORE=play` hem prebuild'de hem gradle'da geçerli olmalı: gradle derleme sırasında `app.config.ts`'i yeniden okuyup uygulamaya gömer, değişken orada yoksa Play paketi kendini APK sanır ve kuramadığı güncellemeyi gösterir.

```bash
cd apps/mobile
export SISODA_STORE=play
npx expo prebuild --platform android --clean
cp ANAHTAR.keystore android/app/debug.keystore
cd android
./gradlew bundleRelease
```

Çıkan dosya: `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab`.

## Geliştirirken: emülatörde çalıştırma

1. Emülatörü Android Studio'dan (Device Manager) başlat.
2. Uygulamayı derleyip emülatöre kur ve geliştirme sunucusunu (Metro) başlat:

```bash
cd apps/mobile
npx expo run:android
```

Kodda bir şeyi değiştirdiğinde ekran kendiliğinden yenilenir. Sadece JavaScript değiştiyse yeniden derlemek gerekmez, `npx expo start` yeterli.

### Uygulamayı yereldeki Docker ortamına bağlamak

Bilgisayardaki test ortamına (`https://localhost:8443`, kendinden imzalı sertifika) bağlanmak için üç şey gerekir:

1. **Küçük bir aracı (proxy) başlat.** Android, "localhost" adresine bağlanırken sunucuya hangi siteyi istediğini (SNI) söylemiyor; Caddy de bu yüzden bağlantıyı reddediyor. Aracı bunu düzeltir ve ilk çalıştığında uygulamanın güveneceği sertifikayı (`dev-ca.crt`) üretir:

   ```bash
   cd apps/mobile
   node scripts/local-proxy.mjs                      # e2e ortamı: sisoda-e2e-web-1, port 8443
   node scripts/local-proxy.mjs sisoda-web-1 443     # normal geliştirme ortamı
   ```

   Bu pencere açık kalsın.

2. **Emülatörün 8443 portunu aracıya yönlendir** (emülatör her yeniden açıldığında tekrar):

   ```bash
   adb reverse tcp:8443 tcp:8444
   adb reverse tcp:8081 tcp:8081
   ```

3. **Uygulamayı bu sertifikaya güvenecek şekilde derle ve adresi ver:**

   ```bash
   SISODA_DEV_CA=./dev-ca.crt npx expo prebuild --platform android
   EXPO_PUBLIC_API_URL=https://localhost:8443 npx expo run:android
   ```

   `SISODA_DEV_CA` yalnızca debug derlemelerinde işe yarar; release APK bu sertifikaya hiçbir zaman güvenmez.

Test hesapları e2e ortamındakilerle aynı (örneğin `yonetici@ornek.test`).

## iOS

iOS sürümü aynı koddan, bu Mac'te Xcode ile ücretsiz derlenir. Bir kez Xcode'u kur, Xcode → Settings → Accounts'tan Apple Developer hesabınla giriş yap. Takım kimliğini `APPLE_TEAM_ID` ortam değişkeniyle ver (prebuild ve derleme sırasında) ve `ios-export.plist` içindeki `TAKIM_KIMLIGI` yerine yaz; paket adını (`app.sisoda`) kendininkiyle değiştirmen gerekebilir.

Simülatörde denemek:

```bash
cd apps/mobile
npx expo prebuild --platform ios
npx expo run:ios
```

Yereldeki e2e ortamına bağlamak için simülatöre Caddy'nin kök sertifikasını bir kez ekle (`docker cp sisoda-e2e-web-1:/data/caddy/pki/authorities/local/root.crt ./dev-ca.crt`, sonra `xcrun simctl keychain booted add-root-cert dev-ca.crt`) ve `EXPO_PUBLIC_API_URL=https://localhost:8443 npx expo run:ios` ile başlat. Simülatör bilgisayarın ağını kullandığı için Android'deki aracıya ve `adb reverse` adımlarına gerek yok.

App Store için arşiv: "Apple Distribution" sertifikası anahtarlıkta, uygulama ve bildirim eklentisi için App Store profilleri `~/Library/Developer/Xcode/UserData/Provisioning Profiles` altında olmalı. İmza ayarları hedef başına projede durduğu için arşiv komutuna profil verilmez. Yükleme App Store Connect API anahtarıyla yapılır.

```bash
cd apps/mobile/ios
export LANG=en_US.UTF-8
xcodebuild -workspace Sisoda.xcworkspace -scheme Sisoda -configuration Release -destination 'generic/platform=iOS' -archivePath build/Sisoda.xcarchive DEVELOPMENT_TEAM=<TAKIM_KIMLIGI> archive
xcodebuild -exportArchive -archivePath build/Sisoda.xcarchive -exportPath build/export -exportOptionsPlist ../ios-export.plist
API_PRIVATE_KEYS_DIR=<anahtar-klasoru> xcrun altool --upload-app -t ios -f build/export/Sisoda.ipa --apiKey <ANAHTAR_KIMLIGI> --apiIssuer <ISSUER_ID>
```

`LANG` olmadan CocoaPods (prebuild sırasında) Unicode hatasıyla durur. Her yüklemede `app.config.ts` içindeki `ios.buildNumber` değerini bir artır.

Geniş ekranlar: iPad'de, açık iPhone Duo'da ve açık katlanabilir Android telefonlarda (pencere 660 pt ve üstü) sunucu listesi ve kanallar solda sabit durur; 860 pt ve üstünde üye listesi de sağda açılır (başlıktaki üyeler düğmesi gizler/gösterir). Daha dar pencerede eski kaydırmalı paneller kullanılır. Geniş ekranda sunucu listesi ve kanallar her sayfada solda kalır; profil, ayarlar ve diğer sayfalar sağdaki alanda en fazla 560 pt'lik bir sütunda açılır. iPhone Duo'da saat, Wi-Fi ve kamera yatay tutuşta ekranın sağında dikey bir şerit olarak durur; iOS bunu sağ güvenli alan (84 pt) olarak bildirir. Arka planlar şeridin altına uzanır, düğme ve yazılar şeridin solunda kalır. iPhone'larda yön yalnızca dikeydir; iPad ve iPhone Duo pencereyi her yöne çevirebilir (iOS 27'den beri yeniden boyutlanan pencerelerde yön kilidi uygulanmıyor).

iOS'ta şimdilik olmayanlar: ekran paylaşımı (Broadcast Upload Extension gerekir), anlık bildirimler (API yalnızca FCM veri mesajı gönderiyor, APNs yolu yok; uygulama açıkken ve arka plandayken yerel bildirimler çalışır), passkey (iOS modülü yok) ve uygulama içi APK güncellemesi (iOS güncellemeleri TestFlight/App Store'dan gelir). Bu düğmeler iOS'ta görünmez. Yaş sınırlı kanallar da yalnızca web sitesinde verilen onayla açılır.

`package.json` içindeki `expo.autolinking.ios.buildFromSource` listesi, Expo'nun hazır derlenmiş halleri kurulu `expo-modules-core` ile uyuşmayan modülleri kaynaktan derletir; uyuşmazlıkta uygulama açılır açılmaz kapanır. Expo paketleri birlikte güncellenince liste kaldırılabilir.

## Kontroller

```bash
cd apps/mobile
npx tsc --noEmit
```

## Neler var

- Giriş (iki adımlı doğrulama kodu dahil), kayıt, çıkış, e-posta doğrulama ve şartlar ekranları
- Sohbetin herhangi bir yerinde sağa kaydırınca açılan, ekranın tamamını kaplayan ana panel (Discord mobildeki gibi): sunucu listesinin en üstünde okunmamış DM'ler sayı rozetiyle, "Mesajlar" sayfasında arama, Arkadaş Ekle, "Şimdi aktif" kartları, her konuşmada durum noktası, son mesaj önizlemesi ve zaman; sunucuda üye sayısı, arama, davet ve etkinlik düğmeleri; altta profil kartı ve bildirim zili. Sola kaydırınca tam ekran üye listesi. Sohbetteyken geri tuşu önce bu paneli açar
- Sohbet başlığı Discord'daki gibi sade: DM'de sesli arama, görüntülü arama ve mesaj arama; kanalda arama ve üyeler. Başlığa (ad ve ok) dokununca ayrıntılar açılır: sabitlenenler, konular, bildirimler, davet, grup üyeleri ve kişi ekleme, profil, yeniden adlandırma ve ayrılma
- DM'lerde "Cevapsız arama" / "Arama sona erdi" kartları; kendi profil sayfan (profil kartına dokununca)
- Metin kanalları ve DM'ler: gerçek zamanlı mesajlar, yanıtlama, düzenleme, silme, tepkiler, markdown ve kod renklendirme, spoiler, link önizlemeleri, sunucu emojileri, resim ve dosya gönderme, sesli mesaj kaydetme/dinleme, anket oluşturma ve oy verme, GIF (sunucuda KLIPY açıksa), mesaj iletme, sabitleme, kaydetme, rapor etme, konu (thread) açma, bot komutları (`/komut ad:değer`), "yeni mesajlar" çizgisi, "yazıyor" göstergesi
- Sabitlenmiş mesajlar, konular, sunucu ve DM içinde arama (kişi, kanal, link/resim/dosya filtreleri), bahsetmeler ve kaydedilen mesajlar
- Ses kanalları ve DM aramaları (LiveKit): katılma, kanal listesinde içeridekiler, tam ekran ses odası, küçük ses çubuğu, mikrofon/sağırlaştırma, kamera ve kamerayı çevirme, ekran paylaşımı, başkalarının kamerasını/ekranını büyütme, kişi bazında ses seviyesi, hoparlör/kulaklık/Bluetooth seçimi, bas-konuş, gelen arama ekranı. Arama sürerken ekran kapansa da ses devam eder (bildirim çubuğunda "Ayrıl" düğmeli bir bildirim görünür).
- Arkadaşlar (ekleme, kabul/ret, çıkarma, engelleme), yeni DM ve grup DM, profil kartı, kendi profilini düzenleme (resim, görünen ad, zamirler, hakkımda, süreli özel durum)
- Sunucu oluşturma, davet linkiyle katılma (`https://<site>/invite/KOD` ve `sisoda://invite/KOD` linkleri uygulamada açılır), davet paylaşma, sunucu takma adı, sunucudan ayrılma, sunucu/kanal bildirim ayarları (tüm mesajlar/bahsetmeler/hiçbiri, süreli susturma), karşılama ekranında kuralları kabul etme
- Uzun basma menüleri (Discord'daki gibi): sunucu, klasör, kategori, kanal, ses kanalı, DM, mesaj, link ve resim, tepki, konu, bahsetme/kaydedilen/sabitlenen mesaj kartları ve her yerde aynı kişi menüsü (profil, bahset, mesaj, arama, arkadaşlık, engelleme, rapor, yetkisi olana roller, takma ad, zaman aşımı, atma, yasaklama, seste susturma/sağırlaştırma/taşıma; aynı ses odasındaysan kişisel ses seviyesi ve bu cihazda susturma). Kendi avatarına uzun basınca durum ve profil.
- Görünüm (hesapta saklanır, web ile aynı): Koyu, Daha koyu, Siyah, Açık; renkli temalar Orman, Alacakaranlık, Deniz, Kum; gradyan temalar Kuzey ışığı, Kor, Şafak; doygunluk ve kontrast kaydırıcıları, yüksek kontrast; GIF, hareketli emoji ve çıkartmaları otomatik oynatmayı kapatma (kapalıyken ilk kare görünür, dokununca oynar). Durum çubuğu, alt gezinme çubuğu, pencereler ve uyarı kutuları temaya uyar
- Ayarlar: durum, ses (açık mikrofon / bas-konuş, gürültü ve yankı engelleme), dil, şifre değiştirme, iki adımlı doğrulamayı kapatma, passkey ekleme/yeniden adlandırma/kaldırma, hesap silme, geri bildirim, gizlilik ve kullanım şartları
- Passkey: giriş ekranında "Passkey ile giriş yap", iki adımlı doğrulamada "Passkey kullan"

## Anlık bildirimler (FCM)

Bildirimler Firebase Cloud Messaging ile gelir (ücretsiz). Uygulama, Firebase'in Android ayar dosyası olmadan da derlenir ve çalışır; o zaman bildirimler kapalıdır.

1. Firebase konsolundan indirdiğin `google-services.json` dosyasını `apps/mobile/google-services.json` olarak koy. Bu dosya git'e girmez (`.gitignore` içinde).
2. `npx expo prebuild --platform android --clean` çalıştır ve uygulamayı yeniden derle. `app.config.ts` dosyayı görünce `android.googleServicesFile` ayarını kendisi ekler; elle bir şey değiştirmen gerekmez.

Uygulama girişten sonra bildirim izni ister, telefonun FCM anahtarını `PUT /api/push/devices` ile sunucuya bildirir, çıkışta `DELETE /api/push/devices` ile siler. Bildirime dokununca ilgili DM, kanal ya da konu açılır.

Mesaj ve arama bildirimlerini uygulamanın kendi yerel kodu çizer (`modules/push-notifications/`), bu yüzden uygulama kapalıyken, kaydırılıp kapatılmışken ve telefon yeniden başladıktan sonra da çalışır:

- **Sohbet başına bir bildirim:** gönderenin adı ve resmi, son birkaç mesaj alt alta, sunucu ve kanal adı. Hepsi bir "Yeni mesajlar" özetinin altında toplanır. Android 11 ve sonrasında "Sohbetler" bölümünde görünür.
- **Yanıtla ve Okundu işaretle:** uygulama açılmadan çalışır; uygulamanın oturumu (çerezleri) kullanılır, süresi dolmuşsa yenilenir. Yanıt gidince bildirim kapanır; gidemezse bildirimde "Gönderilemedi" yazar.
- **Başka yerde okununca kapanır:** web'de, masaüstünde ya da bu telefonda okunan sohbetin bildirimi silinir. Silinen mesaj bildirimden çıkar, düzenlenen mesaj güncellenir.
- **Gelen arama:** kilit ekranında bile tam ekran arama ekranı açılır ve telefon gibi çalar. "Aç" uygulamayı doğrudan aramaya sokar (kilitliyse önce kilidi açmanı ister), "Reddet" uygulamayı açmadan reddeder. Arayan vazgeçince, başka cihazda açılınca ya da süre dolunca çalma durur; açılmayan arama "Cevapsız arama" bildirimi bırakır.
- **Bildirim türleri** (telefonun ayarlarında sesi ve önemi ayrı ayrı seçilir): Direkt mesajlar, Bahsetmeler ve yanıtlar, Sunucu mesajları, Gelen aramalar, Cevapsız aramalar, Hatırlatıcılar ve diğerleri.

Android 14 ve sonrasında telefon "tam ekran bildirim" iznini kapatabilir; o zaman arama yalnızca bildirim olarak görünür ve Ayarlar → Bildirimler'de "Kilit ekranında arama ekranı" satırı çıkar. "Durmaya zorla" (Force stop) yapılmış bir uygulamaya Android hiçbir bildirim iletmez; uygulama bir kez açılana kadar bildirim gelmez.

Yerel e2e ortamında API, telefon bildirimlerini gerçek Firebase yerine `e2e/fcm-mock.mjs`'e gönderir; `e2e/73-phone-notifications.spec.ts` gönderilen verileri denetler.

## Davet linklerinin uygulamada açılması (App Links)

`sisoda://invite/KOD` her zaman uygulamayı açar. `https://<site>/invite/KOD` linklerinin tarayıcı yerine doğrudan uygulamada açılması için sunucunun `/.well-known/assetlinks.json` adresinde APK'yı imzalayan anahtarın SHA-256 parmak izini yayınlaması gerekir; `deploy/Caddyfile` bunu `.env`'deki `ANDROID_CERT_SHA256`'dan üretir. iPhone'daki karşılığı (`apple-app-site-association`) `APPLE_TEAM_ID`'den üretilir. O dosya yokken Android linki tarayıcıda açar (uygulama yine "Birlikte aç" listesinde görünür).

## Passkey

Passkey'ler Android'in Credential Manager'ı üzerinden oluşturulur ve kullanılır (`modules/passkeys/`). İki şey birbirini tutmalı:

- APK'yı imzalayan anahtarın SHA-256 parmak izi (`keytool -list -v -keystore ANAHTAR.keystore | grep SHA256`),
- `.env`'deki `ANDROID_CERT_SHA256` (API passkey'leri buna göre kabul eder, `deploy/Caddyfile` aynı değerden `assetlinks.json`'u `get_login_creds` izniyle üretir).

İmza anahtarı değişirse `ANDROID_CERT_SHA256`'yı da güncelle; yoksa eski APK ile oluşturulan passkey'ler yeni APK'da çalışmaz ve yeni passkey eklenemez. Passkey yalnızca sitenin gerçek alan adı için çalışır; uygulama yereldeki Docker ortamına bağlıyken denenemez. Telefonda ekran kilidi ve Android 13 ve öncesinde Google Play Hizmetleri gerekir; yoksa uygulama bunu açıkça söyler.

## Ses ve görüntüyü emülatörde denemek

- LiveKit'in TCP portunu da emülatöre yönlendir (e2e ortamında 17881, normal ortamda 7881): `adb reverse tcp:17881 tcp:17881`. UDP emülatöre yönlendirilemediği için bağlantı TCP üzerinden kurulur.
- Bu bilgisayardaki emülatör, uygulama mikrofonu açtığında kilitlenip kapanabiliyor. O zaman emülatörü sessiz başlat: `emulator -avd Medium_Phone -no-audio`. Bu modda mikrofon sessizdir ve karşı tarafı duyamazsın, ama bağlantı, kamera, katılımcı listesi ve ses akışı (paketler) denenebilir.
- Gerçek ses kalitesini, hoparlör/Bluetooth geçişini, ekran kapalıyken aramanın sürmesini ve ekran paylaşımını gerçek bir telefonda dene.

## Klasör düzeni

- `src/app/` ekranlar (expo-router: dosya adı = sayfa)
- `src/components/` ekran parçaları
- `src/api.ts`, `src/socket.ts` sunucuyla konuşma; oturum web'deki gibi httpOnly çerezlerde tutulur
- `src/locales/tr.json`, `src/locales/en.json` arayüz metinleri
- `src/theme.ts` temaların renkleri ve ölçüler (web'deki `apps/web/src/index.css` ile aynı değerler). Stiller `makeStyles` ile o anki temanın renklerinden kurulur; bileşen içinde `useStyles()` ve `useColors()` kullanılır
- `src/voice/` ses ve görüntü bağlantısı (LiveKit), aramalar ve ses ayarları
- `modules/call-service/` arama sürerken mikrofonu ve kamerayı arka planda açık tutan küçük Android servisi
- `plugins/` derleme sırasında Android ayarlarını değiştiren eklentiler (yerel sertifika, temaya uyan uyarı pencereleri)
- `android/` klasörü `expo prebuild` ile üretilir, git'e girmez; ayarlar `app.config.ts` içinde

// Markdown for the policy and support pages on web and mobile.
// {{contact}} stands for the instance contact address (contactEmail in /api/auth/status).
export const legalDocuments = {
  privacy: {
    tr: `# Gizlilik politikası

Son güncelleme: 15 Kasım 2026

Bu metin, Sisoda'yı kullanırken kişisel verilerinin nasıl işlendiğini 6698 sayılı Kişisel Verilerin Korunması Kanunu (KVKK) çerçevesinde anlatır.

## Veri sorumlusu

Sisoda, toplulukların yazılı, sesli ve görüntülü sohbet ettiği çevrim içi bir hizmettir. Verilerinin sorumlusu Sisoda'yı işleten ekiptir. İletişim: {{contact}}.

## Hangi verileri işliyoruz

- **Hesap bilgileri:** e-posta adresin, kullanıcı adın, şifrenin geri çevrilemeyen özeti (şifrenin kendisi saklanmaz), avatarın, durumun ve durum mesajın.
- **İçerik:** gönderdiğin mesajlar, yüklediğin dosyalar, tepkiler, sabitlemeler, arkadaşlık ve engelleme kayıtların, üye olduğun sunucular.
- **Teknik kayıtlar:** giriş yaptığın oturumlar, IP adresin ve tarayıcı bilgisi; bunlar güvenlik ve kötüye kullanımı önlemek için tutulur.
- **Ses ve görüntü:** sesli ve görüntülü görüşmeler ile ekran paylaşımları uçtan uca şifrelenir ve Sisoda'nın medya sunucuları üzerinden iletilir; sunucular içeriği açamaz. Görüşmeler Sisoda tarafından hiçbir zaman kaydedilmez, içerikleri saklanmaz. Klipleri açan bir kullanıcının cihazı, ses kanalındayken son 30 saniyeyi yalnızca kendi belleğinde tutar; kullanıcı klibi bir kanala gönderirse klip, gönderdiği bir dosya gibi saklanır. Başkalarının kliplerinde yer almak istemezsen Ayarlar → Gizlilik'ten kapatabilirsin.

## Neden ve hangi hukuki sebeple işliyoruz

- Hesabını açmak, giriş yapmanı sağlamak, mesajlarını, dosyalarını ve görüşmelerini iletmek, e-posta adresini doğrulamak ve şifre sıfırlama bağlantısı göndermek: hizmetin sunulması için sözleşmenin kurulması ve ifası (KVKK md. 5/2-c).
- Oturum ve sunucu istek kayıtları (IP adresi dahil) ile güvenlik önlemleri: kötüye kullanımı önleme ve hizmeti koruma konusundaki meşru menfaat (KVKK md. 5/2-f).

Verilerin reklam, profil çıkarma veya satış amacıyla kullanılmaz.

## Ne kadar süre saklıyoruz

- Hesap bilgilerin ve içeriğin hesabını silene kadar saklanır.
- Hesabını sildiğinde e-posta adresin, şifre özetin, profilin, avatarın, oturumların ve yüklediğin dosyalar silinir. Yalnızca dosyadan oluşan mesajların da silinir. Yazı içeren mesajların konuşmaların bütünlüğü için kalır; yazar olarak senin adın yerine "Silinmiş kullanıcı" görünür. Kalmasını istemediğin mesajları hesabını silmeden önce kendin silebilirsin.
- Sunucu istek kayıtları (IP adresi dahil) dönüşümlü tutulur: her hizmet için en fazla yaklaşık 30 MB saklanır, eskileri silinir. Bu, trafiğe göre birkaç günden birkaç haftaya kadar sürer.
- Süresi dolmuş oturumlar ile kullanılmış veya süresi dolmuş e-posta bağlantıları (doğrulama, şifre sıfırlama) en geç yaklaşık bir hafta içinde silinir.
- Giriş yaptığın tarayıcı ve uygulamaların kaydı (yalnızca sisoda_did çerezinin özeti; konum veya IP yok) bir yıl hiç kullanılmazsa silinir. Yeni bir cihazdan giriş yapılınca seni uyarmak için tutulur.
- Veri kaybına karşı günlük yedek alınır ve yedekler 7 gün saklanır; silinen veriler en geç bu süre sonunda yedeklerden de çıkar.

## Kimlerle paylaşıyoruz

Verilerin satılmaz. Reklam ölçümüne açık rıza verirsen, çerez politikasında yazan sınırlı bilgiler (reklam tıklamasının kimliği, ziyaret edilen sayfa) Google'a iletilir; adın, e-postan ve mesajların iletilmez. Hizmeti çalıştırmak için iki tür hizmet sağlayıcıyla çalışılır: sunucuların bulunduğu barındırma sağlayıcısı (verilerini yalnızca Sisoda adına saklar) ve doğrulama ile şifre sıfırlama e-postalarını ileten e-posta sağlayıcısı (ona yalnızca e-posta adresin ve e-postanın içeriği iletilir). Bu sağlayıcılardan yurt dışında bulunanlara aktarım, KVKK md. 9 kapsamında yurt dışına aktarım sayılır. Yasal bir zorunluluk olduğunda yetkili kurumlarla paylaşım yapılabilir.

Bazı özellikler üçüncü taraf hizmetleri kullanır ve yalnızca sen o özelliği kullandığında devreye girer: GIF aramasında arama kelimen KLIPY'ye gider, GIF'ler (sohbette gönderilenler dahil) KLIPY'nin sunucularından yüklenir ve KLIPY IP adresini görür; birlikte izlemede video YouTube'un oynatıcısıyla açılır ve YouTube senin IP adresini görür; Spotify, Steam, GitHub veya Last.fm hesabını bağlarsan o hizmetten kullanıcı adın ve dinlediğin veya oynadığın şey alınır. Mesajdaki bağlantıların önizlemesini Sisoda'nın sunucusu çeker, yani o siteler senin IP adresini görmez.

Mesajların ve profilin, bulunduğun sunuculardaki ve konuşmalardaki diğer kullanıcılar tarafından görülür.

## Çerezler

Oturumunu açık tutan zorunlu çerezler kullanılır. Bunların dışında yalnızca açık rıza verirsen, Google reklamlarına tıklayıp kayıt olanları ölçmek için Google'ın dönüşüm çerezleri kullanılır; onay vermezsen Google'a hiçbir istek gitmez. Ayrıntılar ve tercihini değiştirme yolu [çerez politikasında](/cookies). Tema tercihin gibi ayarlar tarayıcında yerel olarak saklanır.

## Hakların

KVKK md. 11 uyarınca şunları isteyebilirsin: verilerinin işlenip işlenmediğini öğrenmek, bilgi istemek, işlenme amacını öğrenmek, aktarıldığı kişileri bilmek, eksik veya yanlış verinin düzeltilmesini, silinmesini veya yok edilmesini istemek, bu işlemlerin aktarılan kişilere bildirilmesini istemek, otomatik sistemlerle aleyhine bir sonuç çıkmasına itiraz etmek ve zarara uğradıysan zararın giderilmesini talep etmek.

Bu haklarını kullanmak için:

- **Verilerini indirmek:** Ayarlar → Hesap → "Verilerimi indir".
- **Hesabını silmek:** Ayarlar → Hesap → "Hesabı sil".
- **Diğer talepler:** {{contact}} ile iletişime geç. Başvurular en geç 30 gün içinde yanıtlanır.

Başvurun reddedilir, yanıtı yetersiz bulursan veya süresinde yanıt alamazsan Kişisel Verileri Koruma Kurulu'na şikâyette bulunabilirsin.

## Değişiklikler

Bu metin önemli ölçüde değişirse bir sonraki girişinde yeni metni okuyup kabul etmen istenir.
`,
    en: `# Privacy policy

Last updated: 15 November 2026

This document explains how your personal data is processed when you use Sisoda under the Turkish Personal Data Protection Law No. 6698 (KVKK).

> This English version is a translation of the Turkish text; the Turkish text prevails.

## Data controller

Sisoda is an online service where communities chat by text, voice and video. The data controller is the team that runs Sisoda. Contact: {{contact}}.

## What data we process

- **Account details:** your email address, username, an irreversible hash of your password (the password itself is not stored), your avatar, status and status message.
- **Content:** the messages you send, files you upload, reactions, pins, your friend and block records, and the servers you are a member of.
- **Technical records:** your login sessions, IP address and browser details; these are kept for security and to prevent abuse.
- **Voice and video:** voice and video calls and screen shares are end-to-end encrypted and relayed through Sisoda's media servers, which can't open their content. Sisoda never records calls and doesn't store their content. When a user turns clips on, their own device keeps the last 30 seconds of a voice channel in its memory; if they send a clip to a channel, it is stored like any file they send. You can opt out of other people's clips in Settings → Privacy.

## Why we process it and on what legal basis

- Creating your account, letting you log in, delivering your messages, files and calls, verifying your email address and sending password reset links: establishing and performing the contract needed to provide the service (KVKK art. 5/2-c).
- Session and server request logs (including IP addresses) and security measures: the legitimate interest in preventing abuse and protecting the service (KVKK art. 5/2-f).

Your data is not used for advertising, profiling or sale.

## How long we keep it

- Your account details and content are kept until you delete your account.
- When you delete your account, your email address, password hash, profile, avatar, sessions and uploaded files are deleted. Messages that consist only of files are deleted too. Messages with text stay to keep conversations intact; "Deleted user" is shown as the author instead of your name. You can delete any messages you don't want to remain before deleting your account.
- Server request logs (including IP addresses) are rotated: at most about 30 MB is kept per service and older entries are deleted. Depending on traffic, this covers a few days to a few weeks.
- Expired sessions and used or expired email links (verification, password reset) are deleted within about a week at the latest.
- The record of browsers and apps you logged in from (only a hash of the sisoda_did cookie; no location or IP) is deleted after a year without use. It is kept to warn you about logins from new devices.
- Daily backups are taken against data loss and kept for 7 days; deleted data leaves the backups by the end of that period at the latest.

## Who we share it with

Your data is never sold. If you consent to ad measurement, the limited details listed in the cookie policy (the ad click id, the page visited) are sent to Google; your name, email and messages are not. Two kinds of service providers help run the service: the hosting provider where the servers are located (it stores your data only on Sisoda's behalf) and the email provider that delivers verification and password reset emails (it only receives your email address and the content of the email). Transfers to providers located abroad count as transfers abroad under KVKK art. 9. Data may be shared with the competent authorities when required by law.

Some features use third-party services, only when you use that feature: GIF search sends your search words to KLIPY, and GIFs (including ones sent in chat) load from KLIPY's servers, which see your IP address; watch-together plays videos in YouTube's player, which sees your IP address; if you connect Spotify, Steam, GitHub or Last.fm, your username there and what you listen to or play is read from that service. Link previews in messages are fetched by Sisoda's server, so those sites don't see your IP address.

Your messages and profile are visible to the other users in the servers and conversations you are part of.

## Cookies

Essential cookies keep you logged in. Beyond those, Google's conversion cookies are used only with your explicit consent, to measure sign-ups that come from Google ads; without consent no request reaches Google. Details and how to change your choice are in the [cookie policy](/cookies). Settings such as your theme are stored locally in your browser.

## Your rights

Under KVKK art. 11 you can ask to: learn whether your data is processed, request information about it, learn the purpose of processing, know who it is transferred to, have incomplete or incorrect data corrected, deleted or destroyed, have these actions notified to the parties it was transferred to, object to an outcome against you produced by automated systems, and claim compensation if you suffered damage.

To use these rights:

- **Download your data:** Settings → Account → "Download my data".
- **Delete your account:** Settings → Account → "Delete account".
- **Other requests:** contact {{contact}}. Requests are answered within 30 days at the latest.

If your request is rejected, you find the answer insufficient, or you get no answer in time, you can file a complaint with the Personal Data Protection Board (KVKK Kurulu).

## Changes

If this document changes significantly, you will be asked to read and accept the new version the next time you log in.
`,
  },
  terms: {
    tr: `# Kullanım şartları

Son güncelleme: 15 Kasım 2026

Bu şartlar, Sisoda'yı kullanırken uyman gereken kuralları anlatır. Hesap açarak bu şartları kabul etmiş olursun.

## Hizmet

Sisoda, toplulukların yazılı, sesli ve görüntülü sohbet ettiği çevrim içi bir hizmettir. Hizmeti Sisoda ekibi sunar ({{contact}}).

## Hesabın

- Kayıt olurken doğru bir e-posta adresi kullan.
- Şifreni kimseyle paylaşma; hesabında yapılan işlemlerden sen sorumlusun.
- Hesabının izinsiz kullanıldığını düşünürsen şifreni değiştir ve Sisoda ekibine haber ver.

## Kabul edilebilir kullanım

Bu kuralların ayrıntısı [Topluluk İlkeleri](/guidelines)'ndedir. Bot veya uygulama yazıyorsan [Geliştirici politikası](/developers/policy) da geçerlidir. Şunları yapma:

- Yasalara aykırı içerik paylaşmak veya suça teşvik etmek.
- Başkalarını taciz etmek, tehdit etmek, nefret söylemi yaymak.
- Başkalarının kişisel verilerini izinsiz paylaşmak.
- Telif hakkıyla korunan içeriği izinsiz paylaşmak.
- İstenmeyen toplu mesaj (spam) göndermek, sahte hesap açmak.
- Zararlı yazılım yaymak, hizmeti aksatmaya veya başkalarının hesaplarına erişmeye çalışmak.

## İçeriğin

Gönderdiğin mesajlardan ve dosyalardan sen sorumlusun. İçeriğinin hakları sende kalır; hizmetin çalışması için bu içeriği saklama ve konuşmadaki diğer kişilere gösterme izni vermiş olursun.

## Moderasyon

Sunucu sahipleri ve yöneticileri, kendi sunucularında kurallara aykırı içeriği silebilir ve üyeleri çıkarabilir. Sisoda ekibi bu şartlara aykırı içeriği kaldırabilir.

Sakıncalı içeriğe ve taciz eden kullanıcılara hiçbir şekilde tolerans gösterilmez. Her mesajda ve profilde "Şikayet et" seçeneği vardır; şikayetler en geç 24 saat içinde incelenir, kurallara aykırı içerik kaldırılır ve içeriği gönderen kişinin hesabı kapatılır. İstemediğin kişileri engelleyebilirsin; engellediğin kişi sana mesaj gönderemez. Şikayetlerin kime gittiği ve itiraz yolu [Topluluk İlkeleri](/guidelines)'nde anlatılır.

## Hesabın kapatılması

Hesabını istediğin zaman Ayarlar → Hesap → "Hesabı sil" ile kapatabilirsin. Sisoda ekibi bu şartları ciddi biçimde veya tekrar tekrar ihlal eden hesapları askıya alabilir veya silebilir.

## Garanti yok

Hizmet "olduğu gibi" sunulur. Kesintisiz çalışacağı, verilerin hiç kaybolmayacağı garanti edilmez; önemli içeriklerini ayrıca saklamanı öneririz. Yasaların izin verdiği ölçüde, hizmetin kullanımından doğan dolaylı zararlardan Sisoda ekibi sorumlu tutulamaz.

## Değişiklikler

Bu şartlar önemli ölçüde değişirse bir sonraki girişinde yeni metni okuyup kabul etmen istenir.
`,
    en: `# Terms of use

Last updated: 15 November 2026

These terms describe the rules you need to follow while using Sisoda. By creating an account you accept these terms.

> This English version is a translation of the Turkish text; the Turkish text prevails.

## The service

Sisoda is an online service where communities chat by text, voice and video. The service is provided by the Sisoda team ({{contact}}).

## Your account

- Use a real email address when you sign up.
- Don't share your password with anyone; you are responsible for what is done with your account.
- If you think your account was used without your permission, change your password and let the Sisoda team know.

## Acceptable use

These rules are spelled out in the [Community Guidelines](/guidelines). If you build a bot or an app, the [Developer Policy](/developers/policy) applies too. Don't:

- Share illegal content or encourage crime.
- Harass or threaten others, or spread hate speech.
- Share other people's personal data without their permission.
- Share copyrighted content without permission.
- Send unsolicited bulk messages (spam) or create fake accounts.
- Spread malware, try to disrupt the service, or try to access other people's accounts.

## Your content

You are responsible for the messages and files you send. You keep the rights to your content; you give the service permission to store it and show it to the other people in the conversation so it can work.

## Moderation

Server owners and admins can delete content that breaks the rules on their own servers and remove members. The Sisoda team can remove content that breaks these terms.

There is no tolerance for objectionable content or abusive users. Every message and profile has a "Report" option; reports are reviewed within 24 hours, content that breaks the rules is removed and the account that posted it is closed. You can block people you don't want to hear from; a blocked person can't message you. Who handles reports and how to appeal is described in the [Community Guidelines](/guidelines).

## Closing your account

You can close your account at any time from Settings → Account → "Delete account". The Sisoda team can suspend or delete accounts that seriously or repeatedly break these terms.

## No warranty

The service is provided "as is". It is not guaranteed to run without interruption or that data will never be lost; we recommend keeping your own copies of important content. To the extent the law allows, the Sisoda team cannot be held liable for indirect damages arising from use of the service.

## Changes

If these terms change significantly, you will be asked to read and accept the new version the next time you log in.
`,
  },
  cookies: {
    tr: `# Çerez politikası

Son güncelleme: 7 Kasım 2026

Bu metin, Sisoda'nın tarayıcında hangi çerezleri ve benzeri kayıtları kullandığını, ne işe yaradıklarını ve tercihini nasıl değiştirebileceğini anlatır. Kişisel verilerin genel olarak nasıl işlendiği [gizlilik politikasında](/privacy) yazar.

## Zorunlu çerezler ve yerel kayıtlar

Bunlar hizmetin çalışması için gereklidir; onay gerektirmez ve kapatılamaz.

| Ad | Ne işe yarar | Süre | Taraf |
| --- | --- | --- | --- |
| sisoda_at | Oturumunu açık tutar | 15 dakika | Birinci taraf |
| sisoda_rt | Oturumunu yeniler | 30 gün | Birinci taraf |
| sisoda_did | Bu tarayıcıyı tanır; yeni bir cihazdan giriş yapılınca seni e-postayla uyarmak için | 400 gün | Birinci taraf |
| sisoda-consent (yerel kayıt) | Çerez tercihini hatırlar | 1 yıl | Birinci taraf |

Tema, dil ve ses ayarların gibi tercihler de yalnızca tarayıcında yerel olarak saklanır ve kimseyle paylaşılmaz.

## Reklam ölçümü çerezleri (isteğe bağlı)

Yalnızca çerez panelinde "Kabul et" dersen ya da tercihlerde reklam ölçümünü açarsan kullanılır. Onay vermezsen Google'ın etiketi hiç yüklenmez ve Google'a hiçbir istek gitmez.

| Ad | Ne işe yarar | Süre | Taraf |
| --- | --- | --- | --- |
| _gcl_au, _gcl_aw | Bir Google reklamına tıklayıp kayıt olduğunu ölçer (dönüşüm ölçümü) | 90 gün | Üçüncü taraf: Google |

Bu çerezlerle Google'a reklam tıklamasının kimliği, ziyaret edilen sayfa ve tarayıcı bilgileri iletilir. Adın, e-posta adresin veya mesajların iletilmez. Google sunucuları yurt dışında olduğundan bu aktarım KVKK md. 9 kapsamında açık rızana dayanır. Google'ın verileri nasıl kullandığı: [policies.google.com/technologies/partner-sites](https://policies.google.com/technologies/partner-sites).

## Tercihini değiştirme

Ana sayfanın ve giriş ekranının altındaki "Çerez tercihleri" bağlantısından onayını istediğin zaman geri alabilir ya da yeniden verebilirsin. Onayı geri aldığında reklam çerezleri silinir. Tarayıcının ayarlarından da çerezleri silebilirsin.

Soruların için: {{contact}}
`,
    en: `# Cookie policy

Last updated: 7 November 2026

This page explains which cookies and similar records Sisoda uses in your browser, what they are for and how to change your choice. How personal data is processed in general is described in the [privacy policy](/privacy).

## Essential cookies and local records

These are needed for the service to work; they don't require consent and can't be turned off.

| Name | Purpose | Lifetime | Party |
| --- | --- | --- | --- |
| sisoda_at | Keeps you logged in | 15 minutes | First party |
| sisoda_rt | Renews your session | 30 days | First party |
| sisoda_did | Recognizes this browser, so a login from a new device can be emailed to you | 400 days | First party |
| sisoda-consent (local record) | Remembers your cookie choice | 1 year | First party |

Preferences such as your theme, language and voice settings are also stored only locally in your browser and are not shared.

## Ad measurement cookies (optional)

Used only if you choose "Accept" in the cookie panel or turn ad measurement on in the preferences. Without your consent Google's tag is never loaded and no request reaches Google.

| Name | Purpose | Lifetime | Party |
| --- | --- | --- | --- |
| _gcl_au, _gcl_aw | Measures whether you signed up after clicking a Google ad (conversion measurement) | 90 days | Third party: Google |

With these cookies Google receives the ad click id, the page visited and browser details. Your name, email address and messages are not sent. Google's servers are abroad, so this transfer relies on your explicit consent under KVKK art. 9. How Google uses the data: [policies.google.com/technologies/partner-sites](https://policies.google.com/technologies/partner-sites).

## Changing your choice

Use the "Cookie preferences" link at the bottom of the home page and the sign-in screen to withdraw or give consent at any time. Withdrawing deletes the ad cookies. You can also delete cookies in your browser settings.

Questions: {{contact}}
`,
  },
  support: {
    tr: `# Destek

Son güncelleme: 25 Kasım 2026

Sisoda'yla ilgili bir sorunun, sorun ya da önerin varsa bize {{contact}} adresinden yaz. E-postalara genellikle bir gün içinde dönüyoruz.

## Sık sorulanlar

**Bir sunucuya nasıl katılırım?** Sunucudaki birinden davet bağlantısı iste ve bağlantıyı aç. Bağlantıyı açamıyorsan sunucu listesindeki "Sunucu ekle" düğmesine bas ve bağlantıyı katılma alanına yapıştır.

**Kendi sunucumu nasıl kurarım?** Sunucu listesindeki "Sunucu ekle" düğmesine bas ve bir başlangıç seçerek sunucunu oluştur. Arkadaşlarını davet etmek için sunucu menüsünden bir davet bağlantısı oluştur.

**Sesli sohbete nasıl katılırım?** Kanal listesindeki bir ses kanalına dokun. Mikrofonu kapatmak, kamerayı açmak veya ekranını paylaşmak için alttaki düğmeleri kullan. Bas-konuş ve gürültü engelleme Ayarlar > Ses ve görüntü sayfasında.

**Açık temaya nasıl geçerim?** Ayarlar > Görünüm sayfasından tema seçebilir, yazı boyutunu ve mesaj yoğunluğunu değiştirebilirsin.

**Hesabıma giremiyorum.** Giriş ekranındaki "Şifremi unuttum" bağlantısıyla e-postana sıfırlama bağlantısı gönderebilirsin. İki adımlı doğrulama kodlarına erişemiyorsan yedek kodlarından birini kullan; onlar da yoksa kayıtlı e-posta adresinden bize yaz.

**Birini ya da bir mesajı şikayet etmek istiyorum.** Mesajın veya profilin menüsündeki "Şikayet et" seçeneğini kullan. Şikayetler en geç 24 saat içinde incelenir. Acil bir durumda {{contact}} adresine de yazabilirsin.

**Birinin bana yazmasını istemiyorum.** Profilindeki menüden onu engelle. Engellediğin kişi sana mesaj gönderemez ve arkadaşlık isteği atamaz.

**Hesabımı silmek istiyorum.** Ayarlar > Hesap sayfasındaki "Hesabı sil" bölümünü kullan. Sahibi olduğun sunucuları önce silmen ya da başkasına devretmen gerekir. Verilerinin bir kopyasını da aynı sayfadan indirebilirsin.

**Bildirim gelmiyor.** Ayarlar > Bildirimler sayfasında bildirimlerin açık olduğunu ve sunucuyu ya da kanalı susturmadığını kontrol et.

Gizlilik politikası ve kullanım şartları için sayfanın altındaki bağlantılara bakabilirsin.
`,
    en: `# Support

Last updated: 25 November 2026

If you have a problem, a question or a suggestion about Sisoda, write to us at {{contact}}. We usually reply within a day.

## Common questions

**How do I join a server?** Ask someone in the server for an invite link and open it. If the link doesn't open, press "Add a server" in the server list and paste the link where it asks for an invite.

**How do I start my own server?** Press "Add a server" in the server list and pick a starting point to create your server. To bring your friends in, create an invite link from the server menu.

**How do I join a voice chat?** Tap a voice channel in the channel list. Use the buttons at the bottom to mute, turn on your camera or share your screen. Push-to-talk and noise suppression are under Settings > Voice and video.

**How do I switch to a light theme?** On Settings > Appearance you can pick a theme and change the text size and message density.

**I can't sign in.** Use "Forgot password" on the sign-in screen to get a reset link by email. If you can't reach your two-step codes, use one of your backup codes; if you don't have those either, write to us from the email address on the account.

**I want to report someone or a message.** Use "Report" in the message or profile menu. Reports are reviewed within 24 hours. In an emergency you can also write to {{contact}}.

**I don't want someone to message me.** Block them from the menu on their profile. A blocked person can't message you or send you a friend request.

**I want to delete my account.** Use "Delete account" on the Settings > Account page. Servers you own have to be deleted or handed over to someone else first. You can download a copy of your data on the same page.

**I don't get notifications.** In Settings > Notifications, check that notifications are on and that the server or channel isn't muted.

The privacy policy and terms of use are linked at the bottom of the page.
`,
  },
  guidelines: {
    tr: `# Topluluk İlkeleri

Son güncelleme: 15 Kasım 2026

Sisoda, birbirini tanıyan insanların sohbet ettiği bir yer. Bu ilkeler her yerde geçerlidir: sunucularda, DM'lerde, ses ve görüntü kanallarında, profillerde ve botlarda. [Kullanım şartlarının](/terms) bir parçasıdır; sunucuların kendi kuralları bunlara ek olarak geçerlidir.

## Birbirine saygı

- **Taciz:** Birini sürekli rahatsız etme, istemediğini söyledikten sonra yazmaya devam etme, birine karşı toplu saldırı düzenleme. Bir sunucuyu kalabalıkla basıp sohbeti kullanılamaz hale getirmek de tacizdir.
- **Nefret söylemi:** İnsanları ırkı, etnik kökeni, dini, cinsiyeti, cinsel yönelimi, engelliliği veya benzeri bir özelliği yüzünden aşağılama, insanlıktan çıkarma veya onlara karşı şiddete çağırma.
- **Şiddet tehdidi:** Bir kişiye veya gruba zarar vermekle tehdit etme, gerçek bir saldırıyı övme, terör örgütlerinin propagandasını yapma. Şaka diye yazılmış olsa da ciddi bir tehdit gibi okunuyorsa tehdit sayılır.

## Cinsel içerik ve çocuklar

Bu konuda hiçbir tolerans yoktur.

- 18 yaşından küçükleri içeren veya onları cinselleştiren her türlü içerik yasaktır; çizim, yapay zekâyla üretilmiş görüntü ve kurgu da buna dahildir.
- Bir çocukla cinsel amaçlı yakınlık kurmaya çalışmak, ondan görüntü istemek veya onu buluşmaya ikna etmek yasaktır.
- Bu tür içerik kaldırılır, hesap uyarısız kapatılır ve durum yetkili makamlara bildirilir.
- Birinin rızası olmadan çekilmiş veya paylaşılmış mahrem görüntüleri paylaşmak, paylaşmakla tehdit etmek de yasaktır.

## Yaş sınırlı içerik

- Sisoda'yı kullanmak için en az 13 yaşında olmalısın.
- Yetişkin içerik ve çok kanlı veya rahatsız edici görüntüler yalnızca **yaş sınırlı** olarak işaretlenmiş kanallarda paylaşılabilir. 18 yaşından küçükler bu kanallara giremez.
- Profil resmi, afiş, sunucu ikonu, emoji ve çıkartma gibi herkesin gördüğü yerlerde yetişkin içerik olmaz.
- Yaş sınırını aşmaya yardım etmek veya küçükleri bu kanallara almak yasaktır.

## Kendine zarar verme

Zor bir dönemden geçtiğini anlatmak ve destek istemek her zaman serbesttir. Kendine zarar vermeyi veya intiharı özendirmek, yöntem paylaşmak ya da birini buna teşvik etmek yasaktır.

Sen veya tanıdığın biri tehlikedeyse beklemeden **112**'yi ara. **ALO 183** Sosyal Destek Hattı da her gün 24 saat ücretsiz destek verir. Birinin kendine zarar vereceğinden endişeleniyorsan mesajını şikayet et; Sisoda ekibi durumu öncelikle inceler.

## Spam ve dolandırıcılık

- İstenmeyen toplu mesaj, reklam veya davet bağlantısı göndermek, aynı şeyi defalarca yazmak.
- Sahte hesaplar açmak, beğeni veya üye sayısını şişirmek.
- Şifre veya oturum çalmaya yönelik sahte bağlantılar, sahte çekilişler, para veya hesap dolandırıcılığı.
- Zararlı yazılım, virüslü dosya veya başkasının hesabını ele geçirmeye yarayan araç paylaşmak.

## Gizlilik ve kişisel bilgiler

- Birinin adresini, telefon numarasını, kimlik bilgilerini, okulunu, iş yerini veya gerçek adını izni olmadan paylaşma.
- Özel konuşmaları, ekran görüntülerini veya kayıtları birini utandırmak ya da ona zarar vermek için yayma.
- Birinin kim olduğunu ortaya çıkarmak için bilgi toplama veya başkalarını buna çağırma.

## Başkası gibi davranmak

Başka bir kişi, Sisoda ekibi, bir sunucunun moderatörü veya bir bot gibi davranarak insanları yanıltma. Açıkça parodi olduğu belli olan hesaplar serbesttir.

## Yasa dışı içerik

Türkiye yasalarına aykırı her şey yasaktır. Örneğin uyuşturucu, silah veya çalıntı veri satmak ya da satın almaya aracılık etmek, yasa dışı bahis ve kumar, başkasının telif hakkıyla korunan eserini izinsiz paylaşmak, sistemlere izinsiz girmeyi öğretmek veya bunun için araç dağıtmak.

## Şikayet ve yaptırımlar

Kurallara aykırı bir mesaj, profil veya sunucu görürsen menüsündeki **Şikayet et** seçeneğini kullan. Şikayet edilen kişi kimin şikayet ettiğini görmez.

- Bir sunucudaki mesaj ve üye şikayetleri o sunucunun moderatörlerine gider. DM'lerdeki, sunucusuz ve çocuk güvenliğiyle ilgili şikayetler doğrudan Sisoda ekibine gider.
- Şikayetler en geç 24 saat içinde incelenir.
- Sunucu moderatörleri kendi sunucularında uyarı verebilir, zaman aşımı uygulayabilir, mesajı silebilir, üyeyi atabilir veya yasaklayabilir.
- Sisoda ekibi kurallara aykırı içeriği kaldırır ve [kullanım şartlarında](/terms) yazdığı gibi gönderen hesabı kapatır. Kural ihlali yapan sunucular da silinebilir.
- Kapatılan bir hesabın yerine yeni hesap açmak yasaktır; yeni hesap da kapatılır.
- Bilerek yanlış şikayet göndermek veya şikayet butonunu birini taciz etmek için kullanmak da bir ihlaldir.

## İtiraz

Sisoda ekibinin bir kararının yanlış olduğunu düşünüyorsan hesabının e-posta adresinden {{contact}} adresine yaz. Hangi kararın söz konusu olduğunu ve neden yanlış olduğunu düşündüğünü anlat; ekip kararı yeniden inceler ve sana e-postayla döner. Bir sunucudan atılma veya yasaklanma o sunucunun kararıdır; önce o sunucunun yöneticilerine yaz.
`,
    en: `# Community Guidelines

Last updated: 15 November 2026

Sisoda is a place for people who know each other to chat. These guidelines apply everywhere: in servers, DMs, voice and video channels, profiles and bots. They are part of the [terms of use](/terms); a server's own rules apply on top of them.

> This English version is a translation of the Turkish text; the Turkish text prevails.

## Respect each other

- **Harassment:** Don't keep bothering someone, keep messaging them after they've asked you to stop, or organize a pile-on against someone. Flooding a server with people to make the chat unusable is harassment too.
- **Hate speech:** Don't demean or dehumanize people, or call for violence against them, because of their race, ethnicity, religion, gender, sexual orientation, disability or a similar trait.
- **Violent threats:** Don't threaten to hurt a person or group, praise a real attack, or spread propaganda for terrorist organizations. If something reads like a serious threat, it counts as one even if it was meant as a joke.

## Sexual content and minors

There is zero tolerance here.

- Any content that involves or sexualizes anyone under 18 is forbidden, including drawings, AI-generated images and fiction.
- Trying to build a sexual relationship with a child, asking a child for images, or talking a child into meeting is forbidden.
- Such content is removed, the account is closed without warning, and the case is reported to the authorities.
- Sharing intimate images that were taken or shared without the person's consent, or threatening to share them, is also forbidden.

## Age-restricted content

- You have to be at least 13 to use Sisoda.
- Adult content and very gory or disturbing images may only be posted in channels marked **age-restricted**. People under 18 can't enter these channels.
- Places everyone sees, such as avatars, banners, server icons, emoji and stickers, carry no adult content.
- Don't help anyone get around the age limit or bring minors into these channels.

## Self-harm

Talking about a hard time and asking for support is always fine. Encouraging or glorifying self-harm or suicide, sharing methods, or pushing someone towards it is forbidden.

If you or someone you know is in danger, call **112** right away. The **ALO 183** social support line also helps free of charge, 24 hours a day. If you're worried someone might hurt themselves, report their message; the Sisoda team looks at it first.

## Spam and scams

- Sending unwanted bulk messages, ads or invite links, or posting the same thing over and over.
- Creating fake accounts or inflating reactions or member counts.
- Fake links that steal passwords or sessions, fake giveaways, and money or account scams.
- Sharing malware, infected files or tools for taking over other people's accounts.

## Privacy and personal information

- Don't share someone's address, phone number, ID details, school, workplace or real name without their permission.
- Don't spread private conversations, screenshots or recordings to embarrass or harm someone.
- Don't dig up information to expose who someone is, or call on others to do it.

## Impersonation

Don't mislead people by pretending to be another person, the Sisoda team, a server's moderator or a bot. Accounts that are clearly parody are fine.

## Illegal content

Anything that breaks Turkish law is forbidden. For example: selling drugs, weapons or stolen data or brokering such sales, illegal betting and gambling, sharing someone else's copyrighted work without permission, and teaching or handing out tools for breaking into systems.

## Reports and enforcement

If you see a message, profile or server that breaks the rules, use **Report** in its menu. The reported person can't see who reported them.

- Message and member reports in a server go to that server's moderators. Reports from DMs, reports without a server and child safety reports go straight to the Sisoda team.
- Reports are reviewed within 24 hours.
- Server moderators can warn, time out, delete messages, kick or ban members in their own server.
- The Sisoda team removes content that breaks the rules and, as the [terms of use](/terms) say, closes the account that posted it. Servers that break the rules can be deleted too.
- Creating a new account to replace a closed one is forbidden; the new account is closed as well.
- Knowingly filing false reports, or using the report button to harass someone, is a violation too.

## Appeals

If you think a decision by the Sisoda team was wrong, write to {{contact}} from your account's email address. Say which decision it is and why you think it was wrong; the team reviews it again and replies by email. Being kicked or banned from a server is that server's decision; write to its admins first.
`,
  },
  'developers-policy': {
    tr: `# Geliştirici politikası ve şartları

Son güncelleme: 15 Kasım 2026

Bu metin Sisoda'nın API'sini, gerçek zamanlı bağlantısını, botları, OAuth2 uygulamalarını ve webhook'ları kullanan herkes için geçerlidir. Bir uygulama oluşturarak veya bir anahtar kullanarak bunları, [kullanım şartlarına](/terms) ve [Topluluk İlkeleri](/guidelines)'ne ek olarak kabul etmiş olursun. Teknik ayrıntılar [geliştirici belgelerindedir](/developers/docs).

## API ve botlar

- Yalnızca belgelerde anlatılan API'yi kullan. Normal bir kullanıcı hesabını program ile yönetmek (kendi oturumunla bot çalıştırmak) yasaktır; otomasyon için bot hesabı aç.
- Botun ne yaptığını açıklamasında dürüstçe yaz. Bot yalnızca eklendiği sunucuda ve kendisine verilen izinler içinde çalışmalı.
- Bot, onu ekleyen sunucunun ve kullanıcıların ayarlarına uymalı: engellemeleri, yavaş modu ve izinleri aşmaya çalışmamalı.

## Anahtarlar gizlidir

- Bot anahtarları, OAuth2 istemci gizli anahtarları, OAuth2 erişim anahtarları ve webhook adresleri şifre gibidir. Kimseyle paylaşma, kodun içine yazma, herkese açık bir depoya koyma; ortam değişkeninde tut.
- Bir anahtarın sızdığını düşünürsen hemen yenile. Anahtarınla yapılan her şeyden sen sorumlusun.

## Hız sınırları

- Hız sınırlarına uy. \`429\` yanıtı gelince \`Retry-After\` süresi kadar bekle; SDK bunu kendisi yapar.
- Sınırları birden çok hesap, bot veya IP adresi kullanarak aşmaya çalışma.

## Kullanıcı verileri

- Yalnızca botunun çalışması için gereken veriyi topla ve sakla. Neyi neden sakladığını botunun açıklamasında veya bir gizlilik notunda yaz.
- Verileri satma, kiralama, başkasına verme; reklam veya profil çıkarma için kullanma.
- Bir kullanıcı isterse onunla ilgili verileri sil. Botun bir sunucudan çıkarılırsa o sunucuya ait verileri 30 gün içinde sil.
- Mesajları, üye listelerini veya profilleri toplu olarak kopyalama. Kullanıcıları sunucular arasında izleyip onlar hakkında profil oluşturma. Sisoda içeriğini yapay zekâ modeli eğitmek için kullanma.
- Sakladığın verileri koru. Bir sızıntı olursa Sisoda ekibine {{contact}} adresinden hemen haber ver.

## Kötüye kullanım

- Spam gönderme: istenmeyen DM'ler, toplu davetler, aynı mesajı çok sayıda kanala yazmak yasaktır.
- Sahte etkileşim üretme, kullanıcıları kendiliğinden sunuculara ekleme.
- Sisoda, Sisoda ekibi veya başka bir bot gibi görünme. Botunun adı, resmi veya mesajları onun resmi bir Sisoda hizmeti olduğunu düşündürmemeli.
- Hizmeti aksatmaya, başkalarının hesaplarına erişmeye veya güvenlik açığı aramak için saldırmaya çalışma. Bir açık bulursan {{contact}} adresine bildir.

## Botlar da Topluluk İlkeleri'ne uyar

Botunun gönderdiği her şeyden, kullanıcılardan aktardığı içerik dahil, sen sorumlusun. Bot [Topluluk İlkeleri](/guidelines)'ne aykırı içerik üretmemeli veya yaymamalı; yetişkin içerik yalnızca yaş sınırlı kanallarda olabilir.

## Sisoda ekibinin hakları

Bu kurallara aykırı davranan veya hizmete ya da kullanıcılara zarar verme riski taşıyan bir uygulamanın anahtarları önceden haber verilmeden geçersiz kılınabilir, uygulama kapatılabilir, bot sunuculardan çıkarılabilir, webhook'lar silinebilir. Gerekirse sana hesabının e-posta adresinden ulaşılır.

## Garanti yok, API değişebilir

API ücretsizdir ve "olduğu gibi" sunulur. Kesintisiz çalışacağı garanti edilmez. Uç noktalar, olaylar ve sınırlar değişebilir veya kaldırılabilir; uyumu bozan değişiklikler mümkün olduğunca önceden belgelerde duyurulur. Yasaların izin verdiği ölçüde, API'nin kullanımından doğan zararlardan Sisoda ekibi sorumlu tutulamaz.

## Değişiklikler

Bu metin değişince üstteki tarih güncellenir ve önceki sürüm [politikalar sayfasında](/policies) saklanır. Değişiklikten sonra API'yi kullanmaya devam etmen yeni metni kabul ettiğin anlamına gelir.
`,
    en: `# Developer Policy and Terms

Last updated: 15 November 2026

This document applies to everyone who uses Sisoda's API, realtime connection, bots, OAuth2 apps and webhooks. By creating an app or using a token you accept it, in addition to the [terms of use](/terms) and the [Community Guidelines](/guidelines). The technical details are in the [developer docs](/developers/docs).

> This English version is a translation of the Turkish text; the Turkish text prevails.

## The API and bots

- Use only the API described in the docs. Running a normal user account from a program (a bot on your own session) is forbidden; create a bot account for automation.
- Describe honestly what your bot does. A bot should only work in the servers it was added to and within the permissions it was given.
- A bot follows the settings of the server and users who added it: it doesn't try to get around blocks, slow mode or permissions.

## Tokens are secret

- Bot tokens, OAuth2 client secrets, OAuth2 access tokens and webhook URLs are like passwords. Don't share them, don't write them into your code, don't put them in a public repository; keep them in environment variables.
- If you think a token leaked, regenerate it right away. You are responsible for everything done with your token.

## Rate limits

- Respect the rate limits. When you get a \`429\`, wait for the \`Retry-After\` time; the SDK does this for you.
- Don't try to get around the limits by using several accounts, bots or IP addresses.

## Users' data

- Collect and keep only the data your bot needs to work. Say what you keep and why in your bot's description or a privacy note.
- Don't sell, rent or hand over the data, and don't use it for advertising or profiling.
- Delete a user's data when they ask. If your bot is removed from a server, delete that server's data within 30 days.
- Don't copy messages, member lists or profiles in bulk. Don't track users across servers or build profiles about them. Don't use Sisoda content to train AI models.
- Protect the data you keep. If there is a leak, tell the Sisoda team at {{contact}} right away.

## Abuse

- Don't send spam: unwanted DMs, mass invites and posting the same message in many channels are forbidden.
- Don't fake engagement or add users to servers on their behalf.
- Don't pose as Sisoda, the Sisoda team or another bot. Your bot's name, picture and messages shouldn't suggest it is an official Sisoda service.
- Don't try to disrupt the service, access other people's accounts, or attack it to look for security holes. If you find one, report it to {{contact}}.

## Bots follow the Community Guidelines

You are responsible for everything your bot posts, including content it relays from users. A bot must not create or spread content that breaks the [Community Guidelines](/guidelines); adult content belongs only in age-restricted channels.

## What the Sisoda team can do

If an app breaks these rules or risks harming the service or its users, its tokens can be revoked without notice, the app can be disabled, the bot removed from servers and its webhooks deleted. You'll be contacted at your account's email address if needed.

## No warranty, the API can change

The API is free and provided "as is". It is not guaranteed to run without interruption. Endpoints, events and limits can change or be removed; breaking changes are announced in the docs ahead of time where possible. To the extent the law allows, the Sisoda team cannot be held liable for damages arising from use of the API.

## Changes

When this document changes, the date at the top is updated and the previous version is kept on the [policies page](/policies). Using the API after a change means you accept the new text.
`,
  },
  licenses: {
    tr: `# Lisanslar

Son güncelleme: 15 Kasım 2026

Sisoda'da kullanılan bazı içerikler başkalarına aittir ve aşağıdaki lisanslarla kullanılır.

- Arayüz sesleri: Google'ın Material Design ürün sesleri, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Emojiler ve çıkartmalar: Google'ın hareketli Noto emojileri, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Kelime Ligi'nin kelime listesi: [Zemberek-NLP](https://github.com/ahmetaa/zemberek-nlp) sözlüğü, [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0).
`,
    en: `# Licenses

Last updated: 15 November 2026

Some content used in Sisoda belongs to others and is used under the licenses below.

- Interface sounds: Google's Material Design product sounds, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Emoji and stickers: Google's animated Noto emoji, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Word League's word list: the [Zemberek-NLP](https://github.com/ahmetaa/zemberek-nlp) dictionary, [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0).
`,
  },
};

export type LegalDocument = keyof typeof legalDocuments;

// Superseded versions, newest first; when a document changes, its old text moves here under the date it took effect.
export const legalArchive: Partial<Record<LegalDocument, { date: string; tr: string; en: string }[]>> = {};


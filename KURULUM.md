# Sisoda'yı bir Linux sunucuya kurma

Bu rehber Sisoda'yı kendi alan adınla, HTTPS ile bir Linux VPS'e (ör. Ubuntu 24.04) kurmayı adım adım anlatır.

## 1. Gerekenler

- Bir VPS: küçük bir topluluk için 2 işlemci çekirdeği ve 4 GB bellek yeterli. Çok kişi aynı anda görüntülü konuşacaksa daha fazlası iyi olur.
- Bir alan adı (ör. `sohbet.ornek.com`).
- Gönderen e-posta için bir SMTP hesabı (e-posta doğrulama ve "şifremi unuttum" için). Yoksa bu özellikler kapalı kalır.

## 2. Alan adını sunucuya yönlendir

Alan adı sağlayıcının panelinde, kullanacağın ad için sunucunun IP adresine bir **A kaydı** ekle (IPv6 varsa bir de AAAA kaydı). Değişikliğin yayılması birkaç dakika ile birkaç saat sürebilir. Kontrol etmek için:

```bash
ping sohbet.ornek.com
```

## 3. Docker'ı kur

Sunucuya SSH ile bağlan ve Docker'ın resmi kurulum betiğini çalıştır:

```bash
curl -fsSL https://get.docker.com | sh
```

## 4. Portları aç

Sunucunun (ve varsa bulut sağlayıcının) güvenlik duvarında şu portlar açık olmalı:

| Port | Ne için |
|---|---|
| 22/tcp | SSH (zaten açık olmalı) |
| 80/tcp | HTTPS sertifikası alınması ve yönlendirme |
| 443/tcp | Site (HTTPS) |
| 443/udp | Site (HTTP/3, daha hızlı bağlantı) |
| 7881/tcp | Ses ve görüntü (UDP'nin engellendiği ağlar için) |
| 7882/udp | Ses ve görüntü |
| 3478/udp | TURN (kısıtlı ağlardaki kullanıcılar için) |
| 5349/tcp | TURN, TLS ile (en kısıtlı ağlar için) |
| 30000-30099/udp | TURN aktarma portları |

Ubuntu'da `ufw` kullanıyorsan:

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw allow 7881/tcp
sudo ufw allow 7882/udp
sudo ufw allow 3478/udp
sudo ufw allow 5349/tcp
sudo ufw allow 30000:30099/udp
sudo ufw enable
```

Not: Docker, yayınladığı portları `ufw` kurallarından bağımsız olarak açar. Sisoda yalnızca yukarıdaki portları yayınlar; veritabanı, Redis ve dosya deposu dışarıya kapalıdır. E-posta test kutusu (Mailpit) yalnızca sunucunun kendisinden erişilebilir.

## 5. Kodu indir

Repo özel olduğu için sunucunun GitHub'a erişmesi gerekir. En kolayı GitHub CLI ile giriş yapmak:

```bash
sudo apt install -y gh git
gh auth login
gh repo clone reloading01/sisoda
cd sisoda
```

## 6. Ayarları yaz

```bash
cp .env.example .env
nano .env
```

Doldurman gerekenler:

- `SISODA_DOMAIN=sohbet.ornek.com`
- `CONTACT_EMAIL=`: gizlilik politikasında görünecek iletişim adresin (KVKK için gerekli).
- `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `LIVEKIT_API_SECRET`: her biri için `openssl rand -hex 32` çıktısını kullan. `LIVEKIT_API_KEY` kısa bir ad olabilir (ör. `sisoda`).
- E-posta: ya bir sağlayıcının SMTP bilgilerini (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (465 portu için `true`), `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) gir ya da aşağıdaki "E-posta" bölümündeki kendi gönderim sunucusunu kullan.
- Ses için:
  - `LIVEKIT_USE_EXTERNAL_IP=true` (LiveKit sunucunun genel IP'sini kendisi bulur)
  - `LIVEKIT_TURN_DOMAIN=sohbet.ornek.com`
  - `LIVEKIT_TURN_CERT_DIR=acme-v02.api.letsencrypt.org-directory/sohbet.ornek.com`
- İstersen `KLIPY_APP_KEY` (GIF araması, ücretsiz anahtar: https://partner.klipy.com).
- İstersen hesap bağlantıları: `SPOTIFY_CLIENT_ID` ve `SPOTIFY_CLIENT_SECRET` (Spotify bağlantısı ve "Dinliyor" durumu), `GITHUB_CLIENT_ID` ve `GITHUB_CLIENT_SECRET` (GitHub bağlantısı). Steam anahtar istemez. Uygulamaların geri dönüş adresi `https://ALAN_ADIN/app/settings/connections/callback/spotify` (GitHub için sonu `github`). Boş bırakılan çiftin düğmesi görünmez. Spotify'ın geliştirme modundaki uygulamayı en fazla 5 kişi kullanabilir.
- İstersen `LASTFM_API_KEY` (Last.fm bağlantısı; herkes için "Dinliyor", kişi sınırı yok). Ücretsiz anahtar almak için:
  1. https://www.last.fm adresinde bir hesap aç ya da giriş yap.
  2. https://www.last.fm/api/account/create sayfasını aç. Contact email (e-postan), Application name (ör. `Sisoda`) ve Application description (ör. "Profilde dinlenen şarkıyı gösterir") alanlarını doldur. Callback URL ve Application homepage boş kalabilir. Gönder.
  3. Çıkan sayfadaki **API key** değerini `.env` dosyasına `LASTFM_API_KEY=...` olarak yaz. "Shared secret" gerekmez, kimseyle paylaşma.
  4. `docker compose up -d api` ile API'yi yeniden başlat. Ayarlar → Bağlantılar'da "Last.fm" düğmesi görünür.

  Last.fm'in kullanım şartları verileri yalnızca ticari olmayan kullanıma izin verir; Sisoda'dan para kazanmaya başlarsan Last.fm ile ayrıca anlaşma gerekir.
- İstersen uygulama kapalıyken gelen bildirimler (Web Push; telefonda ana ekrana eklenmiş Sisoda dahil). Anahtar çiftini bir kez üret:

  ```bash
  docker run --rm node:24-bookworm-slim npx -y web-push@3.6.7 generate-vapid-keys
  ```

  Çıkan `Public Key` değerini `VAPID_PUBLIC_KEY`'e, `Private Key` değerini `VAPID_PRIVATE_KEY`'e yaz; `VAPID_SUBJECT=mailto:senin@adresin.com` yap. Boş bırakırsan bu özellik kapalı kalır. Anahtarları sonradan değiştirirsen kullanıcıların bildirimi kendi cihazlarında yeniden açması gerekir. iPhone ve iPad'de bildirimler yalnızca Sisoda Safari'den "Ana Ekrana Ekle" ile eklenip oradan açıldığında çalışır (iOS 16.4 ve sonrası).
- İki adımlı doğrulama için `TOTP_ENCRYPTION_KEY` (`openssl rand -hex 32`). Bir kez belirledikten sonra değiştirme: 2FA'sı açık hesaplar giriş yapamaz ve API başlamaz.

`LIVEKIT_NODE_IP` ve port ayarlarını olduğu gibi bırak.

## 7. Başlat

```bash
docker compose up -d --build
```

İlk açılışta Caddy alan adın için Let's Encrypt sertifikası alır (bir iki dakika sürebilir). Ses servisi (LiveKit) TURN için bu sertifikayı bekler ve bu sırada kaydında "TURN sertifikası bekleniyor" yazar; sertifika gelince kendiliğinden başlar. Durumu görmek için:

```bash
docker compose ps
```

Tüm servisler `Up` (ve sağlık kontrolü olanlar `healthy`) olmalı.

Sertifika farklı bir klasöre (ör. ZeroSSL) düştüyse LiveKit "TURN sertifikası bekleniyor" diye beklemeye devam eder. Klasörü görmek için:

```bash
docker compose exec web ls /data/caddy/certificates
```

Çıkan klasör adını `LIVEKIT_TURN_CERT_DIR` içine yaz (`<klasör>/sohbet.ornek.com`) ve `docker compose up -d` çalıştır.

## 8. İlk yönetici hesabı

```bash
docker compose logs api | grep "kurulum kodu"
```

Siteyi aç, "Kayıt ol" de ve bu kurulum kodunu gir. Bu hesap kurulumun yöneticisi olur. Diğer kişileri Ayarlar → Kayıt kodları'ndan oluşturduğun linkle davet edersin.

## 9. Düzenli bakım

**Sertifika yenileme ve ses servisi:** Caddy sertifikayı kendisi yeniler, ama LiveKit sertifikayı yalnızca açılışta okur. Haftada bir ses servisini yeniden başlatan bir zamanlanmış görev ekle (sertifika süreleri kısalıyor; haftalık yeniden başlatma birkaç saniyelik bir ses kesintisi demektir, gece saatine koy):

```bash
crontab -e
```

ve şu satırı ekle (yolu kendi klasörüne göre düzelt):

```
0 4 * * 1 cd /root/sisoda && docker compose restart livekit
```

**Yedekler:** isteğe bağlıdır ve varsayılan olarak kapalıdır. Açmak için `.env`'deki `COMPOSE_PROFILES`'a `backup` ekle (ör. `COMPOSE_PROFILES=mail,backup`) ve `docker compose up -d` çalıştır. Açıkken `backup` servisi her gün `BACKUP_HOUR` saatinde (UTC, 0-23) veritabanını ve yüklenen dosyaları `backups/` klasörüne alır ve son `BACKUP_KEEP_DAYS` günü saklar. Son başarılı yedeğin zamanı `backups/last-ok` dosyasında yazar; yedek alınamazsa `docker compose logs backup` içinde "Yedek ALINAMADI" görünür ve eski yedekler silinmez. Yedeklerin sunucu çökerse de kaybolmaması için bu klasörü düzenli olarak başka bir yere kopyala (ör. kendi bilgisayarına `rsync` veya `scp` ile).

Elle yedek almak:

```bash
docker compose exec backup /bin/sh /backup.sh now
```

**Geri yükleme:**

1. Uygulamayı durdur: `docker compose stop api web`
2. Veritabanını geri yükle:
   ```bash
   docker compose exec -T postgres pg_restore -U sisoda -d sisoda --clean --if-exists < backups/db-TARIH.dump
   ```
3. Dosyaları geri yükle:
   ```bash
   docker compose stop seaweedfs
   docker run --rm -v sisoda_seaweedfs_data:/files -v "$PWD/backups:/backups" alpine sh -c "rm -rf /files/* && tar -xzf /backups/files-TARIH.tar.gz -C /files"
   docker compose up -d
   ```
   Yedek, çok yoğun dosya yüklemesi sırasında alındıysa dosya deposunun dizin bilgisi eksik kalabilir; o durumda bir önceki günün dosya yedeğini dene.

**Güncelleme:**

```bash
git pull
docker compose up -d --build
```

Veritabanı değişiklikleri (migration'lar) API açılırken kendiliğinden uygulanır. Güncellemeden önce elle bir yedek almak iyi bir alışkanlıktır.

**Kayıtlar (log):** her servisin kaydı en fazla 30 MB tutulur. Bir sorun olursa:

```bash
docker compose logs --tail 100 api
```

## E-posta (kendi gönderim sunucusu)

Sisoda doğrulama, şifre sıfırlama ve etkinlik hatırlatma e-postalarını ücretsiz olarak kendi sunucundan gönderebilir. Gelen e-posta kabul edilmez, sadece gönderilir.

1. Sunucunun 25 numaralı portunun dışarıya açık olduğunu kontrol et: `timeout 8 bash -c "</dev/tcp/142.251.127.26/25" && echo açık`.
2. DNS'te `mail.ornek.com` için sunucunun IP'sine bir A kaydı aç ("DNS only").
3. Sunucu sağlayıcının panelinde IP'nin ters DNS (PTR) kaydını `mail.ornek.com` yap.
4. `.env`'e şunları yaz:
   ```
   COMPOSE_PROFILES=mail
   MAIL_DOMAIN=ornek.com
   MAIL_HOSTNAME=mail.ornek.com
   SMTP_HOST=mail
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_FROM="Sisoda <no-reply@ornek.com>"
   ```
   ve `docker compose up -d` çalıştır.
5. DKIM anahtarını oku: `docker compose exec mail cat /var/lib/rspamd/dkim/ornek.com.mail.txt`. Tırnak içindeki parçaları birleştirip DNS'e `mail._domainkey` adında bir TXT kaydı olarak ekle (`v=DKIM1; k=rsa; p=...`). Anahtar `mail_dkim` biriminde saklanır, yeniden başlatınca değişmez.
6. DNS'e iki TXT kaydı daha ekle: alan adının kendisine `v=spf1 ip4:SUNUCU_IP -all`, `_dmarc` adına `v=DMARC1; p=quarantine`.
7. Bir Gmail adresine şifre sıfırlama e-postası gönder; Gmail'de "Orijinali göster" ile SPF, DKIM ve DMARC'ın `PASS` olduğunu kontrol et.

Yeni bir IP'den gelen e-postalar ilk günlerde spam klasörüne düşebilir; alıcılar "Spam değil" dedikçe düzelir.

## Başka bir Caddy'nin arkasında

Sunucuda 80 ve 443 portlarını zaten başka bir Caddy kullanıyorsa (ör. aynı sunucuda başka bir site varsa), Sisoda kendi portlarını açmaz. HTTPS'i o Caddy yapar ve istekleri Sisoda'ya iletir; ses servisi de onun aldığı sertifikayı kullanır.

1. `.env` dosyasına ekle (ağ ve birim adlarını `docker network ls` ve `docker volume ls` ile bul):
   ```
   COMPOSE_FILE=docker-compose.yml:deploy/compose.proxied.yml
   EDGE_NETWORK=diger-proje_default
   EDGE_CADDY_DATA_VOLUME=diger-proje_caddy_data
   ```
2. Öndeki Caddy'nin Caddyfile'ına şu bloğu ekle, sonra kesintisiz yeniden yükle:
   ```
   sohbet.ornek.com {
   	# Ses bağlantısının kontrol hattı doğrudan LiveKit'e gider; web güncellenirken görüşmeler kopmaz.
   	handle_path /livekit/* {
   		reverse_proxy sisoda-livekit:7880
   	}
   	handle {
   		reverse_proxy sisoda-web:80
   	}
   }
   ```
   ```bash
   docker exec <caddy-kapsayıcısı> caddy reload --config /etc/caddy/Caddyfile
   ```
3. `docker compose up -d --build`. Ses servisi, öndeki Caddy sertifikayı alana kadar "TURN sertifikası bekleniyor" der.
4. Öndeki Caddy'nin dosyası başka bir proje tarafından yeniden yazılıp Sisoda bloğu silinirse site kapanır. Bloğu ayrı bir dosyaya koyup (ör. `/etc/sisoda/edge-site.caddy`, ilk satırı `sohbet.ornek.com {`) `.env`'e eklersen otomatik dağıtım 2 dakikada bir kontrol eder, blok yoksa geri ekleyip Caddy'yi yeniden yükler:
   ```
   EDGE_CADDYFILE=/opt/diger-proje/Caddyfile
   EDGE_SITE_FILE=/etc/sisoda/edge-site.caddy
   EDGE_CADDY_CONTAINER=<caddy-kapsayıcısı>
   ```

## Otomatik dağıtım

Sunucu her 2 dakikada bir GitHub'daki `main` dalına bakar. Yeni bir commit varsa (yedek servisi açıksa önce yedek alır) kodu günceller ve `docker compose up -d --build` çalıştırır. Derleme başarısız olursa site eski sürümde çalışmaya devam eder ve bir sonraki turda yeniden denenir. Kurulumu (repo `/opt/sisoda` altında olmalı):

```bash
cp /opt/sisoda/deploy/sisoda-deploy.service /opt/sisoda/deploy/sisoda-deploy.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now sisoda-deploy.timer
```

Son dağıtımları görmek için:

```bash
journalctl -u sisoda-deploy --since today
```

Sunucu repoyu yalnızca okuma yetkisi olan bir "deploy key" ile çeker; GitHub'da repo → Settings → Deploy keys altında görünür.

## Sorun giderme

- **Site açılmıyor:** DNS kaydı sunucuyu gösteriyor mu, 80 ve 443 portları açık mı? `docker compose logs web` sertifika hatasını gösterir.
- **Bazı kişilerin sesi gelmiyor:** 7881/tcp, 7882/udp, 3478/udp, 5349/tcp ve 30000-30099/udp portlarının açık olduğunu, `LIVEKIT_USE_EXTERNAL_IP=true` olduğunu ve `docker compose logs livekit` içinde "Starting TURN server" satırını kontrol et.
- **E-postalar gitmiyor:** `docker compose logs api | grep -i mail` hatayı gösterir. SMTP bilgilerini, 465 portu için `SMTP_SECURE=true` ayarını ve sağlayıcının gönderen adresini (SPF/DKIM) kontrol et.

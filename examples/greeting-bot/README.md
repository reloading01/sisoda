# Selamlaşma botu

Kanalda biri "sa" (veya "s.a.", "selamün aleyküm" gibi) yazınca o mesaja "as" diye yanıt verir. Botların mesajlarına yanıt vermez.

## Çalıştırma

Geliştirici Portalı'nda (`/developers`) bir uygulama oluştur, anahtarını kopyala ve **Yükleme** sekmesindeki bağlantıyla botu sunucuna ekle (Kanalı görüntüle ve Mesaj gönder izinleri yeter), sonra:

```bash
npm install
SISODA_URL=https://sohbet.ornek.com SISODA_BOT_TOKEN=<anahtar> npm start
```

## Sunucuda Docker ile sürekli çalıştırma

Anahtarı yalnızca root'un okuyabildiği bir dosyaya yaz:

```bash
mkdir -p /opt/sisoda-bots && cd /opt/sisoda-bots
printf 'SISODA_URL=https://sohbet.ornek.com\nSISODA_BOT_TOKEN=<anahtar>\n' > selam.env
chmod 600 selam.env
```

Derle ve başlat (sunucu yeniden başlasa da kendiliğinden açılır):

```bash
docker build -t sisoda-greeting-bot /opt/sisoda/examples/greeting-bot
docker run -d --name selam-bot --restart unless-stopped --env-file /opt/sisoda-bots/selam.env sisoda-greeting-bot
```

Kayıtları görmek için `docker logs selam-bot`. Anahtarı yenilersen `selam.env` dosyasını güncelleyip `docker restart selam-bot` çalıştır.

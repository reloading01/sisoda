# Oyun botu

Slash komutlarıyla kanalda mini oyunlar oynatır. Puanlar sunucu başına tutulur ve bot yeniden başlayınca sıfırlanır. Bot açılırken komutlarını kendisi kaydeder; mesaj kutusuna `/` yazınca listelenirler.

| Komut | Ne yapar |
|---|---|
| `/tahmin` | 1-100 arası bir sayı tutar; `/tahmin sayı:42` ile tahmin edilir, bilen 1 puan alır |
| `/adamasmaca` | Futbolla ilgili bir kelime; `/adamasmaca tahmin:a` ile harf ya da kelimenin tamamı yazılır, 6 hata hakkı, bilen 2 puan alır |
| `/tkm` | Düğmelerle taş-kağıt-makas; düğmeye yalnızca komutu yazan basabilir, kazanırsa 1 puan |
| `/zar` | Zar atar; `yüz` seçeneğiyle 6, 20 ya da 100 yüzlü |
| `/skor` | Sunucunun puan tablosu (embed) |
| `/bitir` | Kanaldaki oyunu bitirir |

Bir kanalda aynı anda tek oyun oynanır; 3 dakika kimse oynamazsa oyun kendiliğinden biter. Hatalı kullanımlarda bot yalnızca komutu yazana görünen bir mesajla yanıt verir.

## Nasıl çalışıyor

- Açılışta `PUT /api/bots/@me/commands` ile komut listesini kaydeder ve `PATCH /api/users/me` ile özel durumunu "Oyun için / yaz" yapar.
- Socket.IO'dan gelen `interaction:create` olaylarına 3 saniye içinde `POST /api/interactions/<id>/<token>/callback` ile yanıt verir: yeni mesaj (`message`), yalnızca kişiye görünen mesaj (`ephemeral: true`) ya da düğmeye basılınca düğmenin mesajını değiştirme (`update`).
- `/tkm` düğmelerinin `customId` değeri oyuncunun kimliğini taşır; başkası basarsa ona geçici bir uyarı gider.

## Çalıştırma

Kurulum ve Docker ile sürekli çalıştırma `examples/greeting-bot/README.md` ile aynı; görüntü adı `sisoda-game-bot`, klasör `examples/game-bot`. Bot ek izin istemez; Kanalı görüntüle ve Mesaj gönder yeter.

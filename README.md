# CREEP VoiceGuard

Discord ses kanali icin voice guard botu:

- `1364705606191022204` ses kanalinda sabit kalir, koparsa tekrar baglanir.
- Konusan kullanicilarin ses seviyesini izler.
- `ADMIN_ROLE_IDS` icindeki roller ve Discord `Administrator` yetkisi otomatik mute'tan muaftir.
- Slash komutlarini sadece Discord `Administrator` yetkisi olanlar kullanabilir.
- Admin olmayan biri belirlenen esigin ustunde surekli konusursa server mute atar.
- Hedef kanala giris/cikis, mute/deaf degisimleri ve guard olaylarini log kanalina bildirir.
- Son 10 dakikayi RAM'de dongu kayit tamponu olarak tutar.
- Yetkili komutuyla son tamponu WAV dosyasina aktarir.
- Komut aciklamalarinda ve bot cevaplarinda `by VakoranV` imzasi bulunur.

> Ses kaydi mahremiyet ve yerel hukuk acisindan hassastir. Bu botu kullanirken sunucudaki kisilere kayit ozelliginin acik oldugunu net sekilde bildirin ve gerekli riza/kurallari uygulayin.

## Kurulum

1. Node.js `22.12.0` veya daha yeni bir surum kur.

2. Paketleri kur:

```powershell
npm install
```

3. `.env.example` dosyasini `.env` olarak kopyala ve doldur:

```powershell
Copy-Item .env.example .env
```

4. Discord Developer Portal'da bot icin sunucuya su izinleri ver:

- View Channels
- Connect
- Speak
- Use Voice Activity
- Mute Members
- Send Messages
- Embed Links
- Attach Files

Bu bot icin Developer Portal > Bot altinda `Server Members Intent`, `Message Content Intent` veya `Presence Intent` acman gerekmez. Bot davet linkinde scope olarak `bot` ve `applications.commands`, izin olarak `Administrator` yeterlidir.

Guncel ses altyapisi `@discordjs/voice 0.19.x` hattini kullanir ve Discord'un DAVE sifreli ses kanallari icin gereken kutuphaneleri otomatik kurar.

5. Botu baslat:

```powershell
npm start
```

VDS'e atmak ve botu otomatik acilacak hale getirmek icin [VDS-KURULUM.md](./VDS-KURULUM.md) dosyasindaki PM2 adimlarini takip et.

## Slash Komutlari

Bot acilinca sunucuda `/koruma` ve `/yardim` komutlarini otomatik kaydeder.

- `/koruma durum` guard durumunu ve anlik ses seviyelerini gosterir.
- `/koruma baglan` botu hedef ses kanalina tekrar baglar.
- `/koruma ses-yenile` ses dinleme altyapisini yeniden baslatir.
- `/koruma son10-kaydet dakika:10` son kayit tamponunu `recordings/` icine WAV olarak kaydeder.
- `/koruma kayit aktif:true/false` kayit tamponunu acar veya kapatir.
- `/koruma ses-esigi deger:0.18` yuksek ses esigini degistirir.
- `/koruma susturma-ac kullanici:@kullanici` server mute'u kaldirir.
- `/koruma yardim` veya `/yardim` komut listesini gosterir.

## Ses Esigi Ayari

Baslangic icin `LOUD_RMS_THRESHOLD=0.18` iyi bir degerdir.

- Cok cabuk mute atarsa `0.22` veya `0.30` dene.
- Bagiranlari kaciriyorsa `0.12` veya `0.15` dene.
- `LOUD_DURATION_MS=2500`, ses esiginin kac milisaniye boyunca asilmasi gerektigini belirler.

## Klasorler

- `data/settings.json`: Komutlarla degisen ayarlar.
- `logs/audit-log.jsonl`: Guard olaylarinin yerel log kaydi.
- `recordings/*.wav`: Admin komutuyla kaydedilen son ses tamponlari.

## Kayit Bos Cikarsa

Guncel surum bos/sessiz WAV uretmez; gercek ses yakalanmadiysa komutta hata verir.

Kontrol icin:

```text
/koruma durum
```

Burada `Gelen PCM`, `Gercek ses` ve `Son ses` alanlarina bak.

- `Gelen PCM` 0 ise bot ses paketlerini alamiyor demektir. Botun kanalda self-deaf olmadigindan ve ses kanalini duyabildiginden emin ol.
- `Dinlenen kisi` 0 ise bot hedef odadaki kullanicilere audio subscription acamamistir; botu `/koruma baglan` ile tekrar baglat veya PM2 restart at.
- `Oda ses state` 0 ise bot hedef odada kullanici gormuyordur; botun dogru ses odasinda oldugunu ve kullanicilarin gercekten o odada bulundugunu kontrol et.
- `Gelen PCM` artiyor ama `Gercek ses` 0 ise kanalda gercek ses yoktur veya herkes cok kisik/sessizdir.
- `Gercek ses` artiyorsa `/koruma son10-kaydet dakika:10` dosyayi sesli cikarmalidir.

VDS'te guncelleme yaptiktan sonra:

```powershell
npm install
pm2 restart creep-voiceguard
pm2 logs creep-voiceguard
```

Bot ses odasindan atilirsa, baska odaya tasinirsa veya Discord voice baglantisi timeout yerse hedef odaya otomatik geri doner. `ABORT_ERR` artik beklenen voice timeout olarak yakalanir ve bot kapanmadan tekrar baglanmayi dener.

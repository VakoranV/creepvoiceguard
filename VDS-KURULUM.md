# VDS Kurulum Rehberi

Bu rehber CREEP VoiceGuard botunu VDS'e atmak ve otomatik acilacak hale getirmek icindir.

## 1. VDS'e Atmadan Once

Lokal klasorde bunlar olsun:

- `src/`
- `package.json`
- `package-lock.json`
- `.env.example`
- `ecosystem.config.cjs`
- `README.md`

`node_modules/` klasorunu VDS'e atmana gerek yok. VDS'te `npm install` ile tekrar kurulacak.

`.env` dosyasini token icerdigi icin herkese atma. VDS'te kendin olusturman daha guvenli.

## 2. Windows VDS Kurulumu

Windows VDS'e Uzak Masaustu ile gir.

Node.js `22.12.0` veya daha yeni bir surum kur:

1. https://nodejs.org adresinden LTS surumunu indir.
2. Kurulumda `Add to PATH` secili kalsin.
3. PowerShell ac ve kontrol et:

```powershell
node -v
npm -v
```

Bot klasorunu VDS'e kopyala. Ornek hedef:

```text
C:\bots\creep-voiceguard
```

PowerShell'i bu klasorde ac:

```powershell
cd C:\bots\creep-voiceguard
npm install
Copy-Item .env.example .env
notepad .env
```

`.env` icinde en az sunlari doldur:

```env
DISCORD_TOKEN=BOT_TOKENIN
GUILD_ID=SUNUCU_ID
VOICE_CHANNEL_ID=1364705606191022204
LOG_CHANNEL_ID=LOG_KANALI_ID
ADMIN_ROLE_IDS=YONETICI_ROL_ID
```

Once elle test et:

```powershell
npm start
```

Bot Discord'da aktif olduysa terminali `CTRL + C` ile kapat.

PM2 kur:

```powershell
npm install -g pm2 pm2-windows-startup
pm2-startup install
```

Botu PM2 ile baslat:

```powershell
pm2 start ecosystem.config.cjs
pm2 save
pm2 status
```

Loglari gormek icin:

```powershell
pm2 logs creep-voiceguard
```

VDS yeniden baslayinca PM2 kayitli botu otomatik acmaya calisir.

## 3. Linux Ubuntu VDS Kurulumu

SSH ile VDS'e gir:

```bash
ssh root@SUNUCU_IP
```

Node.js `22.12.0` veya daha yeni bir surum kur:

```bash
curl -fsSL https://deb.nodesource.com/setup_lts.x | bash -
apt install -y nodejs
node -v
npm -v
```

Botu `/opt` altina koy:

```bash
mkdir -p /opt/creep-voiceguard
cd /opt/creep-voiceguard
```

Dosyalari WinSCP, FileZilla veya `scp` ile bu klasore yukle.

Paketleri kur ve `.env` olustur:

```bash
npm install
cp .env.example .env
nano .env
```

`.env` icinde en az sunlari doldur:

```env
DISCORD_TOKEN=BOT_TOKENIN
GUILD_ID=SUNUCU_ID
VOICE_CHANNEL_ID=1364705606191022204
LOG_CHANNEL_ID=LOG_KANALI_ID
ADMIN_ROLE_IDS=YONETICI_ROL_ID
```

Once elle test et:

```bash
npm start
```

Bot aktif olduysa `CTRL + C` ile kapat.

PM2 kur ve botu baslat:

```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

`pm2 startup` sana bir komut yazdiracak. Onu kopyalayip calistir. Sonra tekrar:

```bash
pm2 save
pm2 status
```

Loglari gormek icin:

```bash
pm2 logs creep-voiceguard
```

## 4. Guncelleme Yapinca

Yeni dosyalari VDS'e at, sonra:

```bash
npm install
pm2 restart creep-voiceguard
pm2 save
```

Windows PowerShell'de de ayni komutlar calisir.

Restarttan sonra logda yeni surumun calistigini kontrol et:

```bash
pm2 logs creep-voiceguard
```

Yeni ses altyapisi geldiyse acilista logda `v1.0.6 | dave-voice-receiver aktif`, `@discordjs/voice 0.19.x` ve `DAVE Libraries` satirlarini gorursun. `/koruma durum` komutunda `Gelen PCM`, `Gercek ses` ve `Son ses` alanlari konusma sirasinda artmalidir. Logda `ABORT_ERR` gorursen bot hedef odadaysa kendi kendine cik-gir yapmamali.

Botu odadan atarsan veya baska odaya tasirsan yine ayni hedef odaya geri doner. Bu davranis icin botun hedef ses kanalinda `Connect`, `Speak` ve kanali gorme izni olmali.

PM2'de eski/yanlis isimli ikinci process varsa temizle:

```bash
pm2 status
pm2 delete creep-vo
pm2 start ecosystem.config.cjs
pm2 save
```

`creep-vo` sadece ornek eski isimdir; `pm2 status` ciktisinda ayni bot iki kere gorunuyorsa eski olani sil.

## 5. Sik Kullanilan Komutlar

```bash
pm2 status
pm2 logs creep-voiceguard
pm2 restart creep-voiceguard
pm2 stop creep-voiceguard
pm2 delete creep-voiceguard
pm2 save
```

## 6. Discord Tarafi

Botun sunucuda su izinleri olmali:

- View Channels
- Connect
- Speak
- Use Voice Activity
- Mute Members
- Send Messages
- Embed Links
- Attach Files

Komutlari sadece Discord `Administrator` yetkisi olanlar kullanabilir.

Bu bot icin Developer Portal > Bot altinda `Server Members Intent`, `Message Content Intent` veya `Presence Intent` acman gerekmez. Bot davet linkinde `bot` ve `applications.commands` scope'lari olsun; izin olarak `Administrator` secmen yeterli.

## 7. Kayit Uyarisi

Bot son 10 dakikayi kayit tamponunda tutar. Sunucuda bu ozelligi herkese acikca bildirmen gerekir.

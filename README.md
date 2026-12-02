# CREEP VoiceGuard

English: Discord voice guard. The bot sits in one voice channel, server-mutes people who stay above a loudness threshold, skips admins, and keeps a short recording buffer in memory. Node.js 22 and Discord.js 14.

Ses kanalı koruması. Bot belirlenen kanalda kalır, koparsa tekrar girer. Eşiğin üstünde uzun süre konuşan, yetkili olmayan kişiyi susturur. Son dakikaları bellekte tutar; yetkili isterse bunu WAV olarak alır.

Kayıt özelliği hassas. Sunucudaki kişilere kaydın açık olduğunu ayrıca söyle.

## Çalıştırma

Node.js 22.12 veya daha yeni bir sürüm gerekir.

```bash
npm install
cp .env.example .env
npm start
```

pm2:

```bash
npm run pm2:start
```

`VOICE_CHANNEL_ID` ve diğer ID'ler `.env` içinden okunur. Örnek dosyada canlı numara yok. Ayrıntılı VDS notu: `VDS-KURULUM.md`.

## Lisans

MIT. Metin `LICENSE` dosyasında.

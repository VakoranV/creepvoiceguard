import { Client, GatewayIntentBits } from 'discord.js';
import { config, getMissingConfig } from './config.js';
import { VoiceGuard } from './VoiceGuard.js';

const missing = getMissingConfig();

if (missing.length > 0) {
  console.error(`Eksik .env ayarlari: ${missing.join(', ')}`);
  console.error('Baslamak icin .env.example dosyasini .env olarak kopyalayip doldur.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates
  ]
});

const guard = new VoiceGuard(client, config);

guard.start().catch((error) => {
  console.error('[fatal]', error);
  process.exit(1);
});

async function shutdown(signal) {
  console.log(`[shutdown] ${signal}`);
  await guard.stop().catch((error) => console.error('[shutdown:error]', error));
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (error) => {
  console.error('[unhandledRejection]', error);
});

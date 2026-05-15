import { Client, GatewayIntentBits } from 'discord.js';
import { generateDependencyReport, version as voiceVersion } from '@discordjs/voice';
import { config, getMissingConfig } from './config.js';
import { VoiceGuard } from './VoiceGuard.js';

assertSupportedNodeVersion();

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

console.log('[build] creep-voiceguard v1.0.6 | dave-voice-receiver aktif');
console.log(`[voice:version] @discordjs/voice ${voiceVersion}`);
console.log(generateDependencyReport());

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
  if (isExpectedAbortError(error)) {
    console.warn(`[voice-timeout] ${normalizeErrorMessage(error)} | PM2 yeniden baslatmadan bot tekrar deneyecek`);
    return;
  }

  console.error('[unhandledRejection]', error);
});

process.on('uncaughtException', (error) => {
  if (isExpectedAbortError(error)) {
    console.warn(`[voice-timeout] ${normalizeErrorMessage(error)} | PM2 yeniden baslatmadan bot tekrar deneyecek`);
    return;
  }

  console.error('[uncaughtException]', error);
  process.exit(1);
});

function normalizeErrorMessage(error) {
  if (!error) return 'bilinmeyen hata';
  const parts = [];
  if (error.code) parts.push(error.code);
  if (error.name && error.name !== error.code) parts.push(error.name);
  if (error.message) parts.push(error.message);
  if (error.cause?.message && error.cause.message !== error.message) parts.push(error.cause.message);
  return parts.join(' | ') || String(error);
}

function isExpectedAbortError(error) {
  if (!error) return false;
  return (
    error.code === 'ABORT_ERR' ||
    error.name === 'AbortError' ||
    error.cause?.name === 'AbortError' ||
    error.cause?.code === 'ABORT_ERR'
  );
}

function assertSupportedNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = major > 22 || (major === 22 && minor >= 12);
  if (supported) return;

  console.error(`Node.js ${process.versions.node} algilandi. Bu surum icin en az Node.js 22.12.0 gerekir.`);
  process.exit(1);
}

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on', 'evet', 'aktif'].includes(String(value).trim().toLowerCase());
}

function parseNumber(value, fallback, { min, max } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  if (Number.isFinite(min) && parsed < min) return min;
  if (Number.isFinite(max) && parsed > max) return max;
  return parsed;
}

function parseList(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = Object.freeze({
  rootDir,
  token: process.env.DISCORD_TOKEN || process.env.BOT_TOKEN || '',
  guildId: process.env.GUILD_ID || '',
  voiceChannelId: process.env.VOICE_CHANNEL_ID || '1364705606191022204',
  logChannelId: process.env.LOG_CHANNEL_ID || '',
  adminRoleIds: parseList(process.env.ADMIN_ROLE_IDS || process.env.ADMIN_ROLE_ID),
  loudRmsThreshold: parseNumber(process.env.LOUD_RMS_THRESHOLD, 0.18, { min: 0.01, max: 1 }),
  loudDurationMs: parseNumber(process.env.LOUD_DURATION_MS, 2500, { min: 250, max: 30000 }),
  loudWarnMs: parseNumber(process.env.LOUD_WARN_MS, 1200, { min: 0, max: 30000 }),
  loudResetRatio: parseNumber(process.env.LOUD_RESET_RATIO, 0.72, { min: 0.1, max: 0.95 }),
  muteCooldownMs: parseNumber(process.env.MUTE_COOLDOWN_MS, 120000, { min: 1000 }),
  voiceJoinTimeoutMs: parseNumber(process.env.VOICE_JOIN_TIMEOUT_MS, 45000, { min: 5000, max: 120000 }),
  voiceDebug: parseBool(process.env.VOICE_DEBUG, true),
  autoUnmuteAfterMs: parseNumber(process.env.AUTO_UNMUTE_AFTER_MS, 0, { min: 0 }),
  recordingEnabled: parseBool(process.env.RECORDING_ENABLED, true),
  maxRecordingMinutes: parseNumber(process.env.MAX_RECORDING_MINUTES, 10, { min: 1, max: 10 }),
  maxDiscordUploadBytes: parseNumber(process.env.MAX_DISCORD_UPLOAD_MB, 24, { min: 1, max: 200 }) * 1024 * 1024,
  dataDir: path.resolve(rootDir, 'data'),
  logsDir: path.resolve(rootDir, 'logs'),
  recordingsDir: path.resolve(rootDir, 'recordings')
});

export function getMissingConfig() {
  const missing = [];
  if (!config.token) missing.push('DISCORD_TOKEN');
  if (!config.guildId) missing.push('GUILD_ID');
  if (!config.voiceChannelId) missing.push('VOICE_CHANNEL_ID');
  return missing;
}

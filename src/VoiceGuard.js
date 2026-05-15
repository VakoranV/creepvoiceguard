import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ActivityType,
  AttachmentBuilder,
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder
} from 'discord.js';
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
  joinVoiceChannel
} from '@discordjs/voice';
import prism from 'prism-media';
import { RollingRecorder } from './RollingRecorder.js';
import { SettingsStore } from './settingsStore.js';

const SIGNATURE = 'by VakoranV';
const PRIMARY_COMMAND = 'koruma';
const HELP_COMMAND = 'yardim';

export class VoiceGuard {
  constructor(client, config) {
    this.client = client;
    this.config = config;
    this.connection = null;
    this.subscriptions = new Map();
    this.activeMuted = new Map();
    this.healthTimer = null;
    this.rejoinTimer = null;
    this.joinInFlight = false;
    this.lastJoinAttemptAt = 0;
    this.stopping = false;
    this.lastSubscriptionRefreshAt = 0;
    this.lastTargetVoiceStateCount = 0;
    this.lastTargetMemberCount = 0;
    this.lastBotVoiceChannelId = null;
    this.lastBotServerDeaf = false;
    this.lastBotSelfDeaf = false;
    this.lastJoinFailure = '';
    this.lastVoiceErrorMessage = '';
    this.lastVoiceErrorAt = 0;
    this.targetVoiceUsers = new Map();
    this.wiredConnections = new WeakSet();
    this.receiverDebug = {
      speakingStarts: 0,
      ssrcCreates: 0,
      ssrcUpdates: 0,
      lastSpeakingAt: 0,
      lastSsrcAt: 0
    };
    this.auditFile = path.join(config.logsDir, 'audit-log.jsonl');
    this.settingsStore = new SettingsStore(path.join(config.dataDir, 'settings.json'), {
      recordingEnabled: config.recordingEnabled,
      loudRmsThreshold: config.loudRmsThreshold
    });
    this.settings = {
      recordingEnabled: config.recordingEnabled,
      loudRmsThreshold: config.loudRmsThreshold
    };
    this.recorder = new RollingRecorder({
      recordingsDir: config.recordingsDir,
      enabled: config.recordingEnabled,
      maxMinutes: config.maxRecordingMinutes
    });
  }

  async start() {
    await Promise.all([
      fs.mkdir(this.config.dataDir, { recursive: true }),
      fs.mkdir(this.config.logsDir, { recursive: true }),
      fs.mkdir(this.config.recordingsDir, { recursive: true })
    ]);

    this.settings = await this.settingsStore.load();
    this.recorder.setEnabled(this.settings.recordingEnabled);
    this.recorder.start();
    this.registerEvents();

    await this.client.login(this.config.token);
  }

  async stop() {
    this.stopping = true;
    this.recorder.stop();
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (this.rejoinTimer) clearTimeout(this.rejoinTimer);
    this.connection?.destroy();
    this.client.destroy();
  }

  registerEvents() {
    this.client.once(Events.ClientReady, (readyClient) => this.onReady(readyClient));
    this.client.on(Events.InteractionCreate, (interaction) => this.handleInteraction(interaction));
    this.client.on(Events.VoiceStateUpdate, (oldState, newState) => this.handleVoiceStateUpdate(oldState, newState));
    this.client.on(Events.Error, (error) => {
      if (isExpectedAbortError(error)) {
        void this.handleRecoverableVoiceTimeout('discord', error);
        return;
      }

      console.error('[discord:error]', error);
      void this.appendAudit('discord_error', { message: error.message, stack: error.stack });
    });
  }

  async onReady(readyClient) {
    console.log(`[ready] ${readyClient.user.tag} aktif.`);
    readyClient.user.setPresence({
      status: 'online',
      activities: [{ type: ActivityType.Watching, name: `Voice Guard | ${SIGNATURE}` }]
    });

    this.startHealthLoop();
    await this.registerSlashCommands();
    await this.safeJoinTargetVoice('startup');

    await this.sendLog({
      type: 'guard_ready',
      title: 'Voice Guard aktif',
      description: [
        `Hedef ses kanali: <#${this.config.voiceChannelId}>`,
        `Baglanti durumu: ${this.connection?.state?.status || 'baglanamadi, tekrar denenecek'}`,
        `Ses esigi: ${this.settings.loudRmsThreshold}`,
        `Son ${this.config.maxRecordingMinutes} dakika kayit tamponu: ${this.settings.recordingEnabled ? 'aktif' : 'kapali'}`,
        'Kayit ozelligi kullanilan sunucuda herkese acikca bildirilmelidir.',
        SIGNATURE
      ].join('\n'),
      color: 0xd6ad60
    });
  }

  async registerSlashCommands() {
    const guild = await this.client.guilds.fetch(this.config.guildId);
    await guild.commands.set(this.buildCommands());
    console.log('[commands] /koruma ve /yardim komutlari guncellendi.');
  }

  buildCommands() {
    return [
      new SlashCommandBuilder()
        .setName(PRIMARY_COMMAND)
        .setDescription(signedDescription('Ses kanali koruma yonetimi'))
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand((subcommand) =>
          subcommand
            .setName('durum')
            .setDescription(signedDescription('Voice Guard durumunu gosterir'))
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('baglan')
            .setDescription(signedDescription('Botu hedef ses kanalina tekrar baglar'))
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('ses-yenile')
            .setDescription(signedDescription('Ses dinleme altyapisini yeniden baslatir'))
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('son10-kaydet')
            .setDescription(signedDescription('Son kayit tamponunu WAV dosyasi olarak kaydeder'))
            .addIntegerOption((option) =>
              option
                .setName('dakika')
                .setDescription(signedDescription('Kaydedilecek dakika'))
                .setMinValue(1)
                .setMaxValue(this.config.maxRecordingMinutes)
                .setRequired(false)
            )
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('kayit')
            .setDescription(signedDescription('Son 10 dakika kayit tamponunu acar veya kapatir'))
            .addBooleanOption((option) =>
              option
                .setName('aktif')
                .setDescription(signedDescription('Kayit tamponu acik mi?'))
                .setRequired(true)
            )
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('ses-esigi')
            .setDescription(signedDescription('Yuksek ses RMS esigini ayarlar'))
            .addNumberOption((option) =>
              option
                .setName('deger')
                .setDescription(signedDescription('0.12 hassas, 0.18 normal, 0.30 daha toleransli'))
                .setMinValue(0.01)
                .setMaxValue(1)
                .setRequired(true)
            )
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName('susturma-ac')
            .setDescription(signedDescription('Bir kullanicinin server mute durumunu kaldirir'))
            .addUserOption((option) =>
              option
                .setName('kullanici')
                .setDescription(signedDescription('Unmute edilecek kullanici'))
                .setRequired(true)
            )
        )
        .addSubcommand((subcommand) =>
          subcommand
            .setName(HELP_COMMAND)
            .setDescription(signedDescription('Komut listesini ve kullanimini gosterir'))
        )
        .toJSON(),
      new SlashCommandBuilder()
        .setName(HELP_COMMAND)
        .setDescription(signedDescription('Voice Guard yardim menusu'))
        .setDMPermission(false)
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .toJSON()
    ];
  }

  async safeJoinTargetVoice(reason = 'manual') {
    try {
      return await this.joinTargetVoice(reason);
    } catch (error) {
      await this.handleJoinFailure(reason, error);
      return null;
    }
  }

  async joinTargetVoice(reason = 'manual') {
    if (this.joinInFlight) {
      return this.connection;
    }

    this.joinInFlight = true;
    this.lastJoinAttemptAt = Date.now();

    try {
      const { guild, channel } = await this.fetchTargetVoiceChannel();
      const existing = getVoiceConnection(guild.id);
      const botVoiceState = guild.voiceStates.cache.get(this.client.user.id);

      if (existing && existing.state.status !== VoiceConnectionStatus.Destroyed) {
        this.connection = existing;
        this.wireConnection(existing);

        if (botVoiceState?.channelId === channel.id) {
          await this.ensureBotCanHear(`reuse-${reason}`);
          await this.refreshVoiceSubscriptions(`reuse-${reason}`);
          return existing;
        }

        existing.destroy();
      }

      this.connection = joinVoiceChannel({
        guildId: guild.id,
        channelId: channel.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: false,
        selfMute: false,
        daveEncryption: true,
        debug: this.config.voiceDebug
      });

      this.wireConnection(this.connection);
      let becameReady = false;
      await entersState(this.connection, VoiceConnectionStatus.Ready, this.config.voiceJoinTimeoutMs)
        .then(() => {
          becameReady = true;
        })
        .catch((error) => {
          this.lastJoinFailure = normalizeErrorMessage(error);
          console.warn(`[voice:join-wait] ${this.lastJoinFailure} | baglanti korunuyor, cik-gir yapilmiyor`);
        });
      await this.ensureBotCanHear('join-ready');
      await this.refreshVoiceSubscriptions(`join-${reason}`);

      if (!becameReady || this.connection.state.status !== VoiceConnectionStatus.Ready) {
        await this.sendLog({
          type: 'voice_join_pending',
          title: 'Ses baglantisi henuz hazir degil',
          description: `Hedef kanal: ${channel.name} (${channel.id})\nSebep: ${reason}\nDurum: ${this.connection.state.status}\nSon hata: ${this.lastJoinFailure || 'yok'}`,
          color: 0xf59e0b
        });
        return this.connection;
      }

      await this.sendLog({
        type: 'voice_joined',
        title: 'Ses kanalina baglandi',
        description: `Hedef kanal: ${channel.name} (${channel.id})\nSebep: ${reason}\nDAVE: ${this.connection.voicePrivacyCode ? 'aktif' : 'pasif'}`,
        color: 0x4ade80
      });

      return this.connection;
    } finally {
      this.joinInFlight = false;
    }
  }

  async handleJoinFailure(reason, error) {
    const message = normalizeErrorMessage(error);
    this.lastJoinFailure = message;
    console.warn(`[voice:join-failed] ${reason}: ${message}`);

    if (await this.isBotInTargetChannel()) {
      await this.refreshVoiceSubscriptions(`join-failed-but-in-channel-${reason}`);
      return;
    }

    if (this.connection?.state?.status === VoiceConnectionStatus.Destroyed) {
      this.connection = null;
    }

    await this.sendLog({
      type: 'voice_join_failed',
      title: 'Ses kanalina baglanamadi',
      description: [
        `Hedef kanal: <#${this.config.voiceChannelId}>`,
        `Sebep: ${reason}`,
        `Hata: ${message}`,
        'Bot 5 saniye sonra tekrar deneyecek.'
      ].join('\n'),
      color: 0xef4444
    }).catch(() => null);

    this.scheduleRejoin(`retry-after-${reason}`);
  }

  wireConnection(connection) {
    if (this.wiredConnections.has(connection)) return;
    this.wiredConnections.add(connection);

    connection.receiver.speaking.on('start', (userId) => {
      this.receiverDebug.speakingStarts += 1;
      this.receiverDebug.lastSpeakingAt = Date.now();
      this.ensureAudioSubscription(userId, 'speaking-start');
    });
    connection.receiver.ssrcMap.on('create', (data) => {
      this.receiverDebug.ssrcCreates += 1;
      this.receiverDebug.lastSsrcAt = Date.now();
      if (data?.userId) this.ensureAudioSubscription(data.userId, 'ssrc-create');
    });
    connection.receiver.ssrcMap.on('update', (_oldData, data) => {
      this.receiverDebug.ssrcUpdates += 1;
      this.receiverDebug.lastSsrcAt = Date.now();
      if (data?.userId) this.ensureAudioSubscription(data.userId, 'ssrc-update');
    });

    connection.on(VoiceConnectionStatus.Ready, () => {
      console.log('[voice] Baglanti hazir.');
      void this.refreshVoiceSubscriptions('connection-ready');
    });
    connection.on('debug', (message) => {
      if (!this.config.voiceDebug) return;
      console.log(`[voice:debug] ${message}`);
    });
    connection.on('stateChange', (oldState, newState) => {
      console.log(`[voice:state] ${oldState.status} -> ${newState.status}`);
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      console.warn('[voice] Baglanti koptu, tekrar baglanma deneniyor.');
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000)
        ]);
      } catch {
        if (this.connection === connection) {
          await this.ensureBotCanHear('disconnect-wait');
          await this.refreshVoiceSubscriptions('disconnect-wait');
        }
        if (!(await this.isBotInTargetChannel())) {
          this.scheduleRejoin('disconnect');
        }
      }
    });

    connection.on(VoiceConnectionStatus.Destroyed, () => {
      this.clearSubscriptions();
      if (this.connection === connection) {
        this.connection = null;
      }
      if (!this.stopping && !this.joinInFlight && !this.lastBotVoiceChannelId) {
        this.scheduleRejoin('connection-destroyed');
      }
    });

    connection.on('error', (error) => {
      if (isExpectedAbortError(error)) {
        void this.handleRecoverableVoiceTimeout('voice', error);
        return;
      }

      if (!this.shouldReportVoiceError(error.message)) {
        return;
      }

      console.error('[voice:error]', error);
      void this.sendLog({
        type: 'voice_error',
        title: 'Ses baglanti hatasi',
        description: error.message,
        color: 0xef4444
      });
    });
  }

  startHealthLoop() {
    if (this.healthTimer) return;
    this.healthTimer = setInterval(() => {
      void this.ensureConnected();
      void this.refreshVoiceSubscriptions('health-loop');
    }, 30000);
    this.healthTimer.unref?.();
  }

  async ensureConnected() {
    if (!this.client.isReady()) return;
    await this.updateBotVoiceSnapshot();

    if (this.lastBotVoiceChannelId === this.config.voiceChannelId) {
      await this.ensureBotCanHear('health-in-target');
      await this.refreshVoiceSubscriptions('health-in-target');
      return;
    }

    const status = this.connection?.state?.status;
    if (status === VoiceConnectionStatus.Ready) return;

    const connectingStillFresh = (
      (status === VoiceConnectionStatus.Connecting || status === VoiceConnectionStatus.Signalling) &&
      Date.now() - this.lastJoinAttemptAt < 45000
    );

    if (this.joinInFlight || connectingStillFresh) return;
    await this.safeJoinTargetVoice('health-check');
  }

  scheduleRejoin(reason) {
    if (this.lastBotVoiceChannelId === this.config.voiceChannelId && !['bot-moved', 'bot-disconnected'].includes(reason)) {
      return;
    }
    if (this.rejoinTimer) return;
    this.rejoinTimer = setTimeout(() => {
      this.rejoinTimer = null;
      void this.safeJoinTargetVoice(reason);
    }, 5000);
    this.rejoinTimer.unref?.();
  }

  async handleRecoverableVoiceTimeout(source, error) {
    const message = normalizeErrorMessage(error);
    const auditType = source === 'discord' ? 'discord_voice_timeout' : 'voice_timeout';
    console.warn(`[${source}:voice-timeout] ${message} | baglanti durumu kontrol ediliyor`);
    await this.appendAudit(auditType, { message });

    if (await this.isBotInTargetChannel()) {
      await this.ensureBotCanHear(`${source}-abort-in-target`);
      await this.refreshVoiceSubscriptions(`${source}-abort-in-target`);
      return;
    }

    this.scheduleRejoin(`${source}-abort-error`);
  }

  async fetchTargetVoiceChannel() {
    const guild = await this.client.guilds.fetch(this.config.guildId);
    const channel = await guild.channels.fetch(this.config.voiceChannelId);
    if (!channel?.isVoiceBased()) {
      throw new Error('VOICE_CHANNEL_ID bir ses kanali degil veya bot kanali goremiyor.');
    }
    return { guild, channel };
  }

  shouldReportVoiceError(message) {
    const now = Date.now();
    const isRepeat = this.lastVoiceErrorMessage === message && now - this.lastVoiceErrorAt < 30000;
    this.lastVoiceErrorMessage = message;
    this.lastVoiceErrorAt = now;
    return !isRepeat;
  }

  async refreshVoiceSubscriptions(reason = 'manual') {
    if (!this.connection || this.connection.state.status !== VoiceConnectionStatus.Ready) return;

    const guild = this.client.guilds.cache.get(this.config.guildId) || await this.client.guilds.fetch(this.config.guildId).catch(() => null);
    if (!guild) return;

    const targetUserIds = new Set();
    for (const [userId, voiceState] of guild.voiceStates.cache.entries()) {
      if (voiceState.channelId === this.config.voiceChannelId && userId !== this.client.user.id) {
        targetUserIds.add(userId);
        this.targetVoiceUsers.set(userId, {
          userId,
          displayName: voiceState.member?.displayName || voiceState.member?.user?.tag || userId,
          lastSeenAt: Date.now(),
          source: 'voice-state-cache'
        });
      }
    }

    const channel = guild.channels.cache.get(this.config.voiceChannelId) || await guild.channels.fetch(this.config.voiceChannelId).catch(() => null);
    if (channel?.members) {
      for (const [userId, member] of channel.members.entries()) {
        if (!member.user.bot && userId !== this.client.user.id) {
          targetUserIds.add(userId);
          this.targetVoiceUsers.set(userId, {
            userId,
            displayName: member.displayName || member.user.tag || userId,
            lastSeenAt: Date.now(),
            source: 'channel-members'
          });
        }
      }
      this.lastTargetMemberCount = channel.members.filter((member) => !member.user.bot).size;
    }

    for (const [userId, user] of this.targetVoiceUsers.entries()) {
      if (Date.now() - user.lastSeenAt < 10 * 60 * 1000) {
        targetUserIds.add(userId);
      }
    }

    this.lastSubscriptionRefreshAt = Date.now();
    this.lastTargetVoiceStateCount = targetUserIds.size;

    for (const userId of targetUserIds) {
      this.ensureAudioSubscription(userId, reason);
    }

    for (const userId of [...this.subscriptions.keys()]) {
      if (!targetUserIds.has(userId)) {
        this.removeAudioSubscription(userId, 'left-target-channel');
      }
    }
  }

  async ensureBotCanHear(reason = 'manual') {
    const guild = this.client.guilds.cache.get(this.config.guildId) || await this.client.guilds.fetch(this.config.guildId).catch(() => null);
    const member = guild?.members.me || await guild?.members.fetchMe().catch(() => null);
    if (!member?.voice) return;

    this.lastBotVoiceChannelId = member.voice.channelId || null;
    this.lastBotServerDeaf = Boolean(member.voice.serverDeaf);
    this.lastBotSelfDeaf = Boolean(member.voice.selfDeaf);

    if (member.voice.serverDeaf) {
      await member.voice.setDeaf(false, `Voice Guard: ses almak icin deaf kaldirildi (${reason})`).catch((error) => {
        console.warn(`[voice:self-deaf] Server deaf kaldirilamadi: ${error.message}`);
      });
    }

    if (member.voice.selfDeaf) {
      console.warn('[voice:self-deaf] Bot self-deaf gorunuyor, hedef odaya yeniden baglanacak.');
      this.scheduleRejoin(`self-deaf-${reason}`);
    }
  }

  ensureAudioSubscription(userId, reason = 'manual') {
    if (!this.connection || userId === this.client.user.id || this.subscriptions.has(userId)) return;
    if (this.connection.state.status !== VoiceConnectionStatus.Ready) return;

    const audioStream = this.connection.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterInactivity,
        duration: 10000
      }
    });
    const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    const state = {
      audioStream,
      decoder,
      userId,
      reason,
      lastRms: 0,
      lastDb: Number.NEGATIVE_INFINITY,
      loudSince: 0,
      warnedAt: 0,
      muteCooldownUntil: 0,
      muteInFlight: false,
      opusPackets: 0,
      pcmChunks: 0,
      pcmBytes: 0,
      peakRms: 0,
      startedAt: Date.now(),
      lastOpusAt: 0,
      lastPcmAt: 0,
      firstPcmLogged: false,
      closing: false
    };

    this.subscriptions.set(userId, state);
    console.log(`[audio:subscribe] ${userId} dinleniyor (${reason})`);
    audioStream.on('data', (packet) => {
      state.opusPackets += 1;
      state.lastOpusAt = Date.now();
      if (state.opusPackets === 1) {
        void this.appendAudit('voice_opus_received', { userId, bytes: packet.length });
      }
    });
    audioStream.pipe(decoder);

    decoder.on('data', (pcm) => {
      state.pcmChunks += 1;
      state.pcmBytes += pcm.length;
      state.lastPcmAt = Date.now();
      this.recorder.pushPcm(userId, pcm);
      this.processVolume(userId, pcm);

      if (!state.firstPcmLogged) {
        state.firstPcmLogged = true;
        void this.appendAudit('voice_pcm_received', {
          userId,
          bytes: pcm.length,
          rms: Number(state.lastRms.toFixed(4))
        });
      }
    });

    const cleanup = (why) => {
      const current = this.subscriptions.get(userId);
      if (current !== state || state.closing) return;
      state.closing = true;
      this.subscriptions.delete(userId);
      audioStream.destroy();
      decoder.destroy();
      console.log(`[audio:unsubscribe] ${userId} dinleme kapandi (${why})`);

      if (!this.stopping && this.isUserInTargetChannel(userId)) {
        setTimeout(() => {
          this.ensureAudioSubscription(userId, `resubscribe-${why}`);
        }, 1500).unref?.();
      }
    };

    state.cleanup = cleanup;

    audioStream.once('end', () => cleanup('stream-end'));
    audioStream.once('close', () => cleanup('stream-close'));
    audioStream.once('error', (error) => {
      console.warn(`[audio:${userId}] ${error.message}`);
      cleanup('stream-error');
    });
    decoder.once('error', (error) => {
      console.warn(`[decoder:${userId}] ${error.message}`);
      cleanup('decoder-error');
    });
  }

  removeAudioSubscription(userId, reason = 'manual') {
    const state = this.subscriptions.get(userId);
    if (!state) return;
    state.closing = true;
    this.subscriptions.delete(userId);
    state.audioStream.destroy();
    state.decoder.destroy();
    console.log(`[audio:unsubscribe] ${userId} dinleme kapandi (${reason})`);
  }

  isUserInTargetChannel(userId) {
    const guild = this.client.guilds.cache.get(this.config.guildId);
    const member = guild?.members.cache.get(userId);
    const voiceState = guild?.voiceStates.cache.get(userId);
    return (
      member?.voice?.channelId === this.config.voiceChannelId ||
      voiceState?.channelId === this.config.voiceChannelId ||
      this.targetVoiceUsers.has(userId)
    );
  }

  async updateBotVoiceSnapshot() {
    const guild = this.client.guilds.cache.get(this.config.guildId) || await this.client.guilds.fetch(this.config.guildId).catch(() => null);
    const voiceState = guild?.voiceStates.cache.get(this.client.user.id);
    const member = guild?.members.me || await guild?.members.fetchMe().catch(() => null);

    this.lastBotVoiceChannelId = voiceState?.channelId || member?.voice?.channelId || null;
    this.lastBotServerDeaf = Boolean(voiceState?.serverDeaf || member?.voice?.serverDeaf);
    this.lastBotSelfDeaf = Boolean(voiceState?.selfDeaf || member?.voice?.selfDeaf);
  }

  async isBotInTargetChannel() {
    await this.updateBotVoiceSnapshot();
    return this.lastBotVoiceChannelId === this.config.voiceChannelId;
  }

  processVolume(userId, pcm) {
    const state = this.subscriptions.get(userId);
    if (!state) return;

    const rms = computeRms(pcm);
    const now = Date.now();
    const threshold = Number(this.settings.loudRmsThreshold) || this.config.loudRmsThreshold;
    state.lastRms = rms;
    state.lastDb = rmsToDbValue(rms);
    state.peakRms = Math.max(state.peakRms, rms);

    if (rms >= threshold) {
      if (!state.loudSince) state.loudSince = now;

      if (this.config.loudWarnMs > 0 && now - state.loudSince >= this.config.loudWarnMs && now - state.warnedAt >= 60000) {
        state.warnedAt = now;
        void this.logLoudWarning(userId, rms, now - state.loudSince);
      }

      if (now - state.loudSince >= this.config.loudDurationMs && now >= state.muteCooldownUntil && !state.muteInFlight) {
        void this.applyLoudMute(userId, rms, state);
      }
      return;
    }

    if (rms < threshold * this.config.loudResetRatio) {
      state.loudSince = 0;
    }
  }

  async logLoudWarning(userId, rms, durationMs) {
    const member = await this.fetchMember(userId).catch(() => null);
    const name = member ? member.displayName : userId;
    await this.sendLog({
      type: 'loud_warning',
      title: 'Yuksek ses uyarisi',
      description: `${name} esik ustunde konusuyor. Sure: ${Math.round(durationMs / 1000)} sn, seviye: ${rms.toFixed(3)} (${formatDb(rms)})`,
      color: 0xf59e0b
    });
  }

  async applyLoudMute(userId, rms, state) {
    state.muteInFlight = true;
    state.muteCooldownUntil = Date.now() + this.config.muteCooldownMs;

    try {
      const member = await this.fetchMember(userId);
      if (!member || member.user.bot || member.voice.channelId !== this.config.voiceChannelId) return;

      if (this.isExemptMember(member)) {
        await this.appendAudit('loud_exempt', {
          userId,
          name: member.displayName,
          rms,
          reason: 'admin_or_exempt_role'
        });
        return;
      }

      if (!member.voice.serverMute) {
        await member.voice.setMute(true, `Voice Guard: yuksek ses (${rms.toFixed(3)} RMS)`);
      }

      this.activeMuted.set(userId, {
        mutedAt: Date.now(),
        rms,
        displayName: member.displayName
      });

      await this.sendLog({
        type: 'auto_mute',
        title: 'Otomatik mute atildi',
        description: `${member.displayName} admin/yetkili rolunde degil ve ses esigini astigi icin server mute atildi.\nSeviye: ${rms.toFixed(3)} (${formatDb(rms)})`,
        color: 0xef4444
      });

      if (this.config.autoUnmuteAfterMs > 0) {
        setTimeout(() => {
          void this.autoUnmute(userId);
        }, this.config.autoUnmuteAfterMs).unref?.();
      }
    } catch (error) {
      await this.sendLog({
        type: 'auto_mute_error',
        title: 'Mute atilamadi',
        description: `Kullanici: ${userId}\nHata: ${error.message}`,
        color: 0xef4444
      });
    } finally {
      state.loudSince = 0;
      state.muteInFlight = false;
    }
  }

  async autoUnmute(userId) {
    const muted = this.activeMuted.get(userId);
    if (!muted) return;

    const member = await this.fetchMember(userId).catch(() => null);
    if (!member?.voice?.channelId || !member.voice.serverMute) {
      this.activeMuted.delete(userId);
      return;
    }

    await member.voice.setMute(false, 'Voice Guard: otomatik unmute');
    this.activeMuted.delete(userId);
    await this.sendLog({
      type: 'auto_unmute',
      title: 'Otomatik unmute',
      description: `${member.displayName} icin mute kaldirildi.`,
      color: 0x4ade80
    });
  }

  async fetchMember(userId) {
    const guild = await this.client.guilds.fetch(this.config.guildId);
    return guild.members.fetch(userId);
  }

  clearSubscriptions() {
    const states = [...this.subscriptions.values()];
    this.subscriptions.clear();
    for (const state of states) {
      state.closing = true;
      state.audioStream.destroy();
      state.decoder.destroy();
    }
  }

  async handleVoiceStateUpdate(oldState, newState) {
    if (newState.guild.id !== this.config.guildId) return;

    if (newState.id === this.client.user.id) {
      this.lastBotVoiceChannelId = newState.channelId || null;
      this.lastBotServerDeaf = Boolean(newState.serverDeaf);
      this.lastBotSelfDeaf = Boolean(newState.selfDeaf);

      if (newState.channelId === this.config.voiceChannelId) {
        if (newState.serverDeaf || newState.selfDeaf) {
          await this.sendLog({
            type: 'bot_deaf_detected',
            title: 'Bot deaf durumunda',
            description: `server deaf: ${formatOnOff(newState.serverDeaf)}, self deaf: ${formatOnOff(newState.selfDeaf)}. Ses almak icin duzeltiliyor.`,
            color: 0xf59e0b
          }).catch(() => null);
          await this.ensureBotCanHear('voice-state-update');
        }
        await this.refreshVoiceSubscriptions('bot-voice-state-update');
      }

      if (newState.channelId && newState.channelId !== this.config.voiceChannelId) {
        await this.sendLog({
          type: 'bot_moved',
          title: 'Bot hedef odadan tasindi',
          description: `Bot <#${newState.channelId}> odasina tasindi. Hedef odaya geri donuyor: <#${this.config.voiceChannelId}>`,
          color: 0xf59e0b
        }).catch(() => null);
        this.scheduleRejoin('bot-moved');
      }
      if (!newState.channelId) {
        await this.sendLog({
          type: 'bot_disconnected',
          title: 'Bot ses odasindan atildi',
          description: `Bot ses kanalindan ayrildi veya atildi. Hedef odaya geri donuyor: <#${this.config.voiceChannelId}>`,
          color: 0xf59e0b
        }).catch(() => null);
        this.scheduleRejoin('bot-disconnected');
      }
      return;
    }

    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;

    const wasInTarget = oldState.channelId === this.config.voiceChannelId;
    const isInTarget = newState.channelId === this.config.voiceChannelId;

    if (!wasInTarget && isInTarget) {
      this.targetVoiceUsers.set(newState.id, {
        userId: newState.id,
        displayName: member.displayName || member.user.tag || newState.id,
        lastSeenAt: Date.now(),
        source: 'voice-state-update'
      });
      this.ensureAudioSubscription(member.id, 'member-joined-target');
      await this.sendLog({
        type: 'member_joined_voice',
        title: 'Ses kanalina giris',
        description: `${member.displayName} hedef ses kanalina girdi.`,
        color: 0x60a5fa
      });
      return;
    }

    if (wasInTarget && !isInTarget) {
      this.targetVoiceUsers.delete(newState.id);
      this.removeAudioSubscription(member.id, 'member-left-target');
      await this.sendLog({
        type: 'member_left_voice',
        title: 'Ses kanalindan cikis',
        description: `${member.displayName} hedef ses kanalindan ayrildi.`,
        color: 0x94a3b8
      });
      return;
    }

    if (!isInTarget) return;

    this.ensureAudioSubscription(member.id, 'voice-state-update');
    if (isInTarget) {
      this.targetVoiceUsers.set(newState.id, {
        userId: newState.id,
        displayName: member.displayName || member.user.tag || newState.id,
        lastSeenAt: Date.now(),
        source: 'voice-state-update'
      });
    }

    const changes = [];
    if (oldState.serverMute !== newState.serverMute) changes.push(`server mute: ${formatOnOff(newState.serverMute)}`);
    if (oldState.serverDeaf !== newState.serverDeaf) changes.push(`server deaf: ${formatOnOff(newState.serverDeaf)}`);
    if (oldState.selfMute !== newState.selfMute) changes.push(`self mute: ${formatOnOff(newState.selfMute)}`);
    if (oldState.selfDeaf !== newState.selfDeaf) changes.push(`self deaf: ${formatOnOff(newState.selfDeaf)}`);

    if (changes.length > 0) {
      await this.sendLog({
        type: 'member_voice_state',
        title: 'Ses durumu degisti',
        description: `${member.displayName}: ${changes.join(', ')}`,
        color: 0xa78bfa
      });
    }
  }

  async handleInteraction(interaction) {
    if (!interaction.isChatInputCommand()) return;
    if (![PRIMARY_COMMAND, HELP_COMMAND].includes(interaction.commandName)) return;

    if (!this.canManageGuard(interaction)) {
      await interaction.reply({
        content: 'Bu komutlari sadece Discord Administrator yetkisi olanlar kullanabilir.',
        flags: MessageFlags.Ephemeral
      });
      return;
    }

    if (interaction.commandName === HELP_COMMAND) {
      await this.replyHelp(interaction);
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    try {
      if (subcommand === 'yardim') {
        await this.replyHelp(interaction);
        return;
      }

      if (subcommand === 'durum') {
        await this.replyStatus(interaction);
        return;
      }

      if (subcommand === 'baglan') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const connection = await this.safeJoinTargetVoice('slash-command');
        await interaction.editReply(
          connection?.state?.status === VoiceConnectionStatus.Ready
            ? 'Bot hedef ses kanalina baglandi.'
            : 'Bot su an baglanamadi, otomatik olarak tekrar deneyecek. Log kanalini kontrol et.'
        );
        return;
      }

      if (subcommand === 'ses-yenile') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        this.clearSubscriptions();
        await this.ensureBotCanHear('slash-ses-yenile');
        await this.refreshVoiceSubscriptions('slash-ses-yenile');
        await interaction.editReply(`Ses dinleme altyapisi yenilendi. Dinlenen kisi: ${this.subscriptions.size}, odadaki ses state: ${this.lastTargetVoiceStateCount}`);
        return;
      }

      if (subcommand === 'son10-kaydet') {
        await this.handleSaveLast10(interaction);
        return;
      }

      if (subcommand === 'kayit') {
        const enabled = interaction.options.getBoolean('aktif', true);
        this.recorder.setEnabled(enabled);
        this.settings = await this.settingsStore.set({ recordingEnabled: enabled });
        await this.sendLog({
          type: 'recording_toggle',
          title: 'Kayit tamponu guncellendi',
          description: `Kayit tamponu: ${enabled ? 'aktif' : 'kapali'}`,
          color: enabled ? 0x4ade80 : 0x94a3b8
        });
        await interaction.reply({ content: `Kayit tamponu ${enabled ? 'acildi' : 'kapatildi'}.`, flags: MessageFlags.Ephemeral });
        return;
      }

      if (subcommand === 'ses-esigi') {
        const value = interaction.options.getNumber('deger', true);
        this.settings = await this.settingsStore.set({ loudRmsThreshold: value });
        await this.sendLog({
          type: 'threshold_changed',
          title: 'Ses esigi degisti',
          description: `Yeni RMS esigi: ${value}`,
          color: 0xd6ad60
        });
        await interaction.reply({ content: `Yuksek ses esigi ${value} olarak ayarlandi.`, flags: MessageFlags.Ephemeral });
        return;
      }

      if (subcommand === 'susturma-ac') {
        await this.handleManualUnmute(interaction);
      }
    } catch (error) {
      console.error('[interaction]', error);
      const message = `Komut calisirken hata olustu: ${error.message}`;
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(message).catch(() => null);
      } else {
        await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
    }
  }

  async replyStatus(interaction) {
    await this.updateBotVoiceSnapshot();
    await this.refreshVoiceSubscriptions('status-command');

    const recorderStats = this.recorder.getStats();
    const daveState = this.connection?.voicePrivacyCode ? 'aktif' : 'pasif';
    const activeLevels = [...this.subscriptions.entries()]
      .sort((a, b) => b[1].lastRms - a[1].lastRms)
      .slice(0, 8)
      .map(([userId, state]) => `<@${userId}> ${state.lastRms.toFixed(3)} (${formatDbValue(state.lastDb)}) | Opus: ${state.opusPackets} | PCM: ${state.pcmChunks}`)
      .join('\n') || 'Anlik konusan kullanici yok.';
    const knownUsers = [...this.targetVoiceUsers.values()]
      .slice(0, 8)
      .map((user) => `<@${user.userId}> (${user.source})`)
      .join('\n') || 'Hedef odada kullanici gorulmedi.';

    const embed = new EmbedBuilder()
      .setColor(0xd6ad60)
      .setTitle('Voice Guard Durumu')
      .addFields(
        { name: 'Ses kanali', value: `<#${this.config.voiceChannelId}>`, inline: true },
        { name: 'Botun bulundugu oda', value: this.lastBotVoiceChannelId ? `<#${this.lastBotVoiceChannelId}>` : 'ses kanalinda gorunmuyor', inline: true },
        { name: 'Baglanti', value: this.connection?.state?.status || 'yok', inline: true },
        { name: 'DAVE', value: daveState, inline: true },
        { name: 'Bot deaf', value: `server: ${formatOnOff(this.lastBotServerDeaf)} | self: ${formatOnOff(this.lastBotSelfDeaf)}`, inline: true },
        { name: 'Esik', value: String(this.settings.loudRmsThreshold), inline: true },
        { name: 'Kayit', value: recorderStats.enabled ? 'aktif' : 'kapali', inline: true },
        { name: 'Tampon', value: `${Math.round(recorderStats.bufferedSeconds / 60)} dk / ${recorderStats.maxMinutes} dk`, inline: true },
        { name: 'Dinlenen kisi', value: `${this.subscriptions.size} kullanici`, inline: true },
        { name: 'Oda ses state', value: `${this.lastTargetVoiceStateCount} kisi`, inline: true },
        { name: 'Kanal member cache', value: `${this.lastTargetMemberCount} kisi`, inline: true },
        { name: 'Mute listesi', value: `${this.activeMuted.size} kullanici`, inline: true },
        { name: 'Gelen PCM', value: `${formatBytes(recorderStats.totalPcmBytes)} / ${recorderStats.totalInputChunks} parca`, inline: true },
        { name: 'Gercek ses', value: `${recorderStats.audioSeconds} sn | peak ${recorderStats.peakRms.toFixed(3)}`, inline: true },
        { name: 'Son ses', value: formatTimestampAgo(recorderStats.lastAudioAt), inline: true },
        { name: 'Son dinleme yenileme', value: formatTimestampAgo(this.lastSubscriptionRefreshAt), inline: true },
        { name: 'Receiver debug', value: `speaking: ${this.receiverDebug.speakingStarts} | ssrc create: ${this.receiverDebug.ssrcCreates} | ssrc update: ${this.receiverDebug.ssrcUpdates}`, inline: false },
        { name: 'Son baglanti hatasi', value: this.lastJoinFailure || 'yok', inline: false },
        { name: 'Hedef odada gorulenler', value: knownUsers.slice(0, 1024), inline: false },
        { name: 'Anlik seviyeler', value: activeLevels.slice(0, 1024), inline: false }
      )
      .setFooter({ text: SIGNATURE })
      .setTimestamp(new Date());

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }

  async replyHelp(interaction) {
    const embed = new EmbedBuilder()
      .setColor(0xd6ad60)
      .setTitle('CREEP Voice Guard Yardim')
      .setDescription([
        `Bot <#${this.config.voiceChannelId}> odasinda sabit kalir, yuksek ses kontrolu yapar ve son ${this.config.maxRecordingMinutes} dakikayi kayit tamponunda tutar.`,
        'Bu komutlari sadece Discord Administrator yetkisi olanlar kullanabilir.',
        SIGNATURE
      ].join('\n'))
      .addFields(
        { name: '/koruma durum', value: 'Baglanti, kayit tamponu, esik ve anlik ses seviyelerini gosterir.' },
        { name: '/koruma baglan', value: 'Botu sabit hedef ses kanalina tekrar baglar.' },
        { name: '/koruma ses-yenile', value: 'Ses dinleme altyapisini yeniden baslatir.' },
        { name: '/koruma son10-kaydet dakika:10', value: 'Son kayit tamponunu WAV dosyasi olarak kaydeder.' },
        { name: '/koruma kayit aktif:true/false', value: 'Son 10 dakika kayit tamponunu acar veya kapatir.' },
        { name: '/koruma ses-esigi deger:0.18', value: 'Yuksek ses mute esigini ayarlar.' },
        { name: '/koruma susturma-ac kullanici:@kisi', value: 'Bir kullanicinin server mute durumunu kaldirir.' },
        { name: '/yardim', value: 'Bu yardim menusunu gosterir.' }
      )
      .setFooter({ text: SIGNATURE })
      .setTimestamp(new Date());

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }

  async handleSaveLast10(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const minutes = interaction.options.getInteger('dakika') || this.config.maxRecordingMinutes;
    const result = await this.recorder.saveLastMinutes(minutes).catch(async (error) => {
      const recorderStats = this.recorder.getStats();
      const message = [
        `Kayit alinamadi: ${error.message}`,
        '',
        `Dinlenen kisi: ${this.subscriptions.size}`,
        `Gelen PCM: ${formatBytes(recorderStats.totalPcmBytes)} / ${recorderStats.totalInputChunks} parca`,
        `Gercek ses: ${recorderStats.audioSeconds} sn`,
        '',
        'Birisi hedef odada konusurken `/koruma durum` ile Opus/PCM sayaclarina bak.'
      ].join('\n');

      await interaction.editReply(message);
      await this.sendLog({
        type: 'recording_empty',
        title: 'Kayit alinamadi',
        description: message,
        color: 0xf59e0b
      });
      return null;
    });

    if (!result) return;

    const content = [
      `Kayit hazir: ${path.basename(result.filePath)}`,
      `Sure: ${result.durationSeconds} sn`,
      `Gercek ses: ${result.audioSeconds} sn`,
      `En yuksek seviye: ${result.peakRms.toFixed(3)}`,
      `Boyut: ${formatBytes(result.bytes)}`,
      `Yerel dosya: ${result.filePath}`
    ].join('\n');

    if (result.bytes <= this.config.maxDiscordUploadBytes) {
      await interaction.editReply({
        content,
        files: [new AttachmentBuilder(result.filePath)]
      });
    } else {
      await interaction.editReply(`${content}\nDosya Discord yukleme sinirinden buyuk oldugu icin sadece yerel kaydedildi.`);
    }

    await this.sendLog({
      type: 'recording_saved',
      title: 'Son kayit dosyaya aktarildi',
      description: `${interaction.user.tag} son ${minutes} dakikayi kaydetti.\nDosya: ${result.filePath}\nGercek ses: ${result.audioSeconds} sn\nPeak: ${result.peakRms.toFixed(3)}\nBoyut: ${formatBytes(result.bytes)}`,
      color: 0x4ade80
    });
  }

  async handleManualUnmute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const user = interaction.options.getUser('kullanici', true);
    const member = await this.fetchMember(user.id);

    if (!member.voice.channelId) {
      this.activeMuted.delete(user.id);
      await interaction.editReply(`${member.displayName} su anda ses kanalinda degil.`);
      return;
    }

    await member.voice.setMute(false, 'Voice Guard: manuel unmute');
    this.activeMuted.delete(user.id);
    await this.sendLog({
      type: 'manual_unmute',
      title: 'Manuel unmute',
      description: `${interaction.user.tag}, ${member.displayName} icin mute kaldirdi.`,
      color: 0x4ade80
    });
    await interaction.editReply(`${member.displayName} unmute edildi.`);
  }

  canManageGuard(interaction) {
    if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
    return false;
  }

  isExemptMember(member) {
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    return this.config.adminRoleIds.some((roleId) => member.roles.cache.has(roleId));
  }

  async sendLog({ type, title, description, color = 0xd6ad60, fields = [], files = [] }) {
    await this.appendAudit(type, { title, description, fields });
    console.log(`[${type}] ${title}: ${description}`);

    if (!this.config.logChannelId) return;

    const channel = await this.client.channels.fetch(this.config.logChannelId).catch(() => null);
    if (!channel?.isTextBased()) return;

    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(title)
      .setDescription(description.slice(0, 4096))
      .setFooter({ text: SIGNATURE })
      .setTimestamp(new Date());

    if (fields.length > 0) {
      embed.addFields(fields);
    }

    await channel.send({ embeds: [embed], files }).catch((error) => {
      console.warn(`[log-channel] Mesaj atilamadi: ${error.message}`);
    });
  }

  async appendAudit(type, payload) {
    const entry = {
      time: new Date().toISOString(),
      type,
      ...payload
    };
    await fs.mkdir(path.dirname(this.auditFile), { recursive: true });
    await fs.appendFile(this.auditFile, `${JSON.stringify(entry)}\n`, 'utf8').catch((error) => {
      console.warn(`[audit] Yazilamadi: ${error.message}`);
    });
  }
}

function computeRms(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 2) return 0;

  let sumSquares = 0;
  const samples = Math.floor(buffer.length / 2);

  for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
    const sample = buffer.readInt16LE(offset) / 32768;
    sumSquares += sample * sample;
  }

  return Math.sqrt(sumSquares / samples);
}

function rmsToDbValue(rms) {
  if (rms <= 0) return Number.NEGATIVE_INFINITY;
  return 20 * Math.log10(rms);
}

function formatDb(rms) {
  return formatDbValue(rmsToDbValue(rms));
}

function formatDbValue(value) {
  if (!Number.isFinite(value)) return '-inf dBFS';
  return `${value.toFixed(1)} dBFS`;
}

function formatOnOff(value) {
  return value ? 'acik' : 'kapali';
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTimestampAgo(timestamp) {
  if (!timestamp) return 'henuz yok';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds} sn once`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} dk once`;
  const hours = Math.floor(minutes / 60);
  return `${hours} sa once`;
}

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

function signedDescription(text) {
  return `${text} | ${SIGNATURE}`.slice(0, 100);
}

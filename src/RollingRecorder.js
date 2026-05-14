import fs from 'node:fs/promises';
import path from 'node:path';

export class RollingRecorder {
  constructor({
    recordingsDir,
    enabled = true,
    maxMinutes = 10,
    sampleRate = 48000,
    channels = 2,
    frameMs = 20
  }) {
    this.recordingsDir = recordingsDir;
    this.enabled = enabled;
    this.maxMinutes = Math.min(Math.max(maxMinutes, 1), 10);
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.frameMs = frameMs;
    this.bytesPerSample = 2;
    this.frameBytes = Math.floor((this.sampleRate * this.frameMs) / 1000) * this.channels * this.bytesPerSample;
    this.maxFrames = Math.floor((this.maxMinutes * 60 * 1000) / this.frameMs);
    this.frames = new Array(this.maxFrames);
    this.writeIndex = 0;
    this.framesWritten = 0;
    this.timer = null;
    this.silenceFrame = Buffer.alloc(this.frameBytes);
    this.userQueues = new Map();
    this.maxQueuedBytesPerUser = this.frameBytes * 250;
    this.lastTickActiveUsers = 0;
    this.silenceRmsThreshold = 0.003;
    this.totalPcmBytes = 0;
    this.totalInputChunks = 0;
    this.totalFrames = 0;
    this.totalAudioFrames = 0;
    this.peakRms = 0;
    this.lastInputAt = 0;
    this.lastAudioAt = 0;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.frameMs);
    this.timer.unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.clear();
    }
  }

  clear() {
    this.frames = new Array(this.maxFrames);
    this.writeIndex = 0;
    this.framesWritten = 0;
    this.userQueues.clear();
    this.totalPcmBytes = 0;
    this.totalInputChunks = 0;
    this.totalFrames = 0;
    this.totalAudioFrames = 0;
    this.peakRms = 0;
    this.lastInputAt = 0;
    this.lastAudioAt = 0;
  }

  pushPcm(userId, pcm) {
    if (!this.enabled || !Buffer.isBuffer(pcm) || pcm.length === 0) return;

    let queue = this.userQueues.get(userId);
    if (!queue) {
      queue = { chunks: [], bytes: 0, lastSeen: Date.now() };
      this.userQueues.set(userId, queue);
    }

    queue.chunks.push(Buffer.from(pcm));
    queue.bytes += pcm.length;
    queue.lastSeen = Date.now();
    this.totalPcmBytes += pcm.length;
    this.totalInputChunks += 1;
    this.lastInputAt = queue.lastSeen;

    while (queue.bytes > this.maxQueuedBytesPerUser && queue.chunks.length > 0) {
      const dropped = queue.chunks.shift();
      queue.bytes -= dropped.length;
    }
  }

  tick() {
    if (!this.enabled) return;

    const now = Date.now();
    const framesToMix = [];

    for (const [userId, queue] of this.userQueues.entries()) {
      if (now - queue.lastSeen > 7000 && queue.bytes < this.frameBytes) {
        this.userQueues.delete(userId);
        continue;
      }

      const frame = this.readFrame(queue);
      if (frame) framesToMix.push(frame);
    }

    this.lastTickActiveUsers = framesToMix.length;
    this.writeFrame(this.mixFrames(framesToMix));
  }

  readFrame(queue) {
    if (queue.bytes < this.frameBytes) return null;

    const frame = Buffer.allocUnsafe(this.frameBytes);
    let offset = 0;

    while (offset < this.frameBytes && queue.chunks.length > 0) {
      const chunk = queue.chunks[0];
      const take = Math.min(chunk.length, this.frameBytes - offset);
      chunk.copy(frame, offset, 0, take);
      offset += take;
      queue.bytes -= take;

      if (take === chunk.length) {
        queue.chunks.shift();
      } else {
        queue.chunks[0] = chunk.subarray(take);
      }
    }

    return frame;
  }

  mixFrames(frames) {
    if (frames.length === 0) return this.silenceFrame;
    if (frames.length === 1) return Buffer.from(frames[0]);

    const mixed = Buffer.from(frames[0]);

    for (let frameIndex = 1; frameIndex < frames.length; frameIndex += 1) {
      const frame = frames[frameIndex];
      for (let offset = 0; offset < this.frameBytes; offset += 2) {
        const sample = mixed.readInt16LE(offset) + frame.readInt16LE(offset);
        mixed.writeInt16LE(clamp16(sample), offset);
      }
    }

    return mixed;
  }

  writeFrame(frame) {
    const rms = computeRms(frame);
    const hasAudio = rms >= this.silenceRmsThreshold;
    const now = Date.now();

    this.frames[this.writeIndex] = {
      buffer: Buffer.from(frame),
      rms,
      hasAudio,
      time: now
    };
    this.writeIndex = (this.writeIndex + 1) % this.maxFrames;
    this.framesWritten = Math.min(this.framesWritten + 1, this.maxFrames);
    this.totalFrames += 1;

    if (hasAudio) {
      this.totalAudioFrames += 1;
      this.lastAudioAt = now;
      this.peakRms = Math.max(this.peakRms, rms);
    }
  }

  async saveLastMinutes(minutes = this.maxMinutes, { trimSilence = true } = {}) {
    const safeMinutes = Math.min(Math.max(Number(minutes) || this.maxMinutes, 1), this.maxMinutes);
    const framesToSave = Math.min(
      Math.floor((safeMinutes * 60 * 1000) / this.frameMs),
      this.framesWritten
    );

    if (framesToSave === 0) {
      throw new Error('Kayıt tamponunda henuz ses verisi yok.');
    }

    const start = (this.writeIndex - framesToSave + this.maxFrames) % this.maxFrames;
    const selectedFrames = [];

    for (let i = 0; i < framesToSave; i += 1) {
      const frame = this.frames[(start + i) % this.maxFrames] || this.createFrame(this.silenceFrame);
      selectedFrames.push(frame);
    }

    const audioFrameCount = selectedFrames.filter((frame) => frame.hasAudio).length;
    if (audioFrameCount === 0) {
      throw new Error('Son kayit tamponunda gercek ses yakalanmadi. Bot kanalda olabilir ama Discord ses paketleri gelmiyor veya herkes sessizde.');
    }

    const framesForFile = trimSilence ? trimSilentEdges(selectedFrames) : selectedFrames;
    const peakRms = framesForFile.reduce((peak, frame) => Math.max(peak, frame.rms), 0);
    const pcmData = Buffer.concat(framesForFile.map((frame) => frame.buffer));
    const wav = createWavBuffer(pcmData, {
      sampleRate: this.sampleRate,
      channels: this.channels,
      bytesPerSample: this.bytesPerSample
    });

    await fs.mkdir(this.recordingsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(this.recordingsDir, `voiceguard-last-${safeMinutes}m-${stamp}.wav`);
    await fs.writeFile(filePath, wav);

    return {
      filePath,
      bytes: wav.length,
      durationSeconds: Math.max(1, Math.ceil((framesForFile.length * this.frameMs) / 1000)),
      audioSeconds: formatAudioSeconds(audioFrameCount, this.frameMs),
      frames: framesForFile.length,
      audioFrames: audioFrameCount,
      peakRms
    };
  }

  getStats() {
    return {
      enabled: this.enabled,
      maxMinutes: this.maxMinutes,
      bufferedSeconds: Math.round((this.framesWritten * this.frameMs) / 1000),
      audioSeconds: formatAudioSeconds(this.totalAudioFrames, this.frameMs),
      activeQueues: this.userQueues.size,
      activeUsersInLastFrame: this.lastTickActiveUsers,
      frameBytes: this.frameBytes,
      totalPcmBytes: this.totalPcmBytes,
      totalInputChunks: this.totalInputChunks,
      totalFrames: this.totalFrames,
      totalAudioFrames: this.totalAudioFrames,
      peakRms: this.peakRms,
      lastInputAt: this.lastInputAt,
      lastAudioAt: this.lastAudioAt
    };
  }

  createFrame(buffer) {
    const rms = computeRms(buffer);
    return {
      buffer,
      rms,
      hasAudio: rms >= this.silenceRmsThreshold,
      time: Date.now()
    };
  }
}

function clamp16(value) {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return value;
}

function createWavBuffer(pcmData, { sampleRate, channels, bytesPerSample }) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * bytesPerSample;
  const blockAlign = channels * bytesPerSample;
  const bitsPerSample = bytesPerSample * 8;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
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

function trimSilentEdges(frames) {
  let start = 0;
  let end = frames.length - 1;

  while (start < frames.length && !frames[start].hasAudio) {
    start += 1;
  }

  while (end > start && !frames[end].hasAudio) {
    end -= 1;
  }

  return frames.slice(start, end + 1);
}

function formatAudioSeconds(frameCount, frameMs) {
  if (frameCount <= 0) return 0;
  return Number(Math.max(0.1, (frameCount * frameMs) / 1000).toFixed(1));
}

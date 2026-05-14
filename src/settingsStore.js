import fs from 'node:fs/promises';
import path from 'node:path';

export class SettingsStore {
  constructor(filePath, defaults) {
    this.filePath = filePath;
    this.defaults = { ...defaults };
    this.settings = { ...defaults };
  }

  async load() {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.settings = { ...this.defaults, ...parsed };
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`[settings] Ayarlar okunamadi, varsayilanlar kullaniliyor: ${error.message}`);
      }
      this.settings = { ...this.defaults };
      await this.save();
    }

    return this.all();
  }

  async save() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.writeFile(this.filePath, `${JSON.stringify(this.settings, null, 2)}\n`, 'utf8');
  }

  async set(partial) {
    this.settings = { ...this.settings, ...partial };
    await this.save();
    return this.all();
  }

  get(key) {
    return this.settings[key];
  }

  all() {
    return { ...this.settings };
  }
}

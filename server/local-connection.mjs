import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../.local/', import.meta.url));

// The Windows launcher supplies a key protected for the current OS user.
// Without an explicit key, credentials live only in this server process.
export function createLocalConnection(env, folder = directory) {
  const key = env.SOLVE_CHECKPOINT_KEY ? Buffer.from(env.SOLVE_CHECKPOINT_KEY, 'base64') : null;
  if (key && key.length !== 32) throw new Error('Chave local de configuração inválida.');
  const file = path.join(folder, 'hubspot.enc');
  let session;
  async function persist(value) {
    if (!key) { session = value; return; }
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    const bytes = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temp = path.join(folder, randomUUID() + '.tmp');
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
  }
  return {
    source: key ? 'local' : 'session',
    async loadConfig() {
      if (!key) return session;
      let bytes;
      try { bytes = await readFile(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
    },
    async saveConfig(config) {
      const saved = { ...config, version: randomUUID() };
      await persist(saved);
      return saved;
    },
    async removeConfig() { await persist(null); },
  };
}

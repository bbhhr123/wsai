// wsai 配置：环境变量 + 默认值（零依赖 .env 读取）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');

export const config = {
  port: Number(process.env.PORT || 4400),
  host: process.env.HOST || '127.0.0.1',
  adminPassword: process.env.ADMIN_PASSWORD || 'wsai-change-me',
  publicUrl: process.env.PUBLIC_URL || '',
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, ''),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'glm-4-flash',
    fallbackModel: process.env.LLM_MODEL_FALLBACK || 'glm-4-flash-250414',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 45000),
  },
  ai: {
    paceMinMs: Number(process.env.PACE_MIN_MS || 1600),
    paceMaxMs: Number(process.env.PACE_MAX_MS || 4200),
    maxBotTurns: Number(process.env.MAX_BOT_TURNS || 60),
    maxOutPerDay: Number(process.env.MAX_OUT_PER_DAY || 300),
  },
  mediaDir: path.join(DATA_DIR, 'media'),
  avatarsDir: path.join(DATA_DIR, 'avatars'),
  authDir: path.join(DATA_DIR, 'auth'),
  dbFile: path.join(DATA_DIR, 'wsai.db'),
};

export function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(config.mediaDir, { recursive: true });
  fs.mkdirSync(config.avatarsDir, { recursive: true });
  fs.mkdirSync(config.authDir, { recursive: true });
}

import { getDB } from './db.mjs';

const defaultThresholds = {
  joinSurgeWindowSec: Number(process.env.JOIN_SURGE_WINDOW_SEC ?? 60),
  joinSurgeThreshold: Number(process.env.JOIN_SURGE_THRESHOLD ?? 8),
  userRateWindowMs: Number(process.env.USER_RATE_LIMIT_WINDOW_MS ?? 10000),
  userRateMaxMsg: Number(process.env.USER_RATE_LIMIT_MAX_MSG ?? 8),
  maxLinksPerMsg: Number(process.env.MAX_LINKS_PER_MSG ?? 4),
  maxMentionsPerMsg: Number(process.env.MAX_MENTIONS_PER_MSG ?? 5),
  blockEveryoneMention: (process.env.BLOCK_EVERYONE_MENTION ?? 'true') === 'true'
};

function defaultConfig(guildId) {
  return {
    guildId,
    raidmode: false,
    verify: { enabled: process.env.VERIFY_ENABLED === 'true' },
    thresholds: { ...defaultThresholds }
  };
}

export async function ensureDefaultConfig(guildId) {
  const db = await getDB();
  const col = db.collection('configs');
  const found = await col.findOne({ guildId });
  if (!found) {
    const cfg = defaultConfig(guildId);
    await col.insertOne(cfg);
    return cfg;
  }
  return found;
}

export async function getConfig(guildId) {
  const db = await getDB();
  const col = db.collection('configs');
  const cfg = await col.findOne({ guildId });
  return cfg ?? defaultConfig(guildId);
}

export async function saveConfig(guildId, cfg) {
  const db = await getDB();
  const col = db.collection('configs');
  await col.updateOne({ guildId }, { $set: { ...cfg, guildId } }, { upsert: true });
  return cfg;
}

export function getDevIds() {
  const ids = (process.env.DEV_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return new Set(ids);
}


export function getDevRoleIds() {
  const ids = (process.env.DEV_ROLE_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return new Set(ids);
}

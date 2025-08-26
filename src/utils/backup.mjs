import { ChannelType } from 'discord.js';
import { getDB } from './db.mjs';
import { logToModlog } from './logger.mjs';
import fs from 'fs';

export async function readLatestBackup(guildId) {
  const db = await getDB();
  const col = db.collection('backups');
  const doc = await col.find({ guildId }).sort({ takenAt: -1 }).limit(1).next();
  return doc || null;
}

export async function snapshotGuild(guild, reason = 'manual') {
  const categories = [];
  const channels = [];
  guild.channels.cache.forEach(ch => {
    if (ch.type === ChannelType.GuildCategory) {
      categories.push({ id: ch.id, name: ch.name, position: ch.rawPosition, type: ch.type });
    }
  });
  guild.channels.cache.forEach(ch => {
    if (ch.isTextBased() && !ch.isThread()) {
      const overwrites = ch.permissionOverwrites.cache.map(ow => ({
        id: ow.id,
        type: ow.type,
        allow: ow.allow.bitfield.toString(),
        deny: ow.deny.bitfield.toString()
      }));
      channels.push({
        parentName: ch.parent?.name ?? null,
        id: ch.id,
        name: ch.name,
        parentId: ch.parentId ?? null,
        topic: ch.topic ?? null,
        rateLimitPerUser: ch.rateLimitPerUser ?? 0,
        nsfw: Boolean(ch.nsfw),
        position: ch.rawPosition,
        overwrites
      });
    }
  });

  const payload = {
    guildId: guild.id,
    takenAt: new Date(),
    reason,
    categories: categories.sort((a,b)=>a.position-b.position),
    channels: channels.sort((a,b)=>a.position-b.position)
  };
  const db = await getDB();
  await db.collection('backups').insertOne(payload);
  await logToModlog(guild, `💾 Snapshot saved (${reason}). Channels: ${channels.length}, Categories: ${categories.length}`);
  return payload;
}

export async function restoreGuild(guild) {
  const backup = await readLatestBackup(guild.id);
  if (!backup) throw new Error('No backup for this guild.');

  const ensureCategory = async (name) => {
    let cat = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === name);
    if (!cat) {
      cat = await guild.channels.create({ name, type: ChannelType.GuildCategory, reason: 'Restore missing category' });
    }
    return cat;
  };

  const categoryByName = {};
  for (const cat of backup.categories) {
    categoryByName[cat.name] = await ensureCategory(cat.name);
  }

  for (const chSnap of backup.channels) {
    let ch = guild.channels.cache.get(chSnap.id);
    if (!ch || !ch.isTextBased() || ch.isThread()) {
      const parent = chSnap.parentId ? guild.channels.cache.get(chSnap.parentId) : null;
      const parentResolved = (parent && parent.type === ChannelType.GuildCategory) ? parent : null;
      const parentId = parentResolved?.id ?? categoryByName[chSnap.parentName || '']?.id;
      ch = await guild.channels.create({
        name: chSnap.name,
        type: ChannelType.GuildText,
        topic: chSnap.topic ?? undefined,
        nsfw: chSnap.nsfw ?? false,
        rateLimitPerUser: chSnap.rateLimitPerUser ?? 0,
        parent: parentId,
        reason: 'Restore missing channel from snapshot'
      }).catch(()=>null);
      if (!ch) continue;
    } else {
      try { if (ch.topic !== chSnap.topic && ch.isTextBased()) await ch.setTopic(chSnap.topic ?? null, 'Restore topic'); } catch {}
      try { if ((ch.rateLimitPerUser ?? 0) !== (chSnap.rateLimitPerUser ?? 0)) await ch.setRateLimitPerUser(chSnap.rateLimitPerUser ?? 0, 'Restore slowmode'); } catch {}
      try { if (Boolean(ch.nsfw) !== Boolean(chSnap.nsfw)) await ch.setNSFW(Boolean(chSnap.nsfw), 'Restore NSFW flag'); } catch {}
    }
    // Restore overwrites
    try {
      const overwrites = chSnap.overwrites.map(ow => ({
        id: ow.id,
        type: ow.type,
        allow: BigInt(ow.allow),
        deny: BigInt(ow.deny)
      }));
      await ch.permissionOverwrites.set(overwrites, 'Restore overwrites from snapshot');
    } catch {}
  }

  await logToModlog(guild, '♻️ Restore completed from last snapshot (MongoDB).');
  return true;
}


export async function restoreChannelFromBackup(guild, channelIdOrName) {
  const backup = await readLatestBackup(guild.id);
  if (!backup) throw new Error('No backup found');
  // Find snapshot by id, fallback by name
  let snap = backup.channels.find(c => c.id === channelIdOrName);
  if (!snap) snap = backup.channels.find(c => c.name === channelIdOrName);
  if (!snap) throw new Error('Channel snapshot not found in backup');

  // Ensure parent category exists (by id or name)
  let parent = null;
  if (snap.parentId) {
    parent = guild.channels.cache.get(snap.parentId);
  }
  if (!parent && snap.parentName) {
    parent = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === snap.parentName);
  }
  if (!parent && backup.categories?.length) {
    const anyCat = backup.categories[0];
    parent = guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name === anyCat.name) || null;
  }

  const created = await guild.channels.create({
    name: snap.name,
    type: ChannelType.GuildText,
    topic: snap.topic ?? undefined,
    nsfw: Boolean(snap.nsfw),
    rateLimitPerUser: snap.rateLimitPerUser ?? 0,
    parent: parent?.id,
    reason: 'Restore single channel from snapshot'
  }).catch(()=>null);
  if (!created) return null;

  try {
    const overwrites = snap.overwrites.map(ow => ({
      id: ow.id,
      type: ow.type,
      allow: BigInt(ow.allow),
      deny: BigInt(ow.deny)
    }));
    await created.permissionOverwrites.set(overwrites, 'Restore overwrites from snapshot');
  } catch {}
  return created;
}

export function readBackup(backupPath) {
    try {
        if (!backupPath || typeof backupPath !== 'string') {
            console.error('Error reading backup file: Invalid backup path provided');
            return null;
        }
        const backupData = fs.readFileSync(backupPath, 'utf8');
        return JSON.parse(backupData);
    } catch (error) {
        console.error('Error reading backup file:', error);
        return null;
    }
}

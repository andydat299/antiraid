import { Collection, PermissionFlagsBits } from 'discord.js';
import { getConfig, saveConfig, getDevIds, getDevRoleIds } from '../utils/storage.mjs';
import { snapshotGuild } from '../utils/backup.mjs';
import { restoreChannelFromBackup } from '../utils/backup.mjs';
import { logToModlog } from '../utils/logger.mjs';

import { AuditLogEvent } from 'discord.js';
const joinTimestamps = [];
const userMsgBuckets = new Collection();

// Advanced anti-spam patterns for multi-token attacks
const spamPatterns = new Map(); // channelId -> { messages: [], hashes: Set }
const userSimilarity = new Map(); // userId -> { recentMessages: [], joinTime: number }
const ipTracking = new Map(); // rough IP tracking via message timing patterns

function countLinks(text) {
  const urlRegex = /(https?:\/\/\S+)/g;
  return (text.match(urlRegex) || []).length;
}

function countMentions(message) {
  return message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
}

async function maybeToggleRaidmode(guild) {
  const cfg = await getConfig(guild.id);
  const t = cfg.thresholds;
  const windowMs = t.joinSurgeWindowSec * 1000;
  const now = Date.now();
  // Drop old stamps
  while (joinTimestamps.length && now - joinTimestamps[0] > windowMs) joinTimestamps.shift();
  
  // Advanced join pattern analysis
  if (joinTimestamps.length >= 3) {
    const recentJoins = joinTimestamps.slice(-5); // Last 5 joins
    const intervals = [];
    for (let i = 1; i < recentJoins.length; i++) {
      intervals.push(recentJoins[i] - recentJoins[i-1]);
    }
    
    // Check for suspicious timing patterns (too regular = bots)
    const avgInterval = intervals.reduce((a,b) => a+b, 0) / intervals.length;
    const isRegularPattern = intervals.every(interval => Math.abs(interval - avgInterval) < 2000); // Within 2s
    
    if (isRegularPattern && recentJoins.length >= 4) {
      // Likely bot attack with regular timing
      try { await snapshotGuild(guild, 'auto-before-bot-raid'); } catch {}
      cfg.raidmode = true;
      await saveConfig(guild.id, cfg);
      
      // More aggressive lockdown for bot raids
      const everyone = guild.roles.everyone;
      for (const [id, ch] of guild.channels.cache) {
        if (!ch.isTextBased() || ch.isThread()) continue;
        try { 
          await ch.permissionOverwrites.edit(everyone, { 
            SendMessages: false,
            AddReactions: false,
            CreatePublicThreads: false,
            CreatePrivateThreads: false
          }); 
        } catch {}
      }
      await logToModlog(guild, `🚨 **BOT RAID DETECTED** - Auto-raidmode ON (regular join pattern: ${recentJoins.length} joins with ${avgInterval.toFixed(0)}ms intervals)`);
      return;
    }
  }
  
  if (joinTimestamps.length >= t.joinSurgeThreshold && !cfg.raidmode) {
    try { await snapshotGuild(guild, 'auto-before-raidmode'); } catch {}
    cfg.raidmode = true;
    await saveConfig(guild.id, cfg);
    // Lock channels
    const everyone = guild.roles.everyone;
    for (const [id, ch] of guild.channels.cache) {
      if (!ch.isTextBased() || ch.isThread()) continue;
      try { await ch.permissionOverwrites.edit(everyone, { SendMessages: false }); } catch {}
    }
    await logToModlog(guild, `⚠️ Auto-raidmode ON (join surge: ${joinTimestamps.length}/${t.joinSurgeThreshold} in ${t.joinSurgeWindowSec}s)`);
  }
}


async function handleBotJoinEnforcement(member) {
  // Only enforce for bot accounts
  if (!member.user.bot) return;
  const devIds = getDevIds();
  try {
    // Fetch the most recent BotAdd audit log and verify target
    const logs = await member.guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
    const entries = logs.entries.filter(e => e.target?.id === member.user.id);
    const entry = entries.first();
    const executorId = entry?.executor?.id;
    if (!executorId) {
      // If we cannot determine who added, be safe: ban the joining bot
      await member.kick('Anti Add-Bot: Unknown executor (no audit log match)').catch(()=>{});
      await logToModlog(member.guild, `🛑 Banned bot **${member.user.tag}** (unknown executor).`);
      return;
    }
    if (!devIds.has(executorId)) {
      await member.kick(`Anti Add-Bot: executor ${executorId} not in DEV_IDS`).catch(()=>{});
      await logToModlog(member.guild, `🛑 Banned bot **${member.user.tag}** added by <@${executorId}> (not in DEV_IDS).`);
    } else {
      await logToModlog(member.guild, `✅ Bot **${member.user.tag}** added by whitelisted <@${executorId}>.`);
    }
  } catch (e) {
    // Fallback: ban the joining bot if anything goes wrong to be conservative
    try {
      await member.kick('Anti Add-Bot: error while checking audit logs');
      await logToModlog(member.guild, `🛑 Banned bot **${member.user.tag}** due to error while checking audit logs.`);
    } catch {}
  }
}


async function punishMember(guild, userId, reason) {
  const action = (process.env.PUNISH_UNAUTHORIZED_CHANNEL_ACTOR ?? 'timeout').toLowerCase();
  const mins = Number(process.env.PUNISH_DURATION_MIN ?? 10);
  try {
    const member = await guild.members.fetch(userId);
    if (!member) return;
    if (action === 'timeout') {
      await member.timeout(mins * 60_000, reason);
    } else if (action === 'kick') {
      await member.kick(reason);
    } else if (action === 'ban') {
      await guild.members.ban(userId, { reason });
    }
  } catch {}
}


async function isExecutorWhitelisted(guild, executorId) {
  if (!executorId) return false;
  const devs = getDevIds();
  if (devs.has(executorId)) return true;
  const roleIds = getDevRoleIds();
  if (roleIds.size === 0) return false;
  try {
    const member = await guild.members.fetch(executorId);
    if (!member) return false;
    return member.roles.cache.some(r => roleIds.has(r.id));
  } catch { return false; }
}

function calculateMessageHash(content) {
  // Simple hash for similar content detection
  return content.toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .split('')
    .reduce((hash, char) => hash * 31 + char.charCodeAt(0), 0);
}

function detectSpamPattern(message) {
  const channelId = message.channel.id;
  const now = Date.now();
  const content = message.content;
  const hash = calculateMessageHash(content);
  
  if (!spamPatterns.has(channelId)) {
    spamPatterns.set(channelId, { messages: [], hashes: new Set() });
  }
  
  const pattern = spamPatterns.get(channelId);
  
  // Clean old messages (older than 30 seconds)
  pattern.messages = pattern.messages.filter(msg => now - msg.timestamp < 30000);
  pattern.hashes.clear(); // Clear hashes when cleaning old messages
  pattern.messages.forEach(msg => pattern.hashes.add(msg.hash));
  
  // Check for identical content spam (stricter threshold)
  const sameContent = pattern.messages.filter(msg => msg.hash === hash);
  if (sameContent.length >= 4) { // Increased from 3 to 4
    return 'identical_content_spam';
  }
  
  // Add current message
  pattern.messages.push({
    userId: message.author.id,
    timestamp: now,
    hash: hash,
    content: content.substring(0, 50)
  });
  
  pattern.hashes.add(hash);
  
  // Check for coordinated spam (stricter threshold)
  if (pattern.messages.length >= 8) { // Increased from 5 to 8
    const recentMessages = pattern.messages.filter(msg => now - msg.timestamp < 15000); // Increased from 10s to 15s
    const uniqueUsers = new Set(recentMessages.map(msg => msg.userId));
    
    if (uniqueUsers.size >= 4 && recentMessages.length >= 10) { // Increased thresholds
      return 'coordinated_spam';
    }
  }
  
  return null;
}

function detectSuspiciousUser(message) {
  const userId = message.author.id;
  const now = Date.now();
  
  if (!userSimilarity.has(userId)) {
    userSimilarity.set(userId, { 
      recentMessages: [],
      joinTime: message.member?.joinedTimestamp || now,
      patterns: new Set()
    });
  }
  
  const userData = userSimilarity.get(userId);
  
  // Clean old messages
  userData.recentMessages = userData.recentMessages.filter(msg => now - msg.timestamp < 60000);
  
  userData.recentMessages.push({
    content: message.content,
    timestamp: now,
    channelId: message.channel.id
  });
  
  // Check for suspicious patterns
  const suspiciousFlags = [];
  
  // New user (joined less than 10 minutes ago)
  if (now - userData.joinTime < 600000) {
    suspiciousFlags.push('new_user');
  }
  
  // Rapid messaging (adjusted threshold)
  if (userData.recentMessages.length >= 15) { // Increased from 10 to 15
    suspiciousFlags.push('rapid_messaging');
  }
  
  // Cross-channel spam (adjusted threshold)
  const channels = new Set(userData.recentMessages.map(msg => msg.channelId));
  if (channels.size >= 4) { // Increased from 3 to 4
    suspiciousFlags.push('cross_channel_spam');
  }
  
  // Similar content pattern (adjusted threshold)
  const contents = userData.recentMessages.map(msg => msg.content.toLowerCase());
  const uniqueContents = new Set(contents);
  if (contents.length >= 8 && uniqueContents.size <= 2) { // Increased from 5 to 8
    suspiciousFlags.push('repetitive_content');
  }
  
  return suspiciousFlags;
}

export function setupAntiRaidHandlers(client) {
  client.on('guildMemberAdd', async (member) => {
    // Anti Add-Bot enforcement
    await handleBotJoinEnforcement(member).catch(()=>{});
    const cfg = await getConfig(member.guild.id);
    joinTimestamps.push(Date.now());
    maybeToggleRaidmode(member.guild).catch(()=>{});

    // Optional: verification—assign Unverified by removing member role until button click flow grants it.
    if (cfg.verify.enabled) {
      // Nothing to do here unless you also auto-assign a quarantine role.
    }
  });

  client.on('messageCreate', async (message) => {
    if (!message.inGuild() || message.author.bot) return;
    
    // Skip all checks for whitelisted users
    const devIds = getDevIds();
    if (devIds.has(message.author.id)) return;
    
    // Skip checks for users with admin permissions
    const member = await message.guild.members.fetch(message.author.id).catch(() => null);
    if (member && (member.permissions.has(PermissionFlagsBits.Administrator) || 
                  member.permissions.has(PermissionFlagsBits.ManageMessages))) {
      return;
    }
    
    const cfg = await getConfig(message.guild.id);
    const t = cfg.thresholds;

    // Advanced spam pattern detection (only for severe cases)
    const spamType = detectSpamPattern(message);
    const userFlags = detectSuspiciousUser(message);
    
    // Only act on severe spam or multiple suspicious flags
    if (spamType === 'coordinated_spam' || (spamType && userFlags.length >= 1) || userFlags.length >= 3) {
      try { 
        await message.delete(); 
        
        // Escalate punishment for coordinated attacks
        if (spamType === 'coordinated_spam' || userFlags.includes('cross_channel_spam')) {
          await member.timeout(300000, `Auto-moderation: ${spamType || 'suspicious activity'}`); // 5 min timeout
          await logToModlog(message.guild, `🚨 **COORDINATED SPAM DETECTED** - Timed out ${message.author.tag} for 5m (${spamType || userFlags.join(', ')})`);
        } else {
          await member.timeout(60000, `Auto-moderation: ${spamType || 'spam pattern'}`); // 1 min timeout
          await logToModlog(message.guild, `🚫 Spam detected from ${message.author.tag} - ${spamType || userFlags.join(', ')}`);
        }
      } catch {}
      return;
    }

    // Block @everyone/@here if configured (except members with ManageMessages)
    if (t.blockEveryoneMention && (message.mentions.everyone)) {
      const member = await message.guild.members.fetch(message.author.id);
      if (!member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        try { await message.delete(); } catch {}
        await logToModlog(message.guild, `🚫 Blocked everyone mention from ${message.author.tag} in #${message.channel.name}`);
        return;
      }
    }

    // Mention spam
    if (countMentions(message) > t.maxMentionsPerMsg) {
      try { await message.delete(); } catch {}
      await logToModlog(message.guild, `🚫 Mention spam by ${message.author.tag} in #${message.channel.name}`);
      return;
    }

    // Link spam
    if (countLinks(message.content) > t.maxLinksPerMsg) {
      try { await message.delete(); } catch {}
      await logToModlog(message.guild, `🚫 Link spam by ${message.author.tag} in #${message.channel.name}`);
      return;
    }

    // Per-user rate limiting
    const bucket = userMsgBuckets.get(message.author.id) || { count: 0, start: Date.now() };
    const now = Date.now();
    if (now - bucket.start > t.userRateWindowMs) {
      bucket.count = 0;
      bucket.start = now;
    }
    bucket.count++;
    userMsgBuckets.set(message.author.id, bucket);
    if (bucket.count > t.userRateMaxMsg) {
      // Timeout user (requires permission)
      try {
        const member = await message.guild.members.fetch(message.author.id);
        await member.timeout(60_000, 'Auto-moderation: message rate limit exceeded');
        await logToModlog(message.guild, `⏳ Timed out ${message.author.tag} for 1m (rate limit)`);
      } catch {}
    }
  });

  // Anti unauthorized channel creation
  client.on('channelCreate', async (channel) => {
  try {
    if (!channel.guild) return;
    if ((process.env.ANTI_CHANNEL_CREATE_ENABLED ?? 'true') !== 'true') return;
    const logs = await channel.guild.fetchAuditLogs({ type: AuditLogEvent.ChannelCreate, limit: 5 });
    const entry = logs.entries.find(e => e.target?.id === channel.id) || logs.entries.first();
    const executorId = entry?.executor?.id;
    const devs = getDevIds();
    if (!executorId || !devs.has(executorId)) {
      // delete channel
      try { await channel.delete('Anti: unauthorized channel creation'); } catch {}
      await logToModlog(channel.guild, `🧱 Deleted unauthorized channel **#${channel.name}** (creator <@${executorId || 'unknown'}> not in DEV_IDS).`);
      if (executorId) await punishMember(channel.guild, executorId, 'Unauthorized channel creation');
    } else {
      await logToModlog(channel.guild, `✅ Channel **#${channel.name}** created by whitelisted <@${executorId}>.`);
    }
  } catch {}
});

// Anti unauthorized channel deletion + auto-restore
client.on('channelDelete', async (channel) => {
  try {
    if (!channel.guild) return;
    if ((process.env.ANTI_CHANNEL_DELETE_ENABLED ?? 'true') !== 'true') return;
    const logs = await channel.guild.fetchAuditLogs({ type: AuditLogEvent.ChannelDelete, limit: 5 });
    const entry = logs.entries.find(e => e.target?.id === channel.id) || logs.entries.first();
    const executorId = entry?.executor?.id;
    const devs = getDevIds();
    if (!executorId || !devs.has(executorId)) {
      // attempt restore from latest snapshot
      const restored = await restoreChannelFromBackup(channel.guild, channel.id).catch(()=>null) || await restoreChannelFromBackup(channel.guild, channel.name).catch(()=>null);
      await logToModlog(channel.guild, `${restored ? '♻️ Restored' : '⚠️ Could not restore'} channel **#${channel.name}** deleted by <@${executorId || 'unknown'}> (not in DEV_IDS).`);
      if (executorId) await punishMember(channel.guild, executorId, 'Unauthorized channel deletion');
    } else {
      await logToModlog(channel.guild, `✅ Channel **#${channel.name}** deleted by whitelisted <@${executorId}>.`);
    }
  } catch {}
});

}

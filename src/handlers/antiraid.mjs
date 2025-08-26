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

// Export for use in commands
export { userSimilarity };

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
      patterns: new Set(),
      messageTiming: [],
      userAgent: null,
      activityPatterns: []
    });
  }
  
  const userData = userSimilarity.get(userId);
  
  // Clean old messages and timing data
  userData.recentMessages = userData.recentMessages.filter(msg => now - msg.timestamp < 60000);
  userData.messageTiming = userData.messageTiming.filter(time => now - time < 300000); // 5 min window
  
  userData.recentMessages.push({
    content: message.content,
    timestamp: now,
    channelId: message.channel.id,
    length: message.content.length
  });
  userData.messageTiming.push(now);
  
  // Check for suspicious patterns
  const suspiciousFlags = [];
  
  // User Token/Selfbot Detection Patterns
  
  // 1. Perfect timing intervals (automated sending)
  if (userData.messageTiming.length >= 4) {
    const intervals = [];
    for (let i = 1; i < userData.messageTiming.length; i++) {
      intervals.push(userData.messageTiming[i] - userData.messageTiming[i-1]);
    }
    
    // Check for suspiciously regular intervals (bots tend to have exact timing)
    const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((acc, interval) => acc + Math.pow(interval - avgInterval, 2), 0) / intervals.length;
    const stdDev = Math.sqrt(variance);
    
    // Very low variance = likely automated
    if (stdDev < 100 && intervals.length >= 3 && avgInterval < 5000) {
      suspiciousFlags.push('automated_timing');
    }
    
    // Exact second intervals (common in user token spam)
    const exactSecondIntervals = intervals.filter(interval => interval % 1000 < 50 || interval % 1000 > 950);
    if (exactSecondIntervals.length >= 3) {
      suspiciousFlags.push('exact_timing_intervals');
    }
  }
  
  // 2. Inhuman typing speed detection
  if (userData.recentMessages.length >= 3) {
    const recentMsgs = userData.recentMessages.slice(-3);
    const totalChars = recentMsgs.reduce((sum, msg) => sum + msg.length, 0);
    const timeSpan = recentMsgs[recentMsgs.length - 1].timestamp - recentMsgs[0].timestamp;
    
    if (timeSpan > 0) {
      const charsPerSecond = (totalChars / timeSpan) * 1000;
      // Average human typing: 3-5 chars/sec, fast typists: 6-8 chars/sec
      if (charsPerSecond > 12) {
        suspiciousFlags.push('inhuman_typing_speed');
      }
    }
  }
  
  // 3. Identical message structure patterns
  if (userData.recentMessages.length >= 5) {
    const structures = userData.recentMessages.map(msg => {
      return {
        wordCount: msg.content.split(' ').length,
        hasLinks: /https?:\/\//.test(msg.content),
        hasMentions: /@/.test(msg.content),
        hasEmojis: /[\u{1F600}-\u{1F64F}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]|[\u{1F1E0}-\u{1F1FF}]/u.test(msg.content),
        capsRatio: (msg.content.match(/[A-Z]/g) || []).length / msg.content.length
      };
    });
    
    const identicalStructures = structures.filter((struct, i) => 
      structures.slice(i + 1).some(other => 
        struct.wordCount === other.wordCount &&
        struct.hasLinks === other.hasLinks &&
        struct.hasMentions === other.hasMentions &&
        Math.abs(struct.capsRatio - other.capsRatio) < 0.1
      )
    );
    
    if (identicalStructures.length >= 3) {
      suspiciousFlags.push('identical_message_structure');
    }
  }
  
  // 4. User token specific patterns
  const content = message.content.toLowerCase();
  
  // Common selfbot/user token spam indicators
  const userTokenIndicators = [
    /discord\.gg\/[a-z0-9]+/i,      // Discord invite patterns
    /nitro/i,                        // Nitro scams
    /free.*discord/i,                // Free Discord content
    /@everyone.*http/i,              // @everyone with links
    /\.tk|\.ml|\.ga|\.cf/i,         // Suspicious TLDs
    /bit\.ly|tinyurl|shorturl/i,    // URL shorteners
    /\b(dm me|pm me)\b.*http/i,     // DM with links
    /\b(click here|visit)\b.*http/i, // Click bait
    /\b(earn|make).*\$\d+/i,        // Money scams
    /\b(hack|generator|cheat)/i,     // Hack tools
    /\b(token|account).*sell/i       // Account selling
  ];
  
  if (userTokenIndicators.some(pattern => pattern.test(content))) {
    suspiciousFlags.push('user_token_spam_pattern');
  }
  
  // 6. Message sequence analysis (common in user token raids)
  if (userData.recentMessages.length >= 3) {
    const msgContents = userData.recentMessages.map(m => m.content);
    
    // Check for incremental messages (test1, test2, test3...)
    const incrementalPattern = msgContents.some(msg => /\w+\d+$/.test(msg));
    if (incrementalPattern) {
      suspiciousFlags.push('incremental_spam_pattern');
    }
    
    // Check for template-based messages (same structure, different words)
    const templates = msgContents.map(msg => 
      msg.replace(/\b\w+\b/g, 'WORD').replace(/\d+/g, 'NUM')
    );
    const uniqueTemplates = new Set(templates);
    if (templates.length >= 3 && uniqueTemplates.size <= 1) {
      suspiciousFlags.push('template_spam_pattern');
    }
  }
  
  // 7. Unicode and encoding tricks detection (used to bypass filters)
  const hasUnicodeAbuse = /[\u200B-\u200F\u2060\uFEFF]/g.test(message.content); // Invisible chars
  const hasLookalikeChars = /[а-я]/i.test(message.content) && /[a-z]/i.test(message.content); // Cyrillic mixed with Latin
  
  if (hasUnicodeAbuse || hasLookalikeChars) {
    suspiciousFlags.push('unicode_evasion');
  }
  
  // 5. Activity outside normal human hours (if enabled)
  const hour = new Date(now).getHours();
  if (hour >= 2 && hour <= 6) { // 2 AM - 6 AM (adjust for timezone)
    if (userData.recentMessages.length >= 5) {
      suspiciousFlags.push('unusual_activity_hours');
    }
  }
  
  // Original detection patterns
  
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

    // Advanced spam pattern detection and user token detection
    const spamType = detectSpamPattern(message);
    const userFlags = detectSuspiciousUser(message);
    
    // Detect user token spam with high severity
    const userTokenFlags = userFlags.filter(flag => 
      ['automated_timing', 'exact_timing_intervals', 'inhuman_typing_speed', 
       'user_token_spam_pattern', 'identical_message_structure', 'template_spam_pattern',
       'incremental_spam_pattern', 'unicode_evasion'].includes(flag)
    );
    
    // Immediate ban for clear user token usage
    if (userTokenFlags.length >= 2 || 
        userFlags.includes('user_token_spam_pattern') || 
        userFlags.includes('unicode_evasion')) {
      try {
        await message.delete();
        await message.guild.members.ban(message.author.id, { 
          reason: `User token/selfbot detected: ${userTokenFlags.join(', ')}`,
          deleteMessageDays: 1
        });
        await logToModlog(message.guild, `🔨 **USER TOKEN DETECTED** - Banned ${message.author.tag} (${userTokenFlags.join(', ')})`);
      } catch {}
      return;
    }
    
    // Severe timeout for suspicious automation patterns
    if (userTokenFlags.length >= 1 || userFlags.includes('automated_timing') || userFlags.includes('exact_timing_intervals')) {
      try {
        await message.delete();
        await member.timeout(1800000, `Suspected automation: ${userTokenFlags.join(', ')}`); // 30 min timeout
        await logToModlog(message.guild, `⚠️ **AUTOMATION DETECTED** - Timed out ${message.author.tag} for 30m (${userTokenFlags.join(', ')})`);
      } catch {}
      return;
    }
    
    // Handle coordinated spam or multiple flags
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

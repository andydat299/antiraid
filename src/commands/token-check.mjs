import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

export default {
  data: new SlashCommandBuilder()
    .setName('token-check')
    .setDescription('Check user token detection statistics')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption(option =>
      option.setName('user')
        .setDescription('User to check (optional)')
        .setRequired(false)
    ),
  async execute(interaction) {
    const targetUser = interaction.options.getUser('user');
    
    // Import the userSimilarity map from antiraid handler
    const { userSimilarity } = await import('../handlers/antiraid.mjs');
    
    if (targetUser) {
      const userData = userSimilarity.get(targetUser.id);
      if (!userData) {
        return interaction.reply({ 
          content: `No data found for ${targetUser.tag}`, 
          ephemeral: true 
        });
      }
      
      const now = Date.now();
      const recentMessages = userData.recentMessages.filter(msg => now - msg.timestamp < 300000);
      const messageTiming = userData.messageTiming.filter(time => now - time < 300000);
      
      let analysis = `**Analysis for ${targetUser.tag}:**\n`;
      analysis += `• Recent messages (5min): ${recentMessages.length}\n`;
      analysis += `• Message timing data: ${messageTiming.length}\n`;
      analysis += `• Join time: <t:${Math.floor(userData.joinTime / 1000)}:R>\n`;
      analysis += `• Detected patterns: ${Array.from(userData.patterns).join(', ') || 'None'}\n`;
      
      if (messageTiming.length >= 3) {
        const intervals = [];
        for (let i = 1; i < messageTiming.length; i++) {
          intervals.push(messageTiming[i] - messageTiming[i-1]);
        }
        const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        const variance = intervals.reduce((acc, interval) => acc + Math.pow(interval - avgInterval, 2), 0) / intervals.length;
        const stdDev = Math.sqrt(variance);
        
        analysis += `\n**Timing Analysis:**\n`;
        analysis += `• Average interval: ${avgInterval.toFixed(0)}ms\n`;
        analysis += `• Standard deviation: ${stdDev.toFixed(0)}ms\n`;
        analysis += `• Regularity score: ${stdDev < 100 ? '🚨 Suspicious' : '✅ Normal'}\n`;
      }
      
      return interaction.reply({ content: analysis, ephemeral: true });
    }
    
    // General statistics
    const totalTracked = userSimilarity.size;
    const now = Date.now();
    let activeUsers = 0;
    let suspiciousUsers = 0;
    
    for (const [userId, userData] of userSimilarity) {
      const recentActivity = userData.recentMessages.filter(msg => now - msg.timestamp < 300000);
      if (recentActivity.length > 0) {
        activeUsers++;
        if (userData.patterns && userData.patterns.size > 0) {
          suspiciousUsers++;
        }
      }
    }
    
    const stats = `**User Token Detection Statistics:**\n` +
                 `• Total tracked users: ${totalTracked}\n` +
                 `• Active users (5min): ${activeUsers}\n` +
                 `• Suspicious users: ${suspiciousUsers}\n` +
                 `• Detection features: Timing analysis, typing speed, pattern matching, Unicode evasion\n\n` +
                 `**Detected Patterns:**\n` +
                 `• Automated timing\n` +
                 `• Exact timing intervals\n` +
                 `• Inhuman typing speed\n` +
                 `• Template/incremental spam\n` +
                 `• Unicode evasion\n` +
                 `• User token spam patterns`;
    
    return interaction.reply({ content: stats, ephemeral: true });
  }
};

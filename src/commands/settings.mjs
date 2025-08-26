
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { getConfig, saveConfig } from '../utils/storage.mjs';

export default {
  data: new SlashCommandBuilder()
    .setName('settings')
    .setDescription('Configure anti-raid thresholds.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addIntegerOption(o => o.setName('join_surge_threshold').setDescription('Default 8'))
    .addIntegerOption(o => o.setName('join_surge_window_sec').setDescription('Default 60'))
    .addIntegerOption(o => o.setName('user_rate_window_ms').setDescription('Default 10000'))
    .addIntegerOption(o => o.setName('user_rate_max_msg').setDescription('Default 8'))
    .addIntegerOption(o => o.setName('max_links_per_msg').setDescription('Default 4'))
    .addIntegerOption(o => o.setName('max_mentions_per_msg').setDescription('Default 5'))
    .addBooleanOption(o => o.setName('block_everyone_mention').setDescription('Block @everyone/@here')),
  async execute(interaction) {
    const cfg = await getConfig(interaction.guild.id);
    const t = cfg.thresholds;
    t.joinSurgeThreshold = interaction.options.getInteger('join_surge_threshold') ?? t.joinSurgeThreshold;
    t.joinSurgeWindowSec = interaction.options.getInteger('join_surge_window_sec') ?? t.joinSurgeWindowSec;
    t.userRateWindowMs = interaction.options.getInteger('user_rate_window_ms') ?? t.userRateWindowMs;
    t.userRateMaxMsg = interaction.options.getInteger('user_rate_max_msg') ?? t.userRateMaxMsg;
    t.maxLinksPerMsg = interaction.options.getInteger('max_links_per_msg') ?? t.maxLinksPerMsg;
    t.maxMentionsPerMsg = interaction.options.getInteger('max_mentions_per_msg') ?? t.maxMentionsPerMsg;
    const block = interaction.options.getBoolean('block_everyone_mention');
    if (block !== null) t.blockEveryoneMention = block;
    await saveConfig(interaction.guild.id, cfg);
    return interaction.reply({ content: '✅ Updated thresholds.', ephemeral: true });
  }
};


import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { getConfig, saveConfig } from '../utils/storage.mjs';
import { logToModlog } from '../utils/logger.mjs';

export default {
  data: new SlashCommandBuilder()
    .setName('raidmode')
    .setDescription('Enable/disable raid mode to lock channels.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption(o => o.setName('action')
      .setDescription('on | off | status')
      .setRequired(true)
      .addChoices(
        { name: 'on', value: 'on' },
        { name: 'off', value: 'off' },
        { name: 'status', value: 'status' }
      )
    ),
  async execute(interaction) {
    const action = interaction.options.getString('action');
    const cfg = await getConfig(interaction.guild.id);
    if (action === 'status') {
      return interaction.reply({ content: `Raidmode: **${cfg.raidmode ? 'ON' : 'OFF'}**`, ephemeral: true });
    }
    const enable = action === 'on';
    cfg.raidmode = enable;
    await saveConfig(interaction.guild.id, cfg);
    await interaction.deferReply({ ephemeral: true });
    // Lock/unlock all text channels
    const everyone = interaction.guild.roles.everyone;
    for (const [id, ch] of interaction.guild.channels.cache) {
      if (!ch.isTextBased() || ch.isThread()) continue;
      try {
        await ch.permissionOverwrites.edit(everyone, { SendMessages: enable ? false : null });
      } catch {}
    }
    await logToModlog(interaction.guild, `${interaction.user.tag} set **raidmode ${enable ? 'ON' : 'OFF'}**`);
    return interaction.editReply(`Raidmode ${enable ? 'ON' : 'OFF'}. Channels ${enable ? 'locked' : 'unlocked'} for @everyone.`);
  }
};

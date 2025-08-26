
import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType } from 'discord.js';
import { getConfig, saveConfig } from '../utils/storage.mjs';

export default {
  data: new SlashCommandBuilder()
    .setName('setup-verify')
    .setDescription('Create a verify channel with a button (requires VERIFY_MEMBER_ROLE_ID).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const cfg = await getConfig(interaction.guild.id);
    cfg.verify.enabled = true;
    await saveConfig(interaction.guild.id, cfg);

    // Create channel if missing
    let ch = interaction.guild.channels.cache.find(c => c.name === 'verify-here' && c.type === ChannelType.GuildText);
    if (!ch) {
      ch = await interaction.guild.channels.create({
        name: 'verify-here',
        type: ChannelType.GuildText,
        reason: 'Verification channel'
      });
    }

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('verify_click').setLabel('Verify ✅').setStyle(ButtonStyle.Success)
    );

    await ch.send({ content: 'Nhấn nút để xác minh và nhận role!', components: [row] });
    return interaction.editReply('✅ Verification channel ready at #' + ch.name);
  }
};

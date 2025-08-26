
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { snapshotGuild } from '../utils/backup.mjs';

export default {
  data: new SlashCommandBuilder()
    .setName('backup')
    .setDescription('Snapshot cấu trúc kênh & quyền để phòng khi bị raid xoá/sửa.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    await snapshotGuild(interaction.guild, 'manual');
    return interaction.editReply('💾 Đã chụp snapshot kênh & quyền.');
  }
};

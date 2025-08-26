import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';
import { restoreGuild, readBackup } from '../utils/backup.mjs';

export default {
  data: new SlashCommandBuilder()
    .setName('restore')
    .setDescription('Khôi phục kênh & quyền từ snapshot gần nhất.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption(o => o.setName('filename').setDescription('Tên file snapshot để khôi phục').setRequired(true)),
  async execute(interaction) {
    const filename = interaction.options.getString('filename');
    if (!filename) {
      return interaction.reply({ content: 'Vui lòng cung cấp tên file snapshot.', ephemeral: true });
    }
    
    const backupPath = `./backups/${filename}`;
    const backup = readBackup(backupPath);
    if (!backup) return interaction.reply({ content: '❌ Snapshot không tồn tại.', ephemeral: true });
    await interaction.deferReply({ ephemeral: true });
    try {
      await restoreGuild(interaction.guild);
      return interaction.editReply('♻️ Đã khôi phục theo snapshot.');
    } catch (e) {
      console.error(e);
      return interaction.editReply('❌ Lỗi khi khôi phục. Kiểm tra quyền của bot và thử lại.');
    }
  }
};

import { SlashCommandBuilder } from 'discord.js';
import { snapshotGuild } from '../utils/backup.mjs';

export const data = new SlashCommandBuilder()
  .setName('snapshot')
  .setDescription('Create a backup snapshot of the guild')
  .addStringOption(option =>
    option.setName('reason')
      .setDescription('Reason for creating the snapshot')
      .setRequired(false));

export async function execute(interaction) {
  await interaction.deferReply({ ephemeral: true });
  
  try {
    const reason = interaction.options.getString('reason') || 'manual';
    const backup = await snapshotGuild(interaction.guild, reason);
    
    await interaction.editReply({
      content: `✅ Snapshot created successfully!\n**Channels:** ${backup.channels.length}\n**Categories:** ${backup.categories.length}\n**Reason:** ${reason}`
    });
  } catch (error) {
    console.error('Error creating snapshot:', error);
    await interaction.editReply({
      content: '❌ Failed to create snapshot. Check console for details.'
    });
  }
}
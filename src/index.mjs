import 'dotenv/config';
import { Client, GatewayIntentBits, Partials, Collection } from 'discord.js';
import fs from 'fs/promises';
import { ensureDefaultConfig } from './utils/storage.mjs';
import { setupAntiRaidHandlers } from './handlers/antiraid.mjs';
import { snapshotGuild } from './utils/backup.mjs';
import { logToModlog } from './utils/logger.mjs';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Channel, Partials.GuildMember]
});

client.commands = new Collection();
client.once('ready', async () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  // Auto backup scheduler
  const enabled = (process.env.AUTO_BACKUP_ENABLED ?? 'true') === 'true';
  const intervalMin = Number(process.env.AUTO_BACKUP_INTERVAL_MIN ?? 360);
  if (enabled && intervalMin > 0) {
    // Initial snapshot on boot
    try { await snapshotGuild(client.guilds.cache.first(), 'auto-on-boot'); } catch {}
    setInterval(async () => {
      try {
        for (const [id, g] of client.guilds.cache) {
          await snapshotGuild(g, 'auto-interval');
        }
      } catch (e) { console.error('Auto-backup error:', e); }
    }, Math.max(1, intervalMin) * 60 * 1000);
    try { await logToModlog(client.guilds.cache.first(), `⏲️ Auto-backup every ${intervalMin} min enabled.`); } catch {}
  }
});

// Setup anti-raid handlers
setupAntiRaidHandlers(client);

// Auto-snapshot when joining new guilds
client.on('guildCreate', async (guild) => {
  try {
    const { snapshotGuild } = await import('./utils/backup.mjs');
    await snapshotGuild(guild, 'auto-guild-join');
    console.log(`✅ Auto-snapshot created for new guild: ${guild.name}`);
  } catch (error) {
    console.error(`❌ Failed to create auto-snapshot for ${guild.name}:`, error.message);
  }
});

// Register slash commands when bot is ready
client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}!`);
  
  try {
    console.log('Started refreshing application (/) commands.');
    
    // Get all command files
    const commands = [];
    const commandFiles = await fs.readdir('./src/commands');
    
    for (const file of commandFiles) {
      if (file.endsWith('.mjs')) {
        const command = await import(`./commands/${file}`);
        if (command.data) {
          commands.push(command.data.toJSON());
        }
      }
    }
    
    // Register commands globally
    await client.application.commands.set(commands);
    console.log(`Successfully reloaded ${commands.length} application (/) commands.`);
    
    // Create initial snapshots for all guilds
    console.log('Creating initial snapshots for all guilds...');
    for (const [guildId, guild] of client.guilds.cache) {
      try {
        const { snapshotGuild } = await import('./utils/backup.mjs');
        await snapshotGuild(guild, 'auto-startup');
        console.log(`✅ Initial snapshot created for ${guild.name}`);
      } catch (error) {
        console.error(`❌ Failed to create snapshot for ${guild.name}:`, error.message);
      }
    }
    
  } catch (error) {
    console.error('Error during startup:', error);
  }
});


// Slash command router
import raidmode from './commands/raidmode.mjs';
import settings from './commands/settings.mjs';
import setupVerify from './commands/setup-verify.mjs';
import backup from './commands/backup.mjs';
import restore from './commands/restore.mjs';
import tokenCheck from './commands/token-check.mjs';

client.commands.set(raidmode.data.name, raidmode);
client.commands.set(settings.data.name, settings);
client.commands.set(setupVerify.data.name, setupVerify);
client.commands.set(backup.data.name, backup);
client.commands.set(restore.data.name, restore);
client.commands.set(tokenCheck.data.name, tokenCheck);

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand() && !interaction.isButton()) return;

  // Button for verification
  if (interaction.isButton() && interaction.customId === 'verify_click') {
    const cfg = getConfig();
    const roleId = process.env.VERIFY_MEMBER_ROLE_ID;
    if (!cfg.verify.enabled || !roleId) return interaction.reply({ content: 'Verification not configured.', ephemeral: true });
    try {
      const role = interaction.guild.roles.cache.get(roleId) || await interaction.guild.roles.fetch(roleId);
      await interaction.member.roles.add(role, 'User verified via button');
      return interaction.reply({ content: '✅ Verified! Role granted.', ephemeral: true });
    } catch (e) {
      console.error(e);
      return interaction.reply({ content: 'Could not grant role. Check my permissions & role position.', ephemeral: true });
    }
  }

  // Slash
  if (!interaction.isChatInputCommand()) return;
  const command = client.commands.get(interaction.commandName);
  if (!command) return;
  try {
    await command.execute(interaction, client);
  } catch (e) {
    console.error(e);
    const content = '❌ Error executing this command.';
    if (interaction.deferred || interaction.replied) await interaction.followUp({ content, ephemeral: true });
    else await interaction.reply({ content, ephemeral: true });
  }
});

// Anti-raid & moderation listeners
setupAntiRaidHandlers(client);

client.login(process.env.DISCORD_TOKEN);

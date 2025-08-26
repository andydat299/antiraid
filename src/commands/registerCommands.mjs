
import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import raidmode from './raidmode.mjs';
import settings from './settings.mjs';
import setupVerify from './setup-verify.mjs';
import backup from './backup.mjs';
import restore from './restore.mjs';
import tokenCheck from './token-check.mjs';

const commands = [
  raidmode.data.toJSON(), 
  settings.data.toJSON(), 
  setupVerify.data.toJSON(), 
  backup.data.toJSON(), 
  restore.data.toJSON(),
  tokenCheck.data.toJSON()
];

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    console.log('Registering slash commands...');
    await rest.put(
      Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
      { body: commands }
    );
    console.log('✅ Registered for guild', process.env.GUILD_ID);
  } catch (e) {
    console.error(e);
  }
})();

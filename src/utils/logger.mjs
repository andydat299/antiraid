
export async function logToModlog(guild, message) {
  const chId = process.env.MODLOG_CHANNEL_ID;
  if (!chId) return;
  try {
    const ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId);
    if (ch && ch.isTextBased()) await ch.send(message);
  } catch {}
}

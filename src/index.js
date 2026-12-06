import { payload } from './discord/ui.js';
import { cardMessage } from './discord/card-message.js';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Client, GatewayIntentBits as I, Partials, Events, MessageFlags } from 'discord.js';
import { Store } from './storage/store.js';
import { command } from './discord/commands.js';
import { interact } from './discord/interactions.js';
import { recordReaction, recordLeave } from './services/voice.js';
import { sync } from './services/sync.js';

const { DISCORD_TOKEN, GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !/^\d{17,20}$/.test(GUILD_ID ?? ''))
  throw new Error('Configure DISCORD_TOKEN and GUILD_ID in .env.');
const data = path.resolve(process.env.DATA_DIR || 'data');
mkdirSync(data, { recursive: true, mode: 0o700 });
const s = new Store(path.join(data, 'arena.sqlite'));
if (s.meta('guildId', GUILD_ID) !== GUILD_ID)
  throw new Error('This data directory belongs to another guild.');
s.set('guildId', GUILD_ID);
const client = new Client({
  intents: [
    I.Guilds,
    I.GuildMembers,
    I.GuildMessages,
    I.GuildMessageReactions,
    I.GuildVoiceStates,
    I.MessageContent,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  allowedMentions: { parse: [], repliedUser: false },
});
let ctx,
  timer,
  tail = Promise.resolve(),
  scheduled = false,
  stopping = false;
function run(fn) {
  const next = tail.then(fn);
  tail = next.catch((e) => console.error('[task]', e.message));
  return next;
}
function reconcile() {
  if (!ctx || scheduled || stopping) return;
  scheduled = true;
  void run(() => sync(ctx))
    .finally(() => {
      scheduled = false;
    })
    .catch(console.error);
}
client.once(Events.ClientReady, async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.channels.fetch();
  // Fetch connected members only. Avoid retaining the full guild on small hosting plans.
  ctx = { guild, s, data, ids: s.meta('ids', {}) };
  for (const vs of guild.voiceStates.cache.values())
    if (!vs.member) await guild.members.fetch(vs.id).catch(() => null);
  reconcile();
  timer = setInterval(reconcile, 3000);
  console.log('Arena Circuit ready for guild ' + guild.id);
});
client.on(Events.MessageCreate, (msg) => {
  if (
    !ctx ||
    msg.guildId !== GUILD_ID ||
    msg.author.bot ||
    (!msg.content.startsWith('+') && msg.channelId !== ctx.ids.access)
  )
    return;
  void run(() => command(ctx, msg))
    .catch((e) =>
      msg
        .reply(cardMessage(payload('Command needs attention', String(e.message).slice(0, 1000))))
        .catch(console.error),
    )
    .finally(reconcile);
});
client.on(Events.InteractionCreate, (i) => {
  if (!ctx || (!i.isButton() && !i.isModalSubmit() && !i.isAnySelectMenu())) return;
  void interact(ctx, i, run)
    .catch(async (e) => {
      const body = payload('Action needs attention', String(e.message).slice(0, 1000));
      try {
        if (i.deferred || i.replied) await i.editReply(cardMessage(body, true));
        else await i.reply(cardMessage({ ...body, flags: MessageFlags.Ephemeral }));
      } catch (err) {
        console.error('[interaction]', err.message);
      }
    })
    .finally(reconcile);
});
client.on(Events.VoiceStateUpdate, (old, state) => {
  if (!ctx || state.guild.id !== GUILD_ID || old.channelId === state.channelId) return;
  const at = Date.now();
  void run(() => recordLeave(ctx, old.channelId, state.id, at)).finally(reconcile);
});
client.on(Events.GuildMemberAdd, (member) => {
  if (ctx && member.guild.id === GUILD_ID && s.get('player', member.id)) {
    s.put('grant', { id: member.id });
    reconcile();
  }
});
for (const [event, added] of [
  [Events.MessageReactionAdd, true],
  [Events.MessageReactionRemove, false],
]) {
  client.on(event, (reaction, user) => {
    if (!ctx || user.bot || reaction.emoji.name !== '✅' || reaction.message.guildId !== GUILD_ID)
      return;
    const at = Date.now();
    void run(() => recordReaction(s, reaction.message.id, user.id, added, at)).finally(reconcile);
  });
}
client.on(Events.Error, (e) => console.error('[Discord]', e.message));
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await tail;
  await client.destroy();
  s.db.close();
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
await client.login(DISCORD_TOKEN);

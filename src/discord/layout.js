import { ChannelType as T, PermissionFlagsBits as P } from 'discord.js';
import { payload, btn, publish, board } from './ui.js';
import { accessExample } from '../services/access-example.js';
import { renderIfDue } from '../services/leaderboard.js';

export const schema = {
  arena: ['Arena Circuit', T.GuildCategory],
  active: ['Active Match', T.GuildCategory],
  control: ['Admin Control Room', T.GuildCategory],
  access: ['access', 0, 'arena'],
  updates: ['updates', 0, 'arena'],
  rules: ['how-to-play', 0, 'arena'],
  leaderboard: ['leaderboard', 0, 'arena'],
  upload: ['upload-results', 0, 'arena'],
  verification: ['results-verification', 0, 'arena'],
  report: ['player-report', 0, 'arena'],
  commands: ['cmd-use', 0, 'arena'],
  logs: ['match-logs', 0, 'arena'],
  calling: ['queue-calling', 0, 'arena'],
  join: ['JOIN QUEUE', 2, 'arena'],
  adminCmd: ['admin-cmds', 0, 'control'],
  adminLogs: ['admin-logs', 0, 'control'],
  approvals: ['access-approvals', 0, 'control'],
};
export const roleNames = { verified: 'Circuit Access', ping: 'Queue Ping', mod: 'Circuit Mod' };
export const isAdmin = (m) => m.permissions.has(P.Administrator);
export const isMod = (ctx, m) => isAdmin(m) || m.roles.cache.has(ctx.ids.mod);
export const chan = (ctx, key) => ctx.guild.channels.cache.get(ctx.ids[key]);
export function overwrites(ctx, key, parent, people = []) {
  const { guild, ids } = ctx,
    phase = ctx.s.season().phase;
  const priv =
    key === 'control' ||
    parent === 'control' ||
    key === 'active' ||
    parent === 'active' ||
    key === 'queue';
  const open =
    ['commands', 'calling'].includes(key) ||
    (key === 'access' && ['access', 'grind'].includes(phase));
  const rules = [
    {
      id: guild.id,
      allow: priv
        ? []
        : [
            P.ViewChannel,
            P.ReadMessageHistory,
            ...(open ? [P.SendMessages] : []),
            ...(key === 'access' ? [P.AttachFiles] : []),
          ],
      deny: [
        ...(priv ? [P.ViewChannel] : []),
        P.Connect,
        ...(open ? [] : [P.SendMessages]),
        P.CreatePublicThreads,
        P.CreatePrivateThreads,
        P.SendMessagesInThreads,
      ],
    },
    {
      id: guild.members.me.id,
      allow: [
        P.ViewChannel,
        P.SendMessages,
        P.ReadMessageHistory,
        P.Connect,
        P.Speak,
        P.AttachFiles,
      ],
    },
    {
      id: ids.mod,
      allow: [
        P.ViewChannel,
        P.ReadMessageHistory,
        ...(key === 'queue' || parent === 'active' ? [P.Connect] : []),
        ...(['adminCmd', 'ticket'].includes(key) ? [P.SendMessages] : []),
      ],
    },
  ];
  if (key === 'join' && phase === 'grind')
    rules.push({ id: ids.verified, allow: [P.Connect, P.ViewChannel] });
  for (const id of new Set(people))
    rules.push({
      id,
      type: 1,
      allow: [
        P.ViewChannel,
        P.ReadMessageHistory,
        P.SendMessages,
        P.AttachFiles,
        P.Connect,
        P.Speak,
        P.AddReactions,
      ],
    });
  return rules;
}
async function provision(ctx, key, candidates, create) {
  const { s, ids } = ctx,
    existing = s.get('provision', key);
  if (!existing) s.put('provision', { id: key, before: candidates.map((c) => c.id) });
  const recovered = existing ? candidates.filter((c) => !existing.before.includes(c.id)) : [];
  if (recovered.length > 1)
    throw new Error(
      'Ambiguous interrupted setup for ' + key + '. Review duplicate Discord resources.',
    );
  const resource = recovered[0] ?? (await create());
  s.tx(() => {
    ids[key] = resource.id;
    s.set('ids', ids);
    s.del('provision', key);
  });
}
export async function structure(ctx) {
  const { guild, s, ids } = ctx;
  await guild.roles.fetch();
  await guild.channels.fetch();
  for (const [key, name] of Object.entries(roleNames)) {
    if (guild.roles.cache.has(ids[key])) continue;
    await provision(
      ctx,
      key,
      [...guild.roles.cache.values()].filter((r) => r.name === name),
      () => guild.roles.create({ name, mentionable: key === 'ping' }),
    );
    if (key === 'verified') for (const p of s.all('player')) s.put('grant', { id: p.id });
  }
}
export function mappingProblems(ctx, ids) {
  const errors = [];
  const used = new Set();
  for (const [key, [name, type]] of Object.entries(schema)) {
    const c = ctx.guild.channels.cache.get(ids[key]);
    if (!c || c.type !== type) {
      errors.push(
        name +
          ' needs a ' +
          (type === 4 ? 'category' : type === 2 ? 'voice channel' : 'text channel') +
          '.',
      );
      continue;
    }
    if (used.has(c.id)) errors.push(name + ' must use its own channel.');
    used.add(c.id);
  }
  return errors;
}
export async function applyPermissions(ctx, ids) {
  // Manage only mapped channels. Categories may contain unrelated server channels.
  for (const [key, [, type, parent]] of Object.entries(schema)) {
    if (type === T.GuildCategory) continue;
    const c = ctx.guild.channels.cache.get(ids[key]);
    for (const rule of overwrites({ ...ctx, ids }, key, parent)) {
      const permissions = Object.fromEntries([
        ...(rule.allow ?? []).map((bit) => [Object.keys(P).find((k) => P[k] === bit), true]),
        ...(rule.deny ?? []).map((bit) => [Object.keys(P).find((k) => P[k] === bit), false]),
      ]);
      await c.permissionOverwrites.edit(rule.id, permissions);
    }
  }
}
export async function phasePermissions(ctx) {
  const phase = ctx.s.season().phase,
    ids = ctx.ids;
  const signature = [phase, ids.join, ids.verified, ids.access].join('/');
  if (ctx.s.meta('phasePermissions') === signature) return;
  await chan(ctx, 'join').permissionOverwrites.edit(ids.verified, { Connect: phase === 'grind' });
  await chan(ctx, 'access').permissionOverwrites.edit(ctx.guild.id, {
    SendMessages: ['access', 'grind'].includes(phase),
  });
  ctx.s.set('phasePermissions', signature);
}
export function panelBodies(ctx) {
  const items = {
    access: payload(
      'Verify your BGMI profile',
      'Send one message with your player details and an uncropped profile screenshot.',
    ),
    rules: payload(
      'How to play',
      '**1. Join the queue**\nAfter verification, join <#' +
        ctx.ids.join +
        '>. Any player can claim Host with `+roomid <id> <password>`.\n\n**2. Play your slot**\nAt 8/8, the Host makes the draft. Join your assigned BGMI slot and wait for the Host to start.\n\n**3. Submit the result**\nOne player from the winning slot uploads the scoreboard in <#' +
        ctx.ids.upload +
        '>. An approved win earns 10 points. A loss costs 5 points, down to zero.\n\n**AFK after the draft?** Use `+afk @player`. Five other players must vote within 60 seconds.',
    ),
    upload: payload(
      'Upload match result',
      'One player from the **winning slot** should select their match and attach the end-screen scoreboard. A Circuit Mod will review it.',
      btn('upload', 'Upload Result', 1),
    ),
    report: payload(
      'Report a player',
      'Select **Report Player**, select your match and the player, then describe what happened. Attach screenshots or other proof in the private ticket that opens for you and Circuit staff.',
      btn('report', 'Report Player', 4),
    ),
    calling: payload(
      'Queue calls',
      'Get a ping when players are filling a lobby. Use the button again to turn queue pings off.',
      btn('ping', 'Toggle Queue Ping'),
    ),
  };
  items.report.embeds[0]
    .setDescription('Open a private ticket with Circuit staff.')
    .addFields(
      {
        name: 'Choose the incident',
        value: 'Select the match you played, then the player involved.',
      },
      {
        name: 'Share evidence',
        value: 'Describe what happened. Add screenshots or clips inside your ticket.',
      },
    );
  items.upload.embeds[0]
    .setDescription('One player from the winning slot submits the result.')
    .addFields({
      name: 'Match evidence',
      value: 'Choose your match and attach the final scoreboard showing both slots.',
    })
    .setFooter({ text: 'Points are awarded after staff approval.' });
  const sample = accessExample(ctx);
  const example = items.access.embeds[0];
  example.addFields(
    {
      name: 'Post in this channel',
      value:
        '```text\nIGN: ' +
        (sample.ign ?? 'Your exact name') +
        '\nUID: ' +
        (sample.uid ?? 'Your permanent UID') +
        '\n```',
    },
    {
      name: 'Attach your profile',
      value:
        'Open **BGMI → Profile → Basic Info**. Attach the full screen with your IGN and UID visible.',
    },
  );
  items.access.attachments = [];
  if (sample.file) {
    example.setImage('attachment://' + sample.name);
    items.access.files = [{ attachment: sample.file, name: sample.name }];
  }
  example.setFooter({ text: 'Circuit staff review your submission before granting queue access.' });
  return items;
}
export async function panels(ctx) {
  const { s } = ctx;
  renderIfDue(ctx);
  for (const [k, b] of Object.entries(panelBodies(ctx)))
    await publish(ctx, 'panel/' + k, chan(ctx, k), b);
  await publish(
    ctx,
    'panel/leaderboard',
    chan(ctx, 'leaderboard'),
    board(ctx),
    [s.meta('rendered', 0), s.meta('boardUpdated', 0)],
    true,
  );
  const v = s.season();
  if (['checkin', 'playoffs'].includes(v.phase) || s.get('message', 'checkin/' + v.num))
    await publish(
      ctx,
      'checkin/' + v.num,
      chan(ctx, 'updates'),
      payload(
        'Season ' + v.num + ' check-in',
        v.phase === 'checkin'
          ? '**Ranks 1–64 and standby ranks 65–75**\nSelect Check In to confirm you can play in the auction and playoffs.'
          : 'Check-in closed.',
        ...(v.phase === 'checkin' ? [btn('check:' + v.num, 'Check In', 3)] : []),
      ),
    );
}

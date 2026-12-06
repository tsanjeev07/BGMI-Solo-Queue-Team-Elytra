import { ChannelType as T, PermissionFlagsBits as P } from 'discord.js';
import { payload, btn, publish, board } from './ui.js';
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
  join: ['🔊 JOIN QUEUE', 2, 'arena'],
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
      allow: priv ? [] : [P.ViewChannel, P.ReadMessageHistory],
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
  for (const [key, [name, type, parent]] of Object.entries(schema)) {
    if (guild.channels.cache.has(ids[key])) continue;
    await provision(
      ctx,
      key,
      [...guild.channels.cache.values()].filter(
        (c) => c.name === name && c.type === type && c.parentId === (ids[parent] ?? null),
      ),
      () =>
        guild.channels.create({
          name,
          type,
          parent: ids[parent],
          permissionOverwrites: overwrites(ctx, key, parent),
        }),
    );
  }
  // A replaced role has a new ID. Restore only missing managed role overwrites.
  for (const [key, [, , parent]] of Object.entries(schema)) {
    const c = chan(ctx, key);
    if (parent && c.parentId !== ids[parent])
      await c.setParent(ids[parent], { lockPermissions: false });
    for (const r of overwrites(ctx, key, parent)) {
      if (!c.permissionOverwrites.cache.has(r.id))
        await c.permissionOverwrites.create(
          r.id,
          Object.fromEntries([
            ...(r.allow ?? []).map((p) => [Object.keys(P).find((k) => P[k] === p), true]),
            ...(r.deny ?? []).map((p) => [Object.keys(P).find((k) => P[k] === p), false]),
          ]),
        );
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
export async function panels(ctx) {
  const { s } = ctx;
  renderIfDue(ctx);
  const items = {
    access: payload(
      'Request Circuit Access',
      'Send one message with two lines: IGN: your exact name and UID: your permanent BGMI UID. Attach one uncropped profile screenshot.',
    ),
    rules: payload(
      'Arena Circuit • BGMI 4v4 TDM',
      'Join JOIN QUEUE after verification. Claim Host with +roomid <id> <password>. At 8/8 the Host drafts balanced slots. Join your assigned slot in BGMI, then the Host starts the match. Winners upload the end screen. Win +10, loss −5, floor 0. After draft, use +afk @player for a 60-second vote. Five other roster votes are required.',
    ),
    upload: payload(
      'Submit match evidence',
      'A player from the winning slot can upload the end-screen scoreboard.',
      btn('upload', 'Upload Result', 1),
    ),
    report: payload(
      'Report a player',
      'Open a private ticket with Circuit staff.',
      btn('report', 'Report Player'),
    ),
    calling: payload(
      'Queue calls',
      'Use the button to opt in or out of @Queue Ping.',
      btn('ping', 'Toggle Queue Ping'),
    ),
  };
  for (const [k, b] of Object.entries(items)) await publish(ctx, 'panel/' + k, chan(ctx, k), b);
  await publish(
    ctx,
    'panel/leaderboard',
    chan(ctx, 'leaderboard'),
    board(ctx),
    s.meta('rendered', 0),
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
        v.phase === 'checkin' ? 'Top 64 and standby #65–75: check in here.' : 'Check-in closed.',
        ...(v.phase === 'checkin' ? [btn('check:' + v.num, 'Check In', 3)] : []),
      ),
    );
}

import { cardMessage } from '../discord/card-message.js';
import { Routes, OverwriteType, PermissionFlagsBits as P } from 'discord.js';
import {
  newLobby,
  eligible,
  unlock,
  clearHost,
  penalize,
  flagPatterns,
  maybeFreeze,
} from '../domain/circuit.js';
import { overwrites, chan } from '../discord/layout.js';
import { attachImage } from '../discord/pickers.js';
import { publish, queuePanel, payload, matchCard } from '../discord/ui.js';

const lobbyStates = ['queue', 'draft', 'starting'];
export const inLobby = (m) => lobbyStates.includes(m.state);
export const isQueue = (m) => m.state === 'queue' || m.state === 'draft';
export const currentLobby = (ctx, id) =>
  ctx.s.work('match').find((m) => inLobby(m) && m.players.includes(id));
const save = (ctx, m) => ctx.s.put('match', m);
async function dropVoice(ctx, id) {
  const c = ctx.guild.channels.cache.get(id);
  if (c) await c.delete('Arena Circuit cleanup');
}
async function voice(ctx, m, key, name, parent, people, limit) {
  let c = ctx.guild.channels.cache.get(m[key]);
  if (!c) {
    // A channel can exist after Discord acknowledges a create but before SQLite records its ID.
    c = ctx.guild.channels.cache.find(
      (x) => x.parentId === ctx.ids[parent] && x.name === name && x.isVoiceBased(),
    );
    c ??= await ctx.guild.channels.create({
      name,
      type: 2,
      parent: ctx.ids[parent],
      userLimit: limit,
      permissionOverwrites: overwrites(ctx, parent === 'active' ? 'slot' : 'queue', parent, people),
    });
    m[key] = c.id;
    save(ctx, m);
  }
  return c;
}
async function queueVC(ctx, m) {
  return voice(ctx, m, 'vc', '🔊 Queue Match ' + m.number, 'arena', m.players, 8);
}
export async function join(ctx, member) {
  const { s } = ctx,
    id = member.id;
  if (member.voice.channelId !== ctx.ids.join) return;
  if (
    s.season().phase !== 'grind' ||
    !eligible(s, id) ||
    !member.roles.cache.has(ctx.ids.verified)
  ) {
    await member.voice.disconnect('Queue access unavailable');
    return;
  }
  let m = currentLobby(ctx, id);
  if (m && !isQueue(m)) {
    await member.voice.disconnect();
    return;
  }
  if (!m) {
    m = s.work('match').find((x) => x.state === 'queue' && x.players.length < 8);
    s.tx(() => {
      m ??= newLobby(s);
      m.players.push(id);
      save(ctx, m);
    });
  }
  const c = await queueVC(ctx, m);
  await c.permissionOverwrites.edit(member, {
    ViewChannel: true,
    Connect: true,
    Speak: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AddReactions: true,
  });
  if (member.voice.channelId === ctx.ids.join) {
    await member.voice.setChannel(c);
    const notice = await c.send(
      cardMessage({
        content: s.player(id).ign + ' joined · ' + m.players.length + '/8 players',
        allowedMentions: { parse: [] },
      }),
    );
    s.put('temporaryNotice', { id: notice.id, channel: c.id, expires: Date.now() + 10000 });
    setTimeout(
      () =>
        notice.delete().catch((err) => {
          if (![10003, 10008].includes(err.code)) console.error('[queue notice]', err.message);
        }),
      10000,
    ).unref();
  }
}
async function vote(ctx, m, c, now) {
  if (!m.vote) return;
  const v = m.vote;
  const messageId = await publish(
    ctx,
    'vote/' + v.id,
    c,
    payload(
      'AFK vote',
      'Target: <@' +
        v.target +
        '> • Five other roster members must use the check-mark reaction by <t:' +
        Math.floor(v.until / 1000) +
        ':T>.',
    ),
  );
  if (!v.seeded || v.message !== messageId) {
    const msg = await c.messages.fetch(messageId);
    await msg.react('✅');
    v.seeded = true;
    v.message = messageId;
    save(ctx, m);
  }
  if (now < v.until && !ctx.restoredVotes?.has(v.id)) {
    const msg = await c.messages.fetch(messageId),
      yes = await msg.reactions.resolve('✅')?.users.fetch();
    v.yes = m.players.filter((id) => id !== v.target && yes?.has(id));
    save(ctx, m);
    (ctx.restoredVotes ??= new Set()).add(v.id);
  }
  const passed = m.players.filter((id) => id !== v.target && v.yes?.includes(id)).length >= 5;
  if (!passed && now < v.until) return;
  if (passed) {
    ctx.s.tx(() => penalize(ctx.s, m, v.target, 'AFK', now));
    const member = ctx.guild.members.cache.get(v.target);
    if (member?.voice.channelId === c.id) await member.voice.disconnect('AFK vote passed');
  } else if (now >= v.until) {
    delete m.vote;
    save(ctx, m);
  }
  if (!m.vote) ctx.restoredVotes?.delete(v.id);
  if (!m.vote)
    await publish(
      ctx,
      'vote/' + v.id,
      c,
      payload('AFK vote closed', passed ? 'Vote passed.' : 'Vote expired.'),
    );
}
async function liveLobby(ctx, m, now) {
  const c = await queueVC(ctx, m);
  if (m.vote) await vote(ctx, m, c, now);
  const previous = [...m.players];
  let changed = false;
  for (const member of c.members.values()) {
    if (!m.players.includes(member.id) || !eligible(ctx.s, member.id))
      await member.voice.disconnect('Queue restriction');
  }
  for (const id of previous) {
    const member = ctx.guild.members.cache.get(id);
    if (member?.voice.channelId === ctx.ids.join) continue;
    if (member?.voice.channelId === c.id && eligible(ctx.s, id)) {
      if (m.grace[id]) {
        delete m.grace[id];
        changed = true;
      }
      continue;
    }
    if (m.host === id) {
      clearHost(m);
      changed = true;
    }
    if (!eligible(ctx.s, id)) {
      m.players = m.players.filter((x) => x !== id);
      if (m.state === 'draft') unlock(m);
      changed = true;
      continue;
    }
    if (m.state === 'draft' || m.grace[id]) {
      if (!m.grace[id]) {
        m.grace[id] = now + 60000;
        changed = true;
      } else if (m.grace[id] <= now) {
        ctx.s.tx(() => penalize(ctx.s, m, id, 'Draft dodge', now));
        changed = true;
      }
    } else {
      m.players = m.players.filter((x) => x !== id);
      changed = true;
    }
  }
  if (changed) save(ctx, m);
  if (!m.players.length) {
    m.state = 'cancelled';
    save(ctx, m);
    await cleanup(ctx, m);
    return;
  }
  for (const ow of c.permissionOverwrites.cache.values()) {
    if (
      ow.type === OverwriteType.Member &&
      ow.id !== ctx.guild.members.me.id &&
      !m.players.includes(ow.id)
    )
      await ow.delete();
  }
  const status =
    m.state === 'draft'
      ? 'Draft ready • ' + m.players.length + '/8'
      : 'Waiting for players ' + m.players.length + '/8';
  if (m.status !== status || m.statusChannel !== c.id) {
    await ctx.guild.client.rest.put(Routes.channelVoiceStatus(c.id), { body: { status } });
    m.status = status;
    m.statusChannel = c.id;
    save(ctx, m);
  }
  await publish(ctx, 'queue/' + m.id, c, queuePanel(m));
}
async function starting(ctx, m) {
  for (const i of [0, 1]) {
    const c = await voice(
      ctx,
      m,
      'slot' + i,
      '🔊 Match ' + m.id + ' | Slot ' + (i + 1),
      'active',
      m.slots[i],
      4,
    );
    for (const id of m.slots[i]) {
      const member = ctx.guild.members.cache.get(id);
      if (member?.voice.channelId === m.vc) await member.voice.setChannel(c);
    }
  }
  ctx.s.tx(() => {
    m.state = 'playing';
    m.started = Date.now();
    save(ctx, m);
    const p = ctx.s.player(m.host);
    p.hosted++;
    ctx.s.put('player', p);
    flagPatterns(ctx.s, m);
  });
}
async function cleanup(ctx, m) {
  if (m.vc) {
    await dropVoice(ctx, m.vc);
    delete m.vc;
    save(ctx, m);
  }
  if (m.state === 'cancelled') {
    for (const k of ['slot0', 'slot1']) {
      await dropVoice(ctx, m[k]);
      delete m[k];
    }
    save(ctx, m);
    return;
  }
  const empty = ['slot0', 'slot1'].every((k) => !ctx.guild.channels.cache.get(m[k])?.members.size);
  if (!empty) {
    if (m.emptySince) {
      delete m.emptySince;
      save(ctx, m);
    }
    return;
  }
  if (!m.slot0 && !m.slot1) return;
  if (!m.emptySince) {
    m.emptySince = Date.now();
    save(ctx, m);
    return;
  }
  if (Date.now() - m.emptySince < 180000) return;
  for (const k of ['slot0', 'slot1']) {
    await dropVoice(ctx, m[k]);
    delete m[k];
    save(ctx, m);
  }
}
export function recordReaction(s, message, user, added, at = Date.now()) {
  const m = s
    .work('match')
    .find((m) => m.vote && s.get('message', 'vote/' + m.vote.id)?.message === message);
  if (!m || at > m.vote.until || user === m.vote.target || !m.players.includes(user)) return;
  const yes = new Set(m.vote.yes ?? []);
  if (added) yes.add(user);
  else yes.delete(user);
  m.vote.yes = [...yes];
  s.put('match', m);
}
export function recordLeave(ctx, channel, id, at) {
  const m = ctx.s
    .work('match')
    .find((m) => isQueue(m) && m.vc === channel && m.players.includes(id));
  if (!m) return;
  if (m.host === id) clearHost(m);
  if (m.state === 'draft') m.grace[id] ??= at + 60000;
  else m.players = m.players.filter((p) => p !== id);
  save(ctx, m);
}
export async function syncVoice(ctx, m) {
  if (isQueue(m)) await liveLobby(ctx, m, Date.now());
  else {
    if (m.state === 'starting') await starting(ctx, m);
    if (m.vc || m.slot0 || m.slot1) await cleanup(ctx, m);
    if (m.started) {
      const message = matchCard(m);
      if (m.state === 'complete') attachImage(ctx, message, m.result.evidence);
      await publish(ctx, 'log/' + m.id, chan(ctx, 'logs'), message);
    }
  }
}
export function cancelMatch(ctx, m, actor) {
  if (!m || !['queue', 'draft', 'starting', 'playing', 'review'].includes(m.state))
    throw new Error('No open lobby or match for that ID.');
  m.state = 'cancelled';
  delete m.vote;
  m.grace = {};
  save(ctx, m);
  ctx.s.notice('adminLogs', '<@' + actor + '> force-cancelled ' + m.id);
  maybeFreeze(ctx.s);
}

export async function repairVoice(ctx, m) {
  if (!inLobby(m) && !m.slot0 && !m.slot1) return;
  const fix = async (c, key, parent, people) => {
    for (const perm of overwrites(ctx, key, parent, people)) {
      if (c.permissionOverwrites.cache.has(perm.id)) continue;
      const options = {};
      for (const bit of perm.allow ?? []) options[Object.keys(P).find((k) => P[k] === bit)] = true;
      for (const bit of perm.deny ?? []) options[Object.keys(P).find((k) => P[k] === bit)] = false;
      await c.permissionOverwrites.create(perm.id, options, {
        type: perm.id === ctx.guild.id || Object.values(ctx.ids).includes(perm.id) ? 0 : 1,
      });
    }
  };
  if (isQueue(m)) await fix(await queueVC(ctx, m), 'queue', 'arena', m.players);
  if (
    m.state === 'starting' ||
    m.state === 'cancelled' ||
    (m.emptySince && Date.now() - m.emptySince >= 180000)
  )
    return;
  for (const i of [0, 1]) {
    if (!m['slot' + i]) continue;
    const c = await voice(
      ctx,
      m,
      'slot' + i,
      '🔊 Match ' + m.id + ' | Slot ' + (i + 1),
      'active',
      m.slots[i],
      4,
    );
    await fix(c, 'slot', 'active', m.slots[i]);
  }
}

import { existsSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Collection } from 'discord.js';
import { Store } from '../src/storage/store.js';
import { schema } from '../src/discord/layout.js';
import { applyMapping, adminAction } from '../src/discord/admin.js';
import { command } from '../src/discord/commands.js';
import { payload, publish } from '../src/discord/ui.js';
import { interact } from '../src/discord/interactions.js';
import { sync } from '../src/services/sync.js';
import { recordReaction } from '../src/services/voice.js';
import { verify, submitResult } from '../src/domain/circuit.js';

function server(t) {
  let seq = 1000;
  const uid = () => String(++seq);
  const guild = {
    id: uid(),
    client: { rest: { put: async () => {} } },
    roles: { cache: new Collection() },
    channels: { cache: new Collection() },
    members: { cache: new Collection(), me: { id: uid() } },
  };
  guild.members.fetch = async (id) => guild.members.cache.get(id);
  guild.roles.fetch = async () => guild.roles.cache;
  guild.channels.fetch = async () => guild.channels.cache;
  guild.roles.create = async ({ name }) => {
    const r = { id: uid(), name };
    guild.roles.cache.set(r.id, r);
    return r;
  };
  guild.channels.create = async (spec) => {
    const c = {
      id: uid(),
      ...spec,
      parentId: spec.parent ?? null,
      members: new Collection(),
      messages: { cache: new Collection() },
      permissionOverwrites: { cache: new Collection() },
    };
    for (const r of spec.permissionOverwrites ?? []) c.permissionOverwrites.cache.set(r.id, r);
    c.permissionOverwrites.edit = async (target, bits) => {
      const id = target.id ?? target;
      c.permissionOverwrites.cache.set(id, { id, ...bits });
    };
    c.permissionOverwrites.create = c.permissionOverwrites.edit;
    c.isVoiceBased = () => c.type === 2;
    c.setParent = async (id) => {
      c.parentId = id;
    };
    c.delete = async () => guild.channels.cache.delete(c.id);
    c.send = async (body) => {
      const msg = {
        id: uid(),
        body,
        delete: async () => c.messages.cache.delete(msg.id),
        pin: async () => {
          msg.pinned = true;
        },
        react: async () => {},
        reactions: { resolve: () => null },
      };
      c.messages.cache.set(msg.id, msg);
      return msg;
    };
    c.messages.fetch = async (target) => {
      const m = c.messages.cache.get(target?.message ?? target);
      if (!m) throw Object.assign(new Error('Missing message'), { code: 10008 });
      return m;
    };
    c.messages.delete = async (id) => c.messages.cache.delete(id);
    c.messages.edit = async (id, body) => {
      const m = await c.messages.fetch(id);
      m.body = body;
      return m;
    };
    guild.channels.cache.set(c.id, c);
    return c;
  };
  function member(admin = false) {
    const m = {
      id: uid(),
      guild,
      roles: { cache: new Collection() },
      permissions: { has: () => admin },
      voice: { channelId: null },
    };
    m.roles.add = async (id) => m.roles.cache.set(id, true);
    m.voice.setChannel = async (c) => {
      guild.channels.cache.get(m.voice.channelId)?.members.delete(m.id);
      m.voice.channelId = c?.id ?? null;
      c?.members.set(m.id, m);
    };
    m.voice.disconnect = () => m.voice.setChannel(null);
    guild.members.cache.set(m.id, m);
    return m;
  }
  const data = mkdtempSync(path.join(tmpdir(), 'arena-discord-')),
    s = new Store(path.join(data, 'test.sqlite'));
  t.after(() => {
    s.db.close();
    rmSync(data, { recursive: true, force: true });
  });
  const ctx = { s, guild, data, ids: {} };
  async function mapChannels() {
    const ids = {};
    for (const [key, [name, type, parent]] of Object.entries(schema)) {
      const c = await guild.channels.create({ name, type, parent: ids[parent] });
      ids[key] = c.id;
    }
    s.set('mappingDraft', ids);
    await applyMapping(ctx);
    await sync(ctx);
  }
  function send(m, channelId, content) {
    return command(ctx, {
      member: m,
      author: m,
      guildId: guild.id,
      channelId,
      content,
      reply: async (b) => b,
      react: async () => {},
      delete: async () => {},
    });
  }
  function click(m, customId, message) {
    const c = guild.channels.cache.get(message.channel);
    return interact(
      ctx,
      {
        guildId: guild.id,
        member: m,
        user: m,
        message: { id: message.message, author: guild.members.me },
        channelId: c.id,
        channel: c,
        customId: 'ac:' + customId,
        isButton: () => true,
        deferReply: async () => {},
        editReply: async () => {},
      },
      async (fn) => fn(),
    );
  }
  return { ctx, member, send, click, mapChannels };
}

test('server bootstrap, role checks, 8-player queue, host buttons, approval and repair through normal handlers', async (t) => {
  const { ctx, member, send, click, mapChannels } = server(t),
    { s, guild, ids } = ctx,
    admin = member(true);
  writeFileSync(
    path.join(ctx.data, 'access-example.json'),
    JSON.stringify({ ign: 'TestPlayer', uid: '1234567890' }),
  );
  writeFileSync(path.join(ctx.data, 'bgmi-profile-example.webp'), 'test fixture');
  await send(admin, 'bootstrap', '+setup');
  assert.equal(guild.channels.cache.size, 0);
  await mapChannels();
  function posted(key) {
    const ref = s.get('message', key);
    return guild.channels.cache.get(ref.channel).messages.cache.get(ref.message).body;
  }
  const access = posted('panel/access');
  const sections = access.components[0].components;
  assert.ok(sections.some((c) => c.content?.includes('IGN: TestPlayer\nUID: 1234567890')));
  assert.equal(
    sections.find((c) => c.type === 12).items[0].media.url,
    'attachment://' + access.files[0].name,
  );
  assert.ok(existsSync(access.files[0].attachment));
  const channels = guild.channels.cache.size;
  assert.equal(channels, 17);
  assert.equal(guild.roles.cache.size, 3);
  await assert.rejects(() => send(admin, ids.adminCmd, '+setup'), /repair/);
  const oldRules = ids.rules,
    oldLeaderboard = s.get('message', 'panel/leaderboard'),
    initialId = oldLeaderboard.message;
  guild.channels.cache.delete(oldRules);
  guild.channels.cache.get(ids.leaderboard).messages.cache.delete(initialId);
  await send(admin, ids.adminCmd, '+repair');
  assert.equal(guild.channels.cache.size, channels - 1);
  const replacement = await guild.channels.create({
    name: 'rules-replacement',
    type: 0,
    parent: ids.arena,
  });
  s.set('mappingDraft', { rules: replacement.id });
  await applyMapping(ctx);
  await send(admin, ids.adminCmd, '+repair');
  assert.equal(guild.channels.cache.size, channels);
  assert.notEqual(ids.rules, oldRules);
  assert.notEqual(s.get('message', 'panel/leaderboard').message, initialId);
  assert.equal(guild.roles.cache.size, 3);
  await send(admin, ids.adminCmd, '+startseason 1');
  await send(admin, ids.adminCmd, '+startlb');
  const team = [];
  for (let n = 0; n < 8; n++) {
    const p = member();
    team.push(p);
    verify(s, p.id, 'Player ' + n, String(900000 + n));
    await p.roles.add(ids.verified);
    await p.voice.setChannel(guild.channels.cache.get(ids.join));
    await sync(ctx);
    if (!n) await send(p, p.voice.channelId, '+roomid 12345 pass');
  }
  let m = s.get('match', 'S1-001');
  assert.equal(m.players.length, 8);
  assert.equal(m.host, team[0].id);
  const queue = s.get('message', 'queue/' + m.id);
  await assert.rejects(() => click(team[1], 'draft:' + m.id, queue), /Host/);
  await click(team[0], 'draft:' + m.id, queue);
  await sync(ctx);
  await assert.rejects(() => click(team[0], 'cancel:' + m.id, queue), /permission/);
  await click(team[0], 'start:' + m.id, queue);
  await sync(ctx);
  m = s.get('match', m.id);
  assert.equal(m.state, 'playing');
  assert.equal(guild.channels.cache.has(queue.channel), false);
  assert.equal(guild.channels.cache.get(m.slot0).members.size, 4);
  assert.equal(guild.channels.cache.get(m.slot1).members.size, 4);
  assert.equal(s.player(team[0].id).hosted, 1);
  for (const p of team) await p.voice.disconnect();
  m.emptySince = Date.now() - 181000;
  s.put('match', m);
  await sync(ctx);
  m = s.get('match', m.id);
  assert.equal(m.slot0, undefined);
  assert.equal(m.state, 'playing');
  await send(admin, ids.adminCmd, '+stoplb');
  submitResult(s, m, m.slots[0][0], 'score.png');
  await sync(ctx);
  const reviewKey = 'review/' + m.id + '/1';
  const review = s.get('message', reviewKey);
  const result = posted(reviewKey).components[0].components;
  assert.equal(
    result.find((c) => c.content?.includes('Claimed winner')).content.split('\n').length,
    5,
  );
  assert.equal(result.find((c) => c.type === 12).items[0].media.url, 'attachment://score.png');
  await assert.rejects(() => click(team[0], 'yes:' + m.id + ':1', review), /permission/);
  await click(admin, 'yes:' + m.id + ':1', review);
  await sync(ctx);
  assert.equal(s.season().phase, 'checkin');
  const approved = posted(reviewKey).components[0].components;
  assert.ok(approved.some((c) => c.content?.includes('Slot 1  •  Winner')));
  assert.ok(!approved.some((c) => c.type === 1));
  assert.equal(s.player(m.slots[0][0]).points, 10);
  assert.equal(s.get('match', m.id).state, 'complete');
  await assert.rejects(() => click(admin, 'yes:' + m.id + ':1', review), /already/);
});

test('AFK quorum reopens one slot, disconnects the target, and allows only one refund', async (t) => {
  const { ctx, member, send, click, mapChannels } = server(t);
  const { s, guild, ids } = ctx,
    admin = member(true);
  await send(admin, 'bootstrap', '+setup');
  assert.equal(guild.channels.cache.size, 0);
  await mapChannels();
  await send(admin, ids.adminCmd, '+startseason 1');
  await send(admin, ids.adminCmd, '+startlb');
  const team = [];
  for (let n = 0; n < 8; n++) {
    const p = member();
    team.push(p);
    verify(s, p.id, 'Player ' + n, String(900000 + n));
    await p.roles.add(ids.verified);
    await p.voice.setChannel(guild.channels.cache.get(ids.join));
    await sync(ctx);
  }
  const m = s.get('match', 'S1-001'),
    target = team[7];
  s.updatePoints(target.id, 10);
  await send(team[0], m.vc, '+roomid 1234 pass');
  await click(team[0], 'draft:' + m.id, s.get('message', 'queue/' + m.id));
  await send(team[1], m.vc, '+afk <@' + target.id + '>');
  await sync(ctx);
  const vote = s.get('match', m.id).vote,
    msg = s.get('message', 'vote/' + vote.id);
  for (const p of team.slice(0, 4)) recordReaction(s, msg.message, p.id, true);
  await sync(ctx);
  assert.equal(s.get('match', m.id).state, 'draft');
  recordReaction(s, msg.message, team[4].id, true);
  await sync(ctx);
  assert.equal(s.get('match', m.id).state, 'queue');
  assert.equal(s.get('match', m.id).players.length, 7);
  assert.equal(target.voice.channelId, null);
  assert.equal(s.player(target.id).points, 5);
  await send(admin, ids.adminCmd, '+clearafk <@' + target.id + '>');
  assert.equal(s.player(target.id).points, 10);
  await assert.rejects(
    () => send(admin, ids.adminCmd, '+clearafk <@' + target.id + '>'),
    /No refundable/,
  );
});

test('access cleanup waits for successful private forwarding and keeps profile evidence', async (t) => {
  const { ctx, mapChannels, click, member } = server(t);
  await mapChannels();
  const { s, guild, ids } = ctx,
    player = member(),
    admin = member(true);
  const access = guild.channels.cache.get(ids.access),
    approvals = guild.channels.cache.get(ids.approvals);
  let deleted = false;
  access.messages.cache.set('original', {
    id: 'original',
    author: player,
    delete: async () => {
      deleted = true;
    },
  });
  s.put('access', {
    id: 'original',
    sourceChannel: access.id,
    player: player.id,
    ign: 'Test',
    uid: '1234567',
    image: 'profile.png',
    state: 'pending',
  });
  const send = approvals.send;
  approvals.send = async () => {
    throw new Error('Simulated upload failure');
  };
  assert.deepEqual(await sync(ctx), ['Simulated upload failure']);
  assert.equal(deleted, false);
  approvals.send = send;
  await sync(ctx);
  assert.equal(deleted, true);
  await click(admin, 'accessyes:original', s.get('message', 'access/original'));
  assert.equal(s.player(player.id).profileImage, 'profile.png');
});
test('admin testing is restricted and operates independently of production records', async (t) => {
  const { ctx, member } = server(t);
  const responses = [];
  const i = { member: member(true), reply: async (data) => responses.push(data) };
  await adminAction(ctx, i, 'queue');
  await adminAction(ctx, i, 'result');
  assert.equal(responses.length, 2);
  assert.deepEqual(ctx.s.all('player'), []);
  assert.deepEqual(ctx.s.all('match'), []);
  await assert.rejects(
    () => adminAction(ctx, { ...i, member: member() }, 'result'),
    /Administrator/,
  );
});

test('admin preview and permission feedback keep content and controls inside a Discord card', async (t) => {
  const { ctx, member, mapChannels } = server(t);
  await mapChannels();
  let message;
  const i = {
    member: member(true),
    reply: async (b) => {
      message = b;
    },
    update: async (b) => {
      message = b;
    },
  };
  await adminAction(ctx, i, 'map');
  assert.ok(message.flags & 32768);
  assert.ok(message.flags & 64);
  assert.equal(message.components.length, 1);
  const container = message.components[0];
  assert.equal(container.type, 17);
  assert.ok(container.components.some((c) => c.type === 1));
  const c = ctx.guild.channels.cache.get(ctx.ids.approvals);
  c.permissionOverwrites.cache.set('123', { id: '123', type: 0, allow: { has: () => true } });
  await adminAction(ctx, i, 'check');
  assert.ok(message.components[0].components.some((c) => c.content?.includes('<@&123>')));
  assert.equal(message.content, undefined);
});

test('uploaded access screenshot appears inside the same panel after reconciliation', async (t) => {
  const { ctx, member, mapChannels } = server(t);
  await mapChannels();
  const original = ctx.s.get('message', 'panel/access');
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  t.mock.method(globalThis, 'fetch', async () => new Response(png));
  const file = { url: 'https://cdn.discordapp.com/attachments/test/example.png', size: png.length };
  let preview;
  const interaction = {
    member: member(true),
    deferReply: async () => {},
    editReply: async (m) => {
      preview = m;
    },
    fields: {
      getTextInputValue: (key) => (key === 'ign' ? 'ExamplePlayer' : '9876543210'),
      getUploadedFiles: () => ({ first: () => file }),
    },
  };
  await adminAction(ctx, interaction, 'saveExample', null, (fn) => fn());
  const saved = ctx.s.meta('accessExample');
  assert.equal(
    preview.components[0].components.find((c) => c.type === 12).items[0].media.url,
    'attachment://' + saved.image,
  );
  assert.ok(existsSync(preview.files[0].attachment));
  await sync(ctx);
  const ref = ctx.s.get('message', 'panel/access');
  assert.equal(original.message, ref.message);
  const posted = ctx.guild.channels.cache.get(ref.channel).messages.cache.get(ref.message).body;
  assert.ok(posted.components[0].components.some((c) => c.content?.includes('9876543210')));
  assert.equal(posted.files[0].name, saved.image);
});

test('season announcements give a mapped action, upgrade old cards in place and open one check-in', async (t) => {
  const { ctx, mapChannels, member, send } = server(t);
  await mapChannels();
  const admin = member(true),
    { s, guild, ids } = ctx,
    ch = guild.channels.cache.get(ids.updates);
  await send(admin, ids.adminCmd, '+startseason 1');
  await sync(ctx);
  const posted = () => [...ch.messages.cache.values()].map((m) => m.body.components[0].components);
  const entry = posted().find((items) =>
    items.some((c) => c.content?.includes('Player registration is open')),
  );
  assert.ok(entry.some((c) => c.type === 1 && c.components[0].url.endsWith('/' + ids.access)));
  await send(admin, ids.adminCmd, '+startlb');
  await sync(ctx);
  const ranked = posted().find((items) =>
    items.some((c) => c.content?.includes('Ranked queue is open')),
  );
  assert.deepEqual(
    ranked.find((c) => c.type === 1).components.map((b) => b.url.split('/').at(-1)),
    [ids.join, ids.leaderboard],
  );
  const old = await publish(ctx, 'notice/legacy', ch, {
    ...payload('Season update', 'Season 1 • grind'),
    allowedMentions: { parse: [], users: [], roles: [] },
  });
  const count = ch.messages.cache.size;
  s.set('seasonCardsUpdated', false);
  await sync(ctx);
  await sync(ctx);
  assert.equal(ch.messages.cache.size, count);
  assert.match(JSON.stringify(ch.messages.cache.get(old).body), /Ranked queue is open/);
  await send(admin, ids.adminCmd, '+stoplb');
  await sync(ctx);
  assert.equal(ch.messages.cache.size, count + 1);
  assert.match(JSON.stringify(posted().at(-1)), /ac:check:1/);
});

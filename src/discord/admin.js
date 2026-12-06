import { ChannelSelectMenuBuilder, MessageFlags, PermissionFlagsBits as P } from 'discord.js';
import { requireThat as check, Store } from '../storage/store.js';
import { split, verify, submitResult, decide } from '../domain/circuit.js';
import {
  schema,
  structure,
  mappingProblems,
  applyPermissions,
  isAdmin,
  panelBodies,
} from './layout.js';
import { select } from './pickers.js';
import { btn, row, payload, queuePanel } from './ui.js';

export function adminPanel() {
  const data = payload(
    'Arena Circuit administration',
    'Map existing channels, check settings, or run a private test with sample players.',
    btn('admin:map', 'Channel mapping'),
    btn('admin:check', 'Check mapping'),
    btn('admin:previews', 'Preview panels'),
  );
  data.components.push(
    row(
      btn('admin:queue', 'Test queue and draft'),
      btn('admin:result', 'Test results and reports'),
    ),
  );
  return data;
}
function draft(ctx) {
  return { ...ctx.ids, ...ctx.s.meta('mappingDraft', {}) };
}
function mappingPanel(ctx) {
  const ids = draft(ctx);
  const data = payload(
    'Channel mapping',
    Object.entries(schema)
      .map(
        ([key, [name]]) => name + '  •  ' + (ids[key] ? '<#' + ids[key] + '>' : 'Choose a channel'),
      )
      .join('\n'),
  );
  data.components.push(
    row(
      select(
        'admin:purpose',
        'Choose a channel purpose',
        Object.entries(schema).map(([key, [name]]) => ({ label: name, value: key })),
      ),
    ),
  );
  data.components.push(
    row(btn('admin:apply', 'Apply mapping', 1), btn('admin:check', 'Check mapping')),
  );
  return data;
}
export async function applyMapping(ctx) {
  const ids = draft(ctx),
    errors = mappingProblems(ctx, ids);
  check(!errors.length, errors.join('\n'));
  await structure(ctx);
  for (const k of ['mod', 'verified', 'ping']) ids[k] = ctx.ids[k];
  // Additional per-role or per-member grants override an everyone deny in Discord.
  for (const key of ['approvals', 'adminLogs', 'adminCmd']) {
    const c = ctx.guild.channels.cache.get(ids[key]);
    for (const ow of c.permissionOverwrites.cache.values()) {
      if (
        [ctx.guild.id, ids.mod, ctx.guild.members.me.id].includes(ow.id) ||
        !ow.allow?.has?.(P.ViewChannel)
      )
        continue;
      const administrator = ctx.guild.roles.cache.get(ow.id)?.permissions.has(P.Administrator);
      check(
        administrator,
        'Remove the additional View Channel grant from ' +
          c.name +
          ' before mapping staff records there.',
      );
    }
  }
  await applyPermissions(ctx, ids);
  ctx.s.tx(() => {
    if (ctx.ids.approvals !== ids.approvals) {
      for (const a of ctx.s.all('access'))
        if (a.state === 'pending') ctx.s.put('access', { ...a, synced: false });
    }
    Object.assign(ctx.ids, ids);
    ctx.s.set('ids', ctx.ids);
    ctx.s.set('mappingDraft', {});
    ctx.s.set('phasePermissions', null);
    ctx.s.set('configured', true);
    ctx.s.set('setupStarted', true);
  });
}
function testMatch(action) {
  const s = new Store(':memory:');
  try {
    const ids = Array.from({ length: 8 }, (_, i) => String(i + 1));
    for (const id of ids) verify(s, id, 'Sample ' + id, '100000' + id);
    const m = {
      id: 'TEST-001',
      host: '1',
      number: 1,
      players: ids,
      grace: {},
      slots: split(ids, () => 0),
      state: 'playing',
      room: 'DEMO',
      started: Date.now(),
      season: 1,
    };
    if (action === 'queue') {
      const data = queuePanel({ ...m, state: 'draft' });
      data.components = [];
      data.embeds[0]
        .setDescription('Private test • Sample lobby at 8/8')
        .setFooter({ text: 'Balanced split completed. Four sample players per slot.' });
      const fields = data.embeds[0].data.fields;
      for (const f of fields) f.value = f.value.replace(/<@(\d+)>/g, 'Sample $1');
      return data;
    }
    s.put('match', m);
    s.tx(() => {
      submitResult(s, m, m.slots[0][0], 'demo.png');
      decide(s, m, 1, 'tester', null);
    });
    const data = payload('Result and report test', 'Sample match TEST-001 • Slot 1 approved.');
    data.embeds[0].addFields(
      {
        name: 'Scoring',
        value:
          'Winning player: ' +
          s.player(m.slots[0][0]).points +
          ' points. Losing player: ' +
          s.player(m.slots[1][0]).points +
          ' points.',
      },
      {
        name: 'Report preview',
        value:
          'Match TEST-001\nReported player: Sample ' + m.slots[1][0] + '\nReason: Sample incident.',
      },
    );
    return data;
  } finally {
    s.db.close();
  }
}
export async function adminAction(ctx, i, key, more, run) {
  check(isAdmin(i.member), 'Administrator permission required.');
  if (key === 'queue' || key === 'result')
    return i.reply({ ...testMatch(key), flags: MessageFlags.Ephemeral });
  if (key === 'previews') {
    const data = payload('Panel previews', 'Choose a player panel.');
    data.components = [
      row(
        select(
          'admin:preview',
          'Select panel',
          Object.keys(panelBodies(ctx)).map((k) => ({ label: schema[k][0], value: k })),
        ),
      ),
    ];
    return i.reply({ ...data, flags: MessageFlags.Ephemeral });
  }
  if (key === 'preview') {
    const data = panelBodies(ctx)[i.values[0]];
    data.components = [];
    return i.update(data);
  }
  if (key === 'check') {
    const errors = mappingProblems(ctx, draft(ctx));
    return i.reply({
      content: errors.join('\n') || 'All channel mappings exist and have the correct types.',
      flags: MessageFlags.Ephemeral,
    });
  }
  if (key === 'map') return i.reply({ ...mappingPanel(ctx), flags: MessageFlags.Ephemeral });
  if (key === 'purpose') {
    const purpose = i.values[0],
      [name, type] = schema[purpose];
    return i.update({
      embeds: [],
      content: 'Select the existing channel for ' + name + '.',
      components: [
        row(
          new ChannelSelectMenuBuilder()
            .setCustomId('ac:admin:channel:' + purpose)
            .setChannelTypes(type),
        ),
      ],
    });
  }
  if (key === 'channel') {
    check(
      Object.hasOwn(schema, more) &&
        ctx.guild.channels.cache.get(i.values[0])?.type === schema[more][1],
      'Invalid channel type.',
    );
    await run(() =>
      ctx.s.set('mappingDraft', { ...ctx.s.meta('mappingDraft', {}), [more]: i.values[0] }),
    );
    return i.update({ ...mappingPanel(ctx), content: null });
  }
  if (key === 'apply') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await run(async () => {
      await applyMapping(ctx);
      ctx.s.notice('adminLogs', '<@' + i.user.id + '> applied the channel mapping.');
    });
    return i.editReply('Channel mapping applied.');
  }
}

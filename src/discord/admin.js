import { saveImage } from '../services/evidence.js';
import { accessExample } from '../services/access-example.js';
import { cardMessage } from './card-message.js';
import {
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
  FileUploadBuilder,
  ChannelSelectMenuBuilder,
  MessageFlags,
  PermissionFlagsBits as P,
} from 'discord.js';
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

export function adminPanel(ctx) {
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
  data.embeds[0].addFields({
    name: 'Access example',
    value: accessExample(ctx).file
      ? 'Profile screenshot ready.'
      : 'Screenshot missing. Select **Set access example** to upload it.',
  });
  data.components.push(row(btn('admin:example', 'Set access example', 1)));
  return data;
}
function draft(ctx) {
  return { ...ctx.ids, ...ctx.s.meta('mappingDraft', {}) };
}
function mappingPanel(ctx) {
  const ids = draft(ctx);
  const count = Object.keys(schema).filter((k) => ctx.guild.channels.cache.has(ids[k])).length;
  const data = payload(
    'Channel mapping',
    '**' +
      count +
      ' / ' +
      Object.keys(schema).length +
      '** destinations selected. Choose a purpose below to change its destination.',
  );
  for (const [name, keys] of [
    ['Categories', ['arena', 'active', 'control']],
    [
      'Player channels',
      [
        'access',
        'updates',
        'rules',
        'leaderboard',
        'upload',
        'verification',
        'report',
        'commands',
        'logs',
        'calling',
        'join',
      ],
    ],
    ['Staff channels', ['adminCmd', 'adminLogs', 'approvals']],
  ]) {
    data.embeds[0].addFields({
      name,
      value: keys
        .map((k) => schema[k][0] + '  →  ' + (ids[k] ? '<#' + ids[k] + '>' : 'Unassigned'))
        .join('\n'),
    });
  }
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
function privacyConflict(ctx, ids) {
  // Additional per-role or per-member grants override an everyone deny in Discord.
  for (const key of ['approvals', 'adminLogs', 'adminCmd']) {
    const c = ctx.guild.channels.cache.get(ids[key]);
    if (!c) continue;
    for (const ow of c.permissionOverwrites.cache.values()) {
      if (
        [ctx.guild.id, ids.mod, ctx.guild.members.me.id].includes(ow.id) ||
        !ow.allow?.has?.(P.ViewChannel)
      )
        continue;
      const administrator = ctx.guild.roles.cache.get(ow.id)?.permissions.has(P.Administrator);
      if (!administrator)
        return (
          '**Channel**  <#' +
          c.id +
          '>\n**Extra viewer**  ' +
          (ow.type === 1 ? '<@' : '<@&') +
          ow.id +
          '>\n\nIn channel permissions, set this viewer’s **View Channel** override to neutral. Give authorized reviewers Circuit Mod, then apply the mapping again.'
        );
    }
  }
  return null;
}
export async function applyMapping(ctx) {
  const ids = draft(ctx),
    errors = mappingProblems(ctx, ids);
  check(!errors.length, errors.join('\n'));
  await structure(ctx);
  for (const k of ['mod', 'verified', 'ping']) ids[k] = ctx.ids[k];
  const conflict = privacyConflict(ctx, ids);
  check(!conflict, conflict);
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
  if (key === 'example') {
    const input = (id, label, max) =>
      new LabelBuilder()
        .setLabel(label)
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(id)
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(max),
        );
    return i.showModal(
      new ModalBuilder()
        .setCustomId('ac:admin:saveExample')
        .setTitle('Access example')
        .addLabelComponents(
          input('ign', 'Example BGMI name', 32),
          input('uid', 'Example BGMI UID', 20),
          new LabelBuilder()
            .setLabel('Uncropped Basic Info screenshot')
            .setFileUploadComponent(
              new FileUploadBuilder()
                .setCustomId('image')
                .setMinValues(1)
                .setMaxValues(1)
                .setRequired(true),
            ),
        ),
    );
  }
  if (key === 'saveExample') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const ign = i.fields.getTextInputValue('ign').trim(),
      uid = i.fields.getTextInputValue('uid').trim();
    check(ign && /^\d{5,20}$/.test(uid), 'Enter a BGMI name and a numeric UID (5–20 digits).');
    const image = await saveImage(ctx, i.fields.getUploadedFiles('image', true).first());
    await run(() => ctx.s.set('accessExample', { ign, uid, image }));
    const preview = panelBodies(ctx).access;
    preview.embeds[0].setFooter({
      text: 'Example saved. The mapped access panel updates automatically.',
    });
    return i.editReply(cardMessage(preview, true));
  }
  if (key === 'queue' || key === 'result')
    return i.reply(cardMessage({ ...testMatch(key), flags: MessageFlags.Ephemeral }));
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
    return i.reply(cardMessage({ ...data, flags: MessageFlags.Ephemeral }));
  }
  if (key === 'preview') {
    const data = panelBodies(ctx)[i.values[0]];
    data.components = [];
    return i.update(cardMessage(data, true));
  }
  if (key === 'check') {
    const ids = draft(ctx),
      errors = mappingProblems(ctx, ids);
    const conflict = privacyConflict(ctx, ids);
    if (conflict) errors.push(conflict);
    return i.reply(
      cardMessage({
        ...payload(
          'Mapping check',
          errors.join('\n').slice(0, 3800) ||
            'All destinations and staff visibility checks passed.',
        ),
        flags: MessageFlags.Ephemeral,
      }),
    );
  }
  if (key === 'map')
    return i.reply(cardMessage({ ...mappingPanel(ctx), flags: MessageFlags.Ephemeral }));
  if (key === 'purpose') {
    const purpose = i.values[0],
      [name, type] = schema[purpose];
    return i.update(
      cardMessage(
        {
          embeds: [],
          content: 'Select the existing channel for ' + name + '.',
          components: [
            row(
              new ChannelSelectMenuBuilder()
                .setCustomId('ac:admin:channel:' + purpose)
                .setChannelTypes(type),
            ),
          ],
        },
        true,
      ),
    );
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
    return i.update(cardMessage({ ...mappingPanel(ctx), content: null }, true));
  }
  if (key === 'apply') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await run(async () => {
      await applyMapping(ctx);
      ctx.s.notice('adminLogs', '<@' + i.user.id + '> applied the channel mapping.');
    });
    return i.editReply(cardMessage('Channel mapping applied.', true));
  }
}

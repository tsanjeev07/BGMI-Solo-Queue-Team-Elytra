import { cardMessage } from './card-message.js';
import {
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
  FileUploadBuilder,
  MessageFlags,
} from 'discord.js';
import { requireThat as check } from '../storage/store.js';
import { verify, split, unlock, decide, submitResult } from '../domain/circuit.js';
import { saveImage } from '../services/evidence.js';
import { inLobby } from '../services/voice.js';
import { isMod, overwrites } from './layout.js';
import { adminAction } from './admin.js';
import { select, matchPicker, requirePlayed, historyPage } from './pickers.js';
import { board, payload, btn, publish, row } from './ui.js';
const ephemeral = { flags: MessageFlags.Ephemeral };
const field = (id, label, max, paragraph = false) =>
  new LabelBuilder().setLabel(label).setTextInputComponent(
    new TextInputBuilder()
      .setCustomId(id)
      .setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setMaxLength(max)
      .setRequired(true),
  );
export function modal(action, key, attempt) {
  const b = new ModalBuilder().setCustomId(
    ['ac', 'form', action, key, attempt].filter(Boolean).join(':'),
  );
  if (action === 'upload')
    return b
      .setTitle('Upload winning scoreboard')
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('End-screen scoreboard')
          .setFileUploadComponent(
            new FileUploadBuilder()
              .setCustomId('image')
              .setRequired(true)
              .setMinValues(1)
              .setMaxValues(1),
          ),
      );
  if (action === 'report')
    return b
      .setTitle('Report a player')
      .addLabelComponents(field('detail', 'Describe what happened', 1200, true));
  return b.setTitle('Reject submission').addLabelComponents(field('reason', 'Reason', 500, true));
}
function source(ctx, i, key) {
  const saved = ctx.s.get('message', key);
  check(
    saved?.message === i.message?.id && saved.channel === i.channelId,
    'This control has been replaced. Use the current panel.',
  );
}
export async function interact(ctx, i, run) {
  if (i.guildId !== ctx.guild.id || !i.customId?.startsWith('ac:')) return;
  const [, action, key, more, last] = i.customId.split(':'),
    { s } = ctx,
    id = i.user.id;
  const mod = () => check(isMod(ctx, i.member), 'Circuit Mod permission required.');
  if (action === 'admin') return adminAction(ctx, i, key, more, run);
  if (i.isButton() && ['upload', 'report'].includes(action)) {
    source(ctx, i, 'panel/' + action);
    return i.reply(cardMessage({ ...matchPicker(s, id, action), ...ephemeral }));
  }
  if (action === 'list') return i.update(cardMessage(matchPicker(s, id, key, Number(more)), true));
  if (action === 'pick') {
    const m = requirePlayed(s, i.values[0], id, key);
    if (key === 'upload') return i.showModal(modal('upload', m.id));
    const options = m.slots
      .flat()
      .filter((p) => p !== id)
      .map((p) => ({ label: s.get('player', p)?.ign ?? p, value: p }));
    return i.update(
      cardMessage(
        {
          content: 'Select the player in ' + m.id + '.',
          embeds: [],
          components: [row(select('subject:' + m.id, 'Reported player', options))],
        },
        true,
      ),
    );
  }
  if (action === 'subject') {
    const m = requirePlayed(s, key, id, 'report'),
      target = i.values[0];
    check(
      target !== id && m.slots.flat().includes(target),
      'Choose another player from this match.',
    );
    return i.showModal(modal('report', m.id, target));
  }
  if (i.isButton() && ['no', 'accessno'].includes(action)) {
    mod();
    source(ctx, i, action === 'no' ? 'review/' + key + '/' + more : 'access/' + key);
    return i.showModal(modal(action, key, more));
  }
  if (action === 'page' || action === 'gallery') {
    check(more === id, 'Only the player who requested this history can navigate it.');
    await i.deferUpdate();
    return i.editReply(cardMessage(historyPage(ctx, key, id, Number(last), i.values?.[0]), true));
  }
  await i.deferReply(ephemeral);
  await run(async () => {
    if (action === 'refresh') {
      check(
        i.message.author.id === ctx.guild.members.me.id &&
          [ctx.ids.commands, ctx.ids.leaderboard].includes(i.channelId),
        'Use #cmd-use or #leaderboard.',
      );
      await i.editReply(cardMessage(board(ctx), true));
      return;
    }
    if (action === 'ping') {
      source(ctx, i, 'panel/calling');
      const role = ctx.ids.ping,
        has = i.member.roles.cache.has(role);
      if (has) await i.member.roles.remove(role);
      else await i.member.roles.add(role);
      await i.editReply(cardMessage(has ? 'Queue pings disabled.' : 'Queue pings enabled.', true));
      return;
    }
    if (action === 'check') {
      const v = s.season();
      source(ctx, i, 'checkin/' + key);
      check(
        String(v.num) === key && v.phase === 'checkin' && v.snapshot.some((p) => p.id === id),
        'Check-in is unavailable for this player.',
      );
      if (!v.checked.includes(id)) {
        v.checked.push(id);
        s.set('season', v);
      }
      await i.editReply(cardMessage('Checked in for Season ' + key + '.', true));
      return;
    }
    if (action === 'form' && key === 'upload') {
      const matchId = more ?? '',
        m = requirePlayed(s, matchId, id, 'upload');

      const file = await saveImage(ctx, i.fields.getUploadedFiles('image', true).first());
      s.tx(() => submitResult(s, m, id, file));
      await i.editReply(cardMessage('Scoreboard submitted for ' + matchId + '.', true));
      return;
    }
    if (action === 'form' && key === 'report') {
      const m = requirePlayed(s, more ?? '', id, 'report');
      check(last !== id && m.slots.flat().includes(last), 'Choose a player from this match.');
      const detail =
        'Match: ' +
        m.id +
        '\nReported player: <@' +
        last +
        '>\nRoster: ' +
        m.slots
          .flat()
          .map((p) => '<@' + p + '>')
          .join(' ') +
        '\n' +
        i.fields.getTextInputValue('detail');
      let t = s.get('ticket', id),
        c = ctx.guild.channels.cache.get(t?.channel);
      if (!c) {
        c = ctx.guild.channels.cache.find(
          (x) => x.parentId === ctx.ids.control && x.name === 'report-' + id,
        );
        c ??= await ctx.guild.channels.create({
          name: 'report-' + id,
          type: 0,
          parent: ctx.ids.control,
          permissionOverwrites: overwrites(ctx, 'ticket', 'control', [id]),
        });
        t = s.put('ticket', { ...t, id, channel: c.id });
      }
      (t.notes ??= []).push({ id: i.id, text: detail });
      s.put('ticket', t);
      await publish(
        ctx,
        'ticket/' + i.id,
        c,
        payload('Player report', '<@' + id + '>\n' + detail, btn('close:' + id, 'Close ticket')),
      );
      await i.editReply(cardMessage('Your private ticket: <#' + c.id + '>', true));
      return;
    }
    if (action === 'close') {
      mod();
      check(s.get('ticket', key)?.channel === i.channelId, 'Ticket already closed.');
      s.notice('adminLogs', '<@' + id + '> closed report from <@' + key + '>');
      await i.editReply(cardMessage('Closing ticket.', true));
      await i.channel.delete();
      s.del('ticket', key);
      return;
    }
    if (action === 'accessyes' || (action === 'form' && key === 'accessno')) {
      mod();
      const approve = action === 'accessyes',
        reqId = approve ? key : more,
        a = s.get('access', reqId);
      if (approve) source(ctx, i, 'access/' + reqId);
      check(a?.state === 'pending', 'Access request already handled.');
      s.tx(() => {
        if (approve) {
          const player = verify(s, a.player, a.ign, a.uid);
          s.put('player', { ...player, profileImage: a.image });
          s.put('grant', { id: a.player });
          s.notice('calling', 'Welcome <@' + a.player + '> • ' + a.ign + ' is verified.', [
            a.player,
          ]);
        } else {
          a.reason = i.fields.getTextInputValue('reason');
          s.notice('access', '<@' + a.player + '> Your access request was rejected: ' + a.reason, [
            a.player,
          ]);
        }
        a.state = approve ? 'approved' : 'rejected';
        a.synced = false;
        a.verifier = id;
        s.put('access', a);
        s.notice('adminLogs', '<@' + id + '> ' + a.state + ' access for <@' + a.player + '>');
      });
    } else if (action === 'yes' || (action === 'form' && key === 'no')) {
      mod();
      const approve = action === 'yes',
        match = approve ? key : more,
        attempt = Number(approve ? more : last);
      if (approve) source(ctx, i, 'review/' + match + '/' + attempt);
      s.tx(() =>
        decide(
          s,
          s.get('match', match),
          attempt,
          id,
          approve ? null : i.fields.getTextInputValue('reason').trim() || 'Invalid evidence',
        ),
      );
    } else if (['draft', 'cancel', 'start'].includes(action)) {
      const m = s.get('match', key);
      source(ctx, i, 'queue/' + key);
      check(
        m && inLobby(m) && m.vc === i.channelId && s.season().phase === 'grind',
        'Lobby is no longer available.',
      );
      s.tx(() => {
        if (action === 'cancel') {
          mod();
          check(m.state === 'draft', 'No draft to cancel.');
          unlock(m);
          s.notice('adminLogs', '<@' + id + '> cancelled draft ' + m.id);
        } else {
          check(
            m.host === id &&
              m.players.length === 8 &&
              m.players.every((p) => i.channel.members.has(p)),
            'Current Host and all eight players must be present.',
          );
          if (action === 'draft') {
            check(m.state === 'queue', 'Draft already made.');
            m.slots = split(m.players, (p) => s.player(p).points);
            m.state = 'draft';
          } else {
            check(
              m.state === 'draft' && !m.vote && !Object.keys(m.grace).length,
              'Resolve the draft or AFK vote first.',
            );
            m.state = 'starting';
          }
        }
        s.put('match', m);
      });
    } else throw new Error('Unknown control.');
    const result = action === 'form' ? key : action;
    const summary = {
      accessyes: 'Circuit Access approved.',
      accessno: 'Access request rejected.',
      yes: 'Result approved. Seasonal points updated.',
      no: 'Result rejected. The submitting slot can upload again.',
      draft: 'Both slots are ready. Players can join the BGMI room.',
      cancel: 'Draft cancelled. The lobby is open again.',
      start: 'Match starting. Moving players to their slot channels.',
    };
    await i.editReply(cardMessage(payload('Action recorded', summary[result]), true));
  });
}

import { cardMessage } from './card-message.js';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { createHash } from 'node:crypto';
import { boardPath } from '../services/leaderboard.js';

export const btn = (id, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder()
    .setCustomId('ac:' + id)
    .setLabel(label)
    .setStyle(style);
export const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);
export const card = (title, description) =>
  new EmbedBuilder()
    .setAuthor({ name: 'Arena Circuit' })
    .setColor(0x921d32)
    .setTitle(title)
    .setDescription(description || '—');
export const payload = (title, body, ...buttons) => ({
  embeds: [card(title, body)],
  components: buttons.length ? [row(...buttons)] : [],
});
export const safeMentions = { parse: [] };
export function board(ctx) {
  const updated = ctx.s.meta('boardUpdated', 0);
  const data = payload('Season leaderboard', 'Top 64 players', btn('refresh', 'Refresh'));
  data.embeds[0]
    .setImage('attachment://leaderboard.png')
    .setFooter({ text: 'Last updated' })
    .setTimestamp(updated);
  return {
    ...data,
    content: null,
    files: [{ attachment: boardPath(ctx), name: 'leaderboard.png' }],
    attachments: [],
  };
}
export function rosterLines(ids) {
  return ids.map((id, i) => i + 1 + '. <@' + id + '>').join('\n');
}
export function slotFields(slots, side, label) {
  return (slots ?? []).map((ids, i) => ({
    name: 'Slot ' + (i + 1) + (i === side ? '  •  ' + label : ''),
    value: rosterLines(ids),
  }));
}
export const matchStatus = (state) =>
  ({
    playing: 'Pending result',
    review: 'Pending review',
    complete: 'Approved',
    cancelled: 'Cancelled',
  })[state] ?? state;
export function matchCard(m) {
  const data = payload('Match ' + m.id, '**' + matchStatus(m.state) + '**  •  BGMI 4v4 TDM');
  const embed = data.embeds[0];
  embed.addFields(
    { name: 'Host', value: '<@' + m.host + '>', inline: true },
    { name: 'Room ID', value: m.room ?? '—', inline: true },
    { name: 'Started', value: '<t:' + Math.floor(m.started / 1000) + ':f>' },
    ...slotFields(m.slots, m.state === 'complete' ? m.result.side : undefined, 'Winner'),
  );
  if (m.state === 'complete')
    embed.addFields({ name: 'Verified by', value: '<@' + m.result.verifier + '>' });
  return data;
}
export function queuePanel(m) {
  const buttons = [];
  const drafting = m.state === 'draft',
    remaining = 8 - m.players.length;
  if (drafting)
    buttons.push(btn('start:' + m.id, 'Start Match', 3), btn('cancel:' + m.id, 'Cancel Draft', 4));
  else if (!remaining && m.host) buttons.push(btn('draft:' + m.id, 'Make Draft', 1));
  const data = payload(
    'Queue Match ' + m.number,
    '**BGMI 4v4 TDM**  •  **' + m.players.length + '/8 players**  •  ' + m.id,
    ...buttons,
  );
  const embed = data.embeds[0];
  embed.addFields(
    {
      name: 'Host',
      value: m.host ? '<@' + m.host + '>' : 'Claim Host with `+roomid <id> <password>`.',
    },
    { name: 'Room ID', value: m.room ?? 'Waiting for Host', inline: true },
  );
  if (m.host) embed.addFields({ name: 'Password', value: '||' + m.pass + '||', inline: true });
  if (drafting) embed.addFields(...slotFields(m.slots));
  else
    embed.addFields({ name: 'Players', value: rosterLines(m.players) || 'Waiting for players.' });
  let status = remaining
    ? 'Waiting for ' + remaining + ' more player' + (remaining === 1 ? '' : 's') + '.'
    : drafting
      ? 'Join your assigned slot in BGMI.'
      : m.host
        ? 'Host can now make the draft.'
        : 'Waiting for a Host.';
  if (Object.keys(m.grace).length) status = 'Waiting for disconnected players to return.';
  embed.setFooter({ text: status });
  return data;
}
export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// Durable message identity plus Discord nonce for retrying a send after an interrupted response.
export async function publish(ctx, key, channel, body, version = body, pin = false) {
  if (!channel) throw new Error('Missing Discord channel for ' + key + '. Run +repair.');
  const { s } = ctx,
    hash = fingerprint(['container1', version]),
    old = s.get('message', key);
  if (old?.channel === channel.id && old.hash === hash && (!pin || old.pinned)) return old.message;
  let msg;
  if (old?.channel === channel.id) {
    try {
      msg = await channel.messages.edit(old.message, {
        ...cardMessage(body, true),
        allowedMentions: body.allowedMentions ?? safeMentions,
      });
    } catch (e) {
      if (e.code !== 10008) throw e;
    }
  }
  if (!msg)
    msg = await channel.send({
      ...cardMessage(body),
      allowedMentions: body.allowedMentions ?? safeMentions,
      nonce: fingerprint([channel.id, key, old?.message]).slice(0, 24),
      enforceNonce: true,
    });
  const entry = {
    id: key,
    channel: channel.id,
    message: msg.id,
    hash,
    pinned: old?.message === msg.id && old.pinned,
  };
  s.put('message', entry);
  if (pin && !entry.pinned) {
    await msg.pin();
    entry.pinned = true;
    s.put('message', entry);
  }
  return msg.id;
}

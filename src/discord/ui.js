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
    .setColor(0x25988b)
    .setTitle(title)
    .setDescription(description || '—');
export const payload = (title, body, ...buttons) => ({
  embeds: [card(title, body)],
  components: buttons.length ? [row(...buttons)] : [],
});
export const safeMentions = { parse: [] };
export const board = (ctx) => ({
  content: 'Season leaderboard • Top 64',
  files: [{ attachment: boardPath(ctx), name: 'leaderboard.png' }],
  attachments: [],
  components: [row(btn('refresh', 'Refresh'))],
});
export function matchBody(m, full = false) {
  const lines = [m.id + ' • ' + m.state, 'Host: ' + (m.host ? '<@' + m.host + '>' : 'unclaimed')];
  if (m.slots)
    m.slots.forEach((slot, i) =>
      lines.push('**Slot ' + (i + 1) + '**  ' + slot.map((id) => '<@' + id + '>').join(' ')),
    );
  if (full) lines.push('Room ID: ' + (m.room ?? '—'));
  if (m.state === 'complete')
    lines.push(
      'Winner: Slot ' + (m.result.side + 1) + ' • Approved by <@' + m.result.verifier + '>',
    );
  return lines.join('\n');
}
export function queuePanel(m) {
  const buttons = [];
  if (m.state === 'draft')
    buttons.push(
      btn('start:' + m.id, '▶ Start Match', 3),
      btn('cancel:' + m.id, 'Cancel Draft', 4),
    );
  if (m.state === 'queue' && m.players.length === 8 && m.host)
    buttons.push(btn('draft:' + m.id, '🎲 Make Draft', 1));
  const text = [
    matchBody(m),
    m.players.length + '/8 • ' + m.players.map((id) => '<@' + id + '>').join(' '),
    m.host
      ? 'Room ID: ' + m.room + ' • Password: ||' + m.pass + '||'
      : 'Claim Host with +roomid <id> <password>.',
  ];
  if (Object.keys(m.grace).length) text.push('Waiting for disconnected players to return.');
  return payload('Queue Match ' + m.number, text.join('\n'), ...buttons);
}
export function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
// Durable message identity plus Discord nonce for retrying a send after an interrupted response.
export async function publish(ctx, key, channel, body, version = body, pin = false) {
  if (!channel) throw new Error('Missing Discord channel for ' + key + '. Run +repair.');
  const { s } = ctx,
    hash = fingerprint(version),
    old = s.get('message', key);
  if (old?.channel === channel.id && old.hash === hash && (!pin || old.pinned)) return old.message;
  let msg;
  if (old?.channel === channel.id) {
    try {
      msg = await channel.messages.edit(old.message, {
        ...body,
        allowedMentions: body.allowedMentions ?? safeMentions,
      });
    } catch (e) {
      if (e.code !== 10008) throw e;
    }
  }
  if (!msg)
    msg = await channel.send({
      ...body,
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

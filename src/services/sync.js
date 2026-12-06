import { seasonCard } from '../discord/season-cards.js';
import { cardMessage } from '../discord/card-message.js';
import { panels, phasePermissions, chan, overwrites } from '../discord/layout.js';
import { btn, payload, publish, slotFields, fingerprint } from '../discord/ui.js';
import { syncVoice, join } from './voice.js';
import { accessExample } from './access-example.js';
import { evidencePath } from './evidence.js';

async function reviewCard(ctx, key, target, data, file) {
  data.files = [{ attachment: evidencePath(ctx, file), name: file }];
  data.attachments = [];
  data.embeds[0].setImage('attachment://' + file);
  await publish(ctx, key, chan(ctx, target), data);
}
async function syncAccess(ctx, a) {
  const pending = a.state === 'pending';
  const data = payload(
    'Player verification',
    pending
      ? '**Pending review**'
      : '**' + (a.state === 'approved' ? 'Approved' : 'Rejected') + '**',
    ...(pending
      ? [btn('accessyes:' + a.id, 'Approve', 3), btn('accessno:' + a.id, 'Reject', 4)]
      : []),
  );
  const embed = data.embeds[0];
  embed.addFields(
    { name: 'Player', value: '<@' + a.player + '>' },
    { name: 'BGMI IGN', value: a.ign, inline: true },
    { name: 'Permanent UID', value: a.uid, inline: true },
  );
  if (a.verifier) embed.addFields({ name: 'Reviewed by', value: '<@' + a.verifier + '>' });
  if (a.reason) embed.addFields({ name: 'Reason', value: a.reason });
  await reviewCard(ctx, 'access/' + a.id, 'approvals', data, a.image);
}
async function syncResult(ctx, m) {
  const r = m.result;
  if (!r) return;
  const pending = m.state === 'review';
  const status = pending
    ? 'Pending review'
    : r.reason
      ? 'Rejected'
      : m.state === 'complete'
        ? 'Approved'
        : 'Cancelled';
  const data = payload(
    'Match result  •  ' + m.id,
    '**' + status + '**',
    ...(pending
      ? [
          btn('yes:' + m.id + ':' + r.attempt, 'Approve', 3),
          btn('no:' + m.id + ':' + r.attempt, 'Reject', 4),
        ]
      : []),
  );
  const embed = data.embeds[0];
  embed.addFields(
    { name: 'Host', value: '<@' + m.host + '>', inline: true },
    { name: 'Uploaded by', value: '<@' + r.by + '>', inline: true },
    ...slotFields(m.slots, r.side, status === 'Approved' ? 'Winner' : 'Claimed winner'),
  );
  if (r.verifier) embed.addFields({ name: 'Reviewed by', value: '<@' + r.verifier + '>' });
  if (r.reason) embed.addFields({ name: 'Rejection reason', value: r.reason });
  await reviewCard(ctx, 'review/' + m.id + '/' + r.attempt, 'verification', data, r.evidence);
}
function noticeCard(ctx, n) {
  const body = n.content;
  if (n.channel === 'updates') {
    if (typeof body === 'object') return seasonCard(ctx, body.season, body.phase, body.champion);
    // Finish delivering rows queued by earlier releases before a restart.
    const legacy =
      /^Season (\d+) • (access|grind|draining|checkin|playoffs|off)(?: • Champion: (.+))?$/s.exec(
        body,
      );
    if (legacy)
      return legacy[2] === 'checkin' ? null : seasonCard(ctx, legacy[1], legacy[2], legacy[3]);
    if (/^Season \d+ standings frozen\./.test(body)) return null;
    const roster = /^(Captains|Auction player pool)\n([\s\S]+)$/.exec(body);
    if (roster) return payload(roster[1], roster[2]);
  }
  return payload(
    {
      calling: 'Queue update',
      updates: 'Season news',
      adminLogs: 'Staff log',
      verification: 'Result review',
      access: 'Access review',
    }[n.channel] ?? 'Arena Circuit',
    body,
  );
}
async function refreshOldSeasonCards(ctx) {
  if (ctx.s.meta('seasonCardsUpdated')) return;
  const { num } = ctx.s.season(),
    ch = chan(ctx, 'updates');
  if (!ch) return;
  const oldHashes = new Map();
  for (const phase of ['access', 'grind', 'draining', 'playoffs']) {
    const oldBody = {
      ...payload('Season update', 'Season ' + num + ' • ' + phase),
      allowedMentions: { parse: [], users: [], roles: [] },
    };
    oldHashes.set(fingerprint(['container1', oldBody]), phase);
  }
  for (const record of ctx.s.all('message')) {
    const phase = oldHashes.get(record.hash);
    if (!phase || !record.id.startsWith('notice/') || record.channel !== ch.id) continue;
    const body = seasonCard(ctx, num, phase);
    try {
      await ch.messages.edit(record.message, cardMessage(body, true));
    } catch (error) {
      if (error.code !== 10008) throw error;
    }
    ctx.s.put('message', { ...record, hash: fingerprint(['container1', body]) });
  }
  ctx.s.set('seasonCardsUpdated', true);
}
async function flush(ctx) {
  for (const n of ctx.s.all('outbox').sort((a, b) => a.created - b.created)) {
    const data = noticeCard(ctx, n);
    if (data)
      await publish(ctx, 'notice/' + n.id, chan(ctx, n.channel), {
        ...data,
        allowedMentions: { parse: [], users: n.users, roles: n.roles },
      });
    ctx.s.del('outbox', n.id);
  }
  for (const g of ctx.s.all('grant')) {
    let member;
    try {
      member = await ctx.guild.members.fetch(g.id);
    } catch (e) {
      if (e.code !== 10007) throw e;
    }
    if (member) await member.roles.add(ctx.ids.verified);
    ctx.s.del('grant', g.id);
  }
}
export async function sync(ctx) {
  if (!ctx.s.meta('configured')) return;
  if (!ctx.s.meta('containerAccessCards'))
    ctx.s.tx(() => {
      for (const a of ctx.s.all('access'))
        if (a.state === 'pending')
          ctx.s.put('access', { sourceChannel: ctx.ids.access, ...a, synced: false });
      ctx.s.set('containerAccessCards', true);
    });
  const errors = [];
  const attempt = async (fn) => {
    try {
      await fn();
      return true;
    } catch (e) {
      errors.push(e.message);
      console.error('[reconcile]', e.message);
      return false;
    }
  };
  for (const item of ctx.s.all('temporaryNotice').filter((n) => n.expires <= Date.now()))
    await attempt(async () => {
      const channel = ctx.guild.channels.cache.get(item.channel);
      try {
        if (channel) await channel.messages.delete(item.id);
      } catch (err) {
        if (![10003, 10008].includes(err.code)) throw err;
      }
      ctx.s.del('temporaryNotice', item.id);
    });
  await attempt(() => phasePermissions(ctx));
  for (const member of chan(ctx, 'join')?.members.values() ?? [])
    await attempt(() => join(ctx, member));
  for (const m of ctx.s.work('match')) {
    await attempt(async () => {
      await syncVoice(ctx, m);
      await syncResult(ctx, m);
      if (['complete', 'cancelled'].includes(m.state) && !m.vc && !m.slot0 && !m.slot1) {
        m.synced = true;
        ctx.s.put('match', m);
      }
    });
  }
  for (const d of ctx.s.all('reviewDecision'))
    await attempt(async () => {
      await syncResult(ctx, {
        ...ctx.s.get('match', d.match),
        id: d.match,
        state: d.r.reason ? 'playing' : 'complete',
        result: d.r,
      });
      ctx.s.del('reviewDecision', d.id);
    });
  for (const a of ctx.s.work('access'))
    await attempt(async () => {
      await syncAccess(ctx, a);
      if (a.sourceChannel) {
        try {
          const c = ctx.guild.channels.cache.get(a.sourceChannel);
          if (c) {
            const original = await c.messages.fetch(a.id);
            if (original.author.id === a.player) await original.delete();
          }
        } catch (error) {
          if (error.code !== 10008 && error.code !== 10003) throw error;
        }
        delete a.sourceChannel;
      }
      a.synced = true;
      ctx.s.put('access', a);
    });
  await attempt(() => panels(ctx));
  await attempt(() => flush(ctx));
  await attempt(() => refreshOldSeasonCards(ctx));
  return errors;
}
export async function repairMessages(ctx) {
  // Validate stored managed panel IDs and all still-actionable cards.
  for (const e of ctx.s.all('message')) {
    if (!/^(panel|checkin|queue|vote|review|access)\//.test(e.id)) continue;
    const [kind, id, attempt] = e.id.split('/');
    if (kind === 'access' && ctx.s.get('access', id)?.state !== 'pending') continue;
    const m = ctx.s.get('match', id);
    if (kind === 'queue' && !['queue', 'draft'].includes(m?.state)) continue;
    if (kind === 'review' && (m?.state !== 'review' || m.attempt !== Number(attempt))) continue;
    if (kind === 'vote' && !ctx.s.work('match').some((x) => x.vote?.id === id)) continue;
    const ch = ctx.guild.channels.cache.get(e.channel);
    if (ch) {
      try {
        const msg = await ch.messages.fetch({ message: e.message, force: true });
        if (e.id === 'panel/access') {
          const expected = accessExample(ctx).name;
          if (expected && !msg.attachments?.some((a) => a.name === expected)) {
            e.hash = null;
            ctx.s.put('message', e);
          }
        }
        if (e.id === 'panel/leaderboard' && !msg.pinned) {
          e.pinned = false;
          ctx.s.put('message', e);
        }
        continue;
      } catch (err) {
        if (err.code !== 10008) throw err;
      }
    }
    ctx.s.del('message', e.id);
    if (kind === 'access') {
      const a = ctx.s.get('access', id);
      a.synced = false;
      ctx.s.put('access', a);
    }
  }
}

export async function repairTickets(ctx) {
  for (const t of ctx.s.all('ticket')) {
    let c = ctx.guild.channels.cache.get(t.channel);
    if (!c) {
      c = await ctx.guild.channels.create({
        name: 'report-' + t.id,
        type: 0,
        parent: ctx.ids.control,
        permissionOverwrites: overwrites(ctx, 'ticket', 'control', [t.id]),
      });
      t.channel = c.id;
      ctx.s.put('ticket', t);
    }
    if (c.parentId !== ctx.ids.control)
      await c.setParent(ctx.ids.control, { lockPermissions: false });
    if (!c.permissionOverwrites.cache.has(ctx.ids.mod))
      await c.permissionOverwrites.edit(ctx.ids.mod, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
      });
    for (const note of t.notes ?? [])
      await publish(
        ctx,
        'ticket/' + note.id,
        c,
        payload(
          'Player report',
          '<@' + t.id + '>\n' + note.text,
          btn('close:' + t.id, 'Close ticket'),
        ),
      );
  }
}

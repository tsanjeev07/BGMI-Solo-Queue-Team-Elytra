import { panels, phasePermissions, chan, overwrites } from '../discord/layout.js';
import { btn, payload, publish } from '../discord/ui.js';
import { syncVoice, join } from './voice.js';
import { evidencePath } from './evidence.js';

async function reviewCard(ctx, key, target, title, body, file, buttons, version) {
  const data = payload(title, body, ...buttons);
  if (file) {
    data.files = [{ attachment: evidencePath(ctx, file), name: file }];
    data.attachments = [];
    data.embeds[0].setImage('attachment://' + file);
  }
  await publish(ctx, key, chan(ctx, target), data, version);
}
async function syncAccess(ctx, a) {
  const wait = a.state === 'pending';
  await reviewCard(
    ctx,
    'access/' + a.id,
    'approvals',
    'Access request • ' + a.state,
    '<@' +
      a.player +
      '>\nIGN: ' +
      a.ign +
      '\nUID: ' +
      a.uid +
      (a.reason ? '\nReason: ' + a.reason : ''),
    a.image,
    wait
      ? [btn('accessyes:' + a.id, '✅ Approve', 3), btn('accessno:' + a.id, '❌ Reject', 4)]
      : [],
    [a.state, a.reason],
  );
}
async function syncResult(ctx, m) {
  const r = m.result;
  if (!r) return;
  const wait = m.state === 'review';
  const status = wait
    ? 'Pending'
    : r.reason
      ? 'Rejected'
      : m.state === 'complete'
        ? 'Approved'
        : 'Cancelled';
  await reviewCard(
    ctx,
    'review/' + m.id + '/' + r.attempt,
    'verification',
    m.id + ' • ' + status,
    'Claimed winning slot: ' +
      (r.side + 1) +
      '\nSubmitted by <@' +
      r.by +
      '>' +
      (r.verifier ? '\nReviewed by <@' + r.verifier + '>' : '') +
      (r.reason ? '\nReason: ' + r.reason : ''),
    r.evidence,
    wait
      ? [
          btn('yes:' + m.id + ':' + r.attempt, 'Approve', 3),
          btn('no:' + m.id + ':' + r.attempt, 'Reject', 4),
        ]
      : [],
    status,
  );
}
async function flush(ctx) {
  for (const n of ctx.s.all('outbox').sort((a, b) => a.created - b.created)) {
    await publish(ctx, 'notice/' + n.id, chan(ctx, n.channel), {
      content: n.content,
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
        id: d.match,
        state: d.r.reason ? 'playing' : 'complete',
        result: d.r,
      });
      ctx.s.del('reviewDecision', d.id);
    });
  for (const a of ctx.s.work('access'))
    await attempt(async () => {
      await syncAccess(ctx, a);
      a.synced = true;
      ctx.s.put('access', a);
    });
  await attempt(() => panels(ctx));
  await attempt(() => flush(ctx));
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

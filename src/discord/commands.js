import { randomUUID } from 'node:crypto';
import { requireThat as check } from '../storage/store.js';
import { eligible, changePhase, mention } from '../domain/circuit.js';
import { currentLobby, isQueue, cancelMatch, repairVoice } from '../services/voice.js';
import { structure, isAdmin, isMod } from './layout.js';
import { repairMessages, repairTickets, sync } from '../services/sync.js';
import { payload, btn, board, matchCard, matchStatus } from './ui.js';
import { saveImage, evidencePath } from '../services/evidence.js';

const targetId = (a) => a?.match(/^<@!?(\d+)>$/)?.[1];
const phaseCmd = ['startseason', 'startlb', 'stoplb', 'startplayoffs', 'endseason'];
const staffCmd = [
  'addpts',
  'rempts',
  'clearafk',
  'banqueue',
  'unbanqueue',
  'setign',
  'forcecancel',
  'sethost',
];
function history(s, id) {
  return s
    .all('match')
    .filter((m) => m.started && m.slots.flat().includes(id))
    .sort((a, b) => b.started - a.started);
}
export function page(s, player, owner, n = 0) {
  const games = history(s, player),
    pages = Math.max(1, Math.ceil(games.length / 10));
  n = Math.min(pages - 1, Math.max(0, n));
  const button = (name, offset) =>
    btn('page:' + player + ':' + owner + ':' + (n + offset), name).setDisabled(
      n + offset < 0 || n + offset >= pages,
    );
  return payload(
    '📋 Match history • ' + (n + 1) + '/' + pages,
    games
      .slice(10 * n, 10 * n + 10)
      .map((m) => '**' + m.id + '**  •  ' + matchStatus(m.state))
      .join('\n') || 'No matches.',
    button('Prev', -1),
    button('Next', 1),
  );
}
async function access(ctx, msg) {
  check(['access', 'grind'].includes(ctx.s.season().phase), 'Access submissions are closed.');
  check(!ctx.s.get('player', msg.author.id), 'You already have Circuit Access.');
  const ign = msg.content.match(/^IGN\s*:\s*([^\r\n]{1,32})$/im)?.[1]?.trim();
  const uid = msg.content.match(/^UID\s*:\s*(\d{5,20})\s*$/im)?.[1];
  check(
    ign && uid && msg.attachments.size === 1,
    'Send IGN: <name> and UID: <digits> on separate lines, with one uncropped profile screenshot.',
  );
  check(
    !ctx.s.all('access').some((a) => a.player === msg.author.id && a.state === 'pending'),
    'You already have a pending request.',
  );
  const image = await saveImage(ctx, msg.attachments.first());
  ctx.s.put('access', { id: msg.id, player: msg.author.id, ign, uid, image, state: 'pending' });
  await msg.react('📨');
}
function audit(ctx, id, cmd, details) {
  ctx.s.notice('adminLogs', mention(id) + ' +' + cmd + ' ' + details);
}
function staff(ctx, cmd, args, actor) {
  const { s } = ctx,
    season = s.season();
  if (phaseCmd.includes(cmd)) {
    changePhase(s, cmd, args.join(' '));
    audit(ctx, actor, cmd, args.join(' '));
    return;
  }
  if (cmd === 'forcecancel') {
    cancelMatch(ctx, s.get('match', args[0]?.toUpperCase() ?? ''), actor);
    return;
  }
  if (cmd === 'sethost') {
    const m = s.get('match', args[0]?.toUpperCase() ?? ''),
      id = targetId(args[1]);
    check(
      m &&
        isQueue(m) &&
        m.players.includes(id) &&
        ctx.guild.members.cache.get(id)?.voice.channelId === m.vc &&
        args.length === 4,
      'Use +sethost <MatchID> @member <id> <password> with a present lobby member.',
    );
    setRoom(m, id, args[2], args[3]);
    s.put('match', m);
    audit(ctx, actor, cmd, m.id + ' ' + mention(id));
    return;
  }
  const id = targetId(args[0]);
  check(id, 'Mention a player.');
  const p = s.player(id);
  if (['addpts', 'rempts', 'clearafk'].includes(cmd))
    check(['grind', 'draining'].includes(season.phase), 'Seasonal points are locked.');
  if (cmd === 'addpts' || cmd === 'rempts') {
    const amount = Number(args[1]);
    check(
      Number.isSafeInteger(amount) && amount > 0 && args.slice(2).join(' ').trim(),
      'Include a positive whole amount and a reason.',
    );
    s.updatePoints(id, cmd === 'addpts' ? amount : -amount);
  } else if (cmd === 'clearafk') {
    check(p.refundable && p.cooldown > Date.now(), 'No refundable active AFK cooldown.');
    p.cooldown = 0;
    p.refundable = false;
    s.put('player', p);
    s.updatePoints(id, 5);
  } else if (cmd === 'setign') {
    const ign = args.slice(1).join(' ').trim();
    check(ign && ign.length <= 32, 'IGN must be 1–32 characters.');
    p.ign = ign;
    s.put('player', p);
  } else if (cmd === 'banqueue') {
    const raw = args[1],
      t = raw?.match(/^(\d+)([mhdw])$/i);
    const duration = t
      ? Number(t[1]) * { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[t[2].toLowerCase()]
      : 0;
    check(
      (raw === 'perm' || (duration > 0 && Number.isSafeInteger(Date.now() + duration))) &&
        args.slice(2).join(' ').trim(),
      'Use <15m|2h|7d|1w|perm> and a reason.',
    );
    s.put('ban', {
      id,
      until: raw === 'perm' ? null : Date.now() + duration,
      reason: args.slice(2).join(' '),
    });
  } else if (cmd === 'unbanqueue') {
    check(s.get('ban', id), 'No queue ban found.');
    s.del('ban', id);
  }
  audit(ctx, actor, cmd, args.join(' '));
}
function setRoom(m, id, room, pass) {
  check(
    room && pass && room.length <= 40 && pass.length <= 40,
    'Room ID and password must each be 1–40 characters.',
  );
  m.host = id;
  m.room = room;
  m.pass = pass;
}
export async function command(ctx, msg) {
  if (msg.author.bot || msg.guildId !== ctx.guild.id) return;
  const { s, ids } = ctx,
    id = msg.author.id;
  if (msg.channelId === ids.access && !msg.content.startsWith('+')) return access(ctx, msg);
  if (!msg.content.startsWith('+')) return;
  const [raw, ...args] = msg.content.slice(1).trim().split(/\s+/),
    cmd = raw.toLowerCase();
  if (cmd === 'setup' || cmd === 'repair') {
    check(isAdmin(msg.member), 'Administrator permission required.');
    if (cmd === 'setup')
      check(
        !s.meta('configured') && !s.meta('setupStarted'),
        'Already configured or partially set up. Use +repair.',
      );
    if (cmd === 'repair') check(s.meta('setupStarted'), 'Run +setup first.');
    if (s.meta('configured') && cmd === 'repair' && ctx.guild.channels.cache.has(ids.adminCmd))
      check(msg.channelId === ids.adminCmd, 'Use #admin-cmds.');
    s.set('setupStarted', true);
    await structure(ctx);
    s.set('configured', true);
    if (cmd === 'repair') {
      await repairMessages(ctx);
      await repairTickets(ctx);
      for (const m of s.work('match')) await repairVoice(ctx, m);
    }
    audit(ctx, id, cmd, '');
    const errors = await sync(ctx);
    await msg.reply(
      errors.length
        ? 'Structure saved. Discord sync needs attention: ' + errors[0].slice(0, 1000)
        : 'Server structure ready.',
    );
    return;
  }
  if (!s.meta('configured')) return;
  if (phaseCmd.includes(cmd) || staffCmd.includes(cmd)) {
    check(
      msg.channelId === ids.adminCmd && isMod(ctx, msg.member),
      'Use #admin-cmds with staff permissions.',
    );
    if (phaseCmd.includes(cmd))
      check(isAdmin(msg.member), 'Season controls require Administrator permission.');
    check(args.join(' ').length <= 1400, 'Keep command details within 1,400 characters.');
    if (cmd === 'endseason')
      check(args.join(' ').length <= 100, 'Champion name must be 1–100 characters.');
    s.tx(() => staff(ctx, cmd, args, id));
    await msg.react('✅');
    return;
  }
  if (cmd === 'roomid' || cmd === 'afk') {
    const m = currentLobby(ctx, id);
    check(
      s.season().phase === 'grind' &&
        m &&
        isQueue(m) &&
        msg.channelId === m.vc &&
        msg.member.voice.channelId === m.vc,
      'Use your queue VC chat while connected.',
    );
    if (cmd === 'roomid') {
      check(!m.host || m.host === id, 'Host already claimed.');
      check(args.length === 2, 'Use +roomid <id> <password>.');
      setRoom(m, id, ...args);
      s.put('match', m);
      await msg.delete();
      return;
    }
    const target = targetId(args[0]);
    check(
      m.state === 'draft' && !m.vote && target !== id && m.players.includes(target),
      'Choose another drafted player; only one vote may run.',
    );
    m.vote = { id: randomUUID(), target, until: Date.now() + 60000 };
    s.put('match', m);
    return;
  }
  if (!['stats', 'lb', 'matches', 'match'].includes(cmd)) return;
  check(msg.channelId === ids.commands, 'Use #cmd-use.');
  if (cmd === 'lb') {
    await msg.reply(board(ctx));
    return;
  }
  if (cmd === 'match') {
    const m = s.get('match', args[0]?.toUpperCase() ?? '');
    check(m?.started, 'Match not found.');
    const b = matchCard(m);
    if (m.state === 'complete') {
      b.files = [evidencePath(ctx, m.result.evidence)];
      b.embeds[0].setImage('attachment://' + m.result.evidence);
    }
    await msg.reply(b);
    return;
  }
  const target = args.length ? targetId(args[0]) : id;
  check(target, 'Mention a player.');
  const p = s.player(target);
  if (cmd === 'matches') {
    await msg.reply(page(s, target, id));
    return;
  }
  const season = s.season(),
    rank = (season.snapshot ?? s.ranking()).findIndex((x) => x.id === target) + 1;
  const stats = payload(p.ign, 'Season ' + season.num + '  •  UID `' + p.uid + '`');
  stats.embeds[0].addFields(
    { name: 'Rank', value: rank ? '#' + rank : '—', inline: true },
    { name: 'Points', value: String(p.points), inline: true },
    {
      name: 'Record',
      value:
        p.wins +
        ' W  /  ' +
        p.losses +
        ' L  •  ' +
        ((100 * p.wins) / (p.wins + p.losses || 1)).toFixed(1) +
        '% win rate',
    },
    {
      name: 'Matches',
      value:
        history(s, target).filter((m) => m.season === season.num).length +
        ' played  •  ' +
        p.hosted +
        ' hosted',
    },
    {
      name: 'Queue cooldown',
      value: p.cooldown > Date.now() ? '<t:' + Math.floor(p.cooldown / 1000) + ':R>' : 'None',
    },
  );
  await msg.reply(stats);
}

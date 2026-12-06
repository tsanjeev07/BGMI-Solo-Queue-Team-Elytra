import { randomInt } from 'node:crypto';
import { requireThat as check } from '../storage/store.js';

export const pending = (m) => ['queue', 'draft', 'starting', 'playing', 'review'].includes(m.state);
export const mention = (id) => '<@' + id + '>';
export const playersOf = (m) => m.slots?.flat() ?? m.players;
const zero = { points: 0, wins: 0, losses: 0, hosted: 0, cooldown: 0, afks: [], refundable: false };
export function verify(s, id, ign, uid) {
  const old = s.get('player', id);
  check(!old || old.uid === uid, 'This player already has a different permanent UID.');
  check(
    !s.all('player').some((p) => p.uid === uid && p.id !== id),
    'UID already linked to another player.',
  );
  return s.put('player', { ...zero, ...old, id, ign, uid });
}
export function eligible(s, id, now = Date.now()) {
  const p = s.get('player', id),
    ban = s.get('ban', id);
  return p && p.cooldown <= now && !(ban && (ban.until === null || ban.until > now));
}
export function split(ids, points) {
  check(ids.length === 8 && new Set(ids).size === 8, 'Eight different players are required.');
  let best = Infinity,
    count = 0,
    result;
  for (let mask = 1; mask < 256; mask++) {
    const slots = [[], []];
    let diff = 0;
    ids.forEach((id, i) => {
      const side = (mask >> i) & 1;
      slots[side].push(id);
      diff += (side ? -1 : 1) * points(id);
    });
    if (slots[0].length !== 4 || Math.abs(diff) > best) continue;
    if (Math.abs(diff) < best) {
      best = Math.abs(diff);
      count = 0;
    }
    if (randomInt(++count) === 0) result = slots;
  }
  return result;
}
export function newLobby(s) {
  const season = s.season();
  check(season.phase === 'grind', 'Queue is closed.');
  const occupied = new Set(
    s
      .work('match')
      .filter((m) => m.vc || ['queue', 'draft', 'starting'].includes(m.state))
      .map((m) => m.number),
  );
  let number = 1;
  while (occupied.has(number)) number++;
  const id = 'S' + season.num + '-' + String(++season.counter).padStart(3, '0');
  s.set('season', season);
  return s.put('match', {
    id,
    number,
    season: season.num,
    state: 'queue',
    players: [],
    grace: {},
    created: Date.now(),
  });
}
export function unlock(m) {
  m.state = 'queue';
  delete m.slots;
  m.grace = {};
  delete m.vote;
}
export function penalize(s, m, id, type, now = Date.now()) {
  const p = s.player(id);
  p.afks = p.afks.filter((t) => t > now - 86400000);
  if (type === 'AFK') p.afks.push(now);
  const count = type === 'AFK' ? p.afks.length : 1;
  p.cooldown = now + (count >= 3 ? 120 : count === 2 ? 30 : 15) * 60000;
  p.refundable = type === 'AFK';
  s.put('player', p);
  s.updatePoints(id, count >= 3 ? -10 : -5);
  m.players = m.players.filter((x) => x !== id);
  const remainingGrace = { ...m.grace };
  delete remainingGrace[id];
  unlock(m);
  m.grace = remainingGrace;
  if (m.host === id) clearHost(m);
  s.put('match', m);
  const role = s.meta('ids', {}).mod;
  s.notice(
    'adminLogs',
    m.id +
      ' ' +
      type +
      ' penalty for ' +
      mention(id) +
      (count >= 3 && role ? ' <@&' + role + '>' : ''),
    [],
    count >= 3 && role ? [role] : [],
  );
}
export function clearHost(m) {
  delete m.host;
  delete m.room;
  delete m.pass;
}
export function submitResult(s, m, id, evidence) {
  check(m?.state === 'playing', 'Match already submitted, closed, or unavailable.');
  const side = m.slots.findIndex((slot) => slot.includes(id));
  check(side >= 0, 'You must be a player in this match.');
  m.attempt = (m.attempt ?? 0) + 1;
  m.result = { side, by: id, evidence, attempt: m.attempt };
  m.state = 'review';
  s.put('match', m);
}
export function decide(s, m, attempt, actor, reason) {
  check(
    m?.state === 'review' && m.attempt === attempt,
    'This submission has already been handled.',
  );
  const r = m.result;
  r.verifier = actor;
  r.reason = reason;
  r.decided = Date.now();
  (m.reviews ??= []).push({ ...r });
  s.put('reviewDecision', { id: m.id + '/' + r.attempt, match: m.id, r: { ...r } });
  if (reason) {
    m.state = 'playing';
    s.notice(
      'verification',
      m.slots[r.side].map(mention).join(' ') +
        ' Upload a new screenshot for ' +
        m.id +
        '. Reason: ' +
        reason,
      m.slots[r.side],
    );
  } else {
    m.state = 'complete';
    m.completed = Date.now();
    m.slots.forEach((slot, i) =>
      slot.forEach((id) => {
        const p = s.player(id);
        if (i === r.side) p.wins++;
        else p.losses++;
        s.put('player', p);
        s.updatePoints(id, i === r.side ? 10 : -5);
      }),
    );
  }
  s.put('match', m);
  s.notice(
    'adminLogs',
    mention(actor) +
      ' ' +
      (reason ? 'rejected' : 'approved') +
      ' ' +
      m.id +
      (reason ? ' — ' + reason : ''),
  );
  if (!reason) flagPatterns(s, m, true);
  maybeFreeze(s);
}
export function flagPatterns(s, m, completed = false) {
  const games = s
    .all('match')
    .filter((x) => x.season === m.season && x.started)
    .sort((a, b) => b.started - a.started);
  const key = (ids) => [...ids].sort().join(',');
  if (!completed) {
    if (
      games.length >= 3 &&
      games.slice(0, 3).every((x) => key(playersOf(x)) === key(playersOf(m)))
    )
      s.notice(
        'adminLogs',
        'Review repeated lobby: same eight players in three consecutive matches, latest ' + m.id,
      );
    return;
  }
  const losers = m.slots[1 - m.result.side],
    winners = m.slots[m.result.side];
  const meetings = games
    .filter((x) => x.state === 'complete' && playersOf(x).some((id) => losers.includes(id)))
    .slice(0, 5);
  const repeats = meetings.filter(
    (x) =>
      x.slots[1 - x.result.side].filter((id) => losers.includes(id)).length >= 3 &&
      x.slots[x.result.side].filter((id) => winners.includes(id)).length >= 3,
  );
  if (repeats.length >= 3)
    s.notice('adminLogs', 'Review possible loss feeding: ' + repeats.map((x) => x.id).join(', '));
}
export function maybeFreeze(s) {
  const season = s.season();
  if (
    season.phase !== 'draining' ||
    s.all('match').some((m) => m.season === season.num && pending(m))
  )
    return;
  season.phase = 'checkin';
  season.snapshot = s.ranking().slice(0, 75);
  season.checked = [];
  s.set('season', season);
}
export function changePhase(s, cmd, arg) {
  const v = s.season();
  if (cmd === 'startseason') {
    const n = Number(arg);
    check(
      v.phase === 'off' && Number.isSafeInteger(n) && n > v.num,
      'Choose a new, higher season number after ending the current season.',
    );
    s.set('season', { num: n, phase: 'access', counter: 0 });
    s.dirtyBoard();
  } else if (cmd === 'startlb') {
    check(v.phase === 'access', 'Start the access phase first.');
    v.phase = 'grind';
    s.set('season', v);
  } else if (cmd === 'stoplb') {
    check(v.phase === 'grind', 'The leaderboard grind must be active.');
    v.phase = 'draining';
    s.set('season', v);
    for (const m of s.all('match').filter((x) => ['queue', 'draft'].includes(x.state))) {
      m.state = 'cancelled';
      delete m.vote;
      m.grace = {};
      s.put('match', m);
    }
    maybeFreeze(s);
  } else if (cmd === 'startplayoffs') {
    check(v.phase === 'checkin', 'Check-in must be open.');
    v.finalists = v.snapshot.filter((p) => v.checked.includes(p.id)).slice(0, 64);
    check(v.finalists.length === 64, '64 checked-in players are required.');
    v.phase = 'playoffs';
    s.set('season', v);
    s.notice('updates', { season: v.num, phase: 'playoffs' });
    const lines = v.finalists.map((p, i) => i + 1 + '. ' + p.ign + ' ' + mention(p.id));
    for (let i = 0; i < 64; i += 16)
      s.notice(
        'updates',
        (i === 0 ? 'Captains' : 'Auction player pool') + '\n' + lines.slice(i, i + 16).join('\n'),
      );
  } else {
    check(
      cmd === 'endseason' && v.phase === 'playoffs' && arg?.trim(),
      'Use +endseason <champion team name> during playoffs.',
    );
    s.put('archive', {
      id: String(v.num),
      champion: arg,
      standings: v.snapshot.slice(0, 64),
      finalists: v.finalists,
      ended: Date.now(),
    });
    for (const p of s.all('player')) {
      s.put('player', {
        ...p,
        wins: 0,
        losses: 0,
        hosted: 0,
        cooldown: 0,
        afks: [],
        refundable: false,
      });
      s.updatePoints(p.id, -p.points);
    }
    s.set('season', { num: v.num, phase: 'off', counter: v.counter });
    s.dirtyBoard();
  }
  const current = s.season();
  // Check-in has its own persistent button panel. Playoffs are announced before the roster.
  if (!['checkin', 'playoffs'].includes(current.phase))
    s.notice('updates', {
      season: current.num,
      phase: current.phase,
      champion: cmd === 'endseason' ? arg : undefined,
    });
}

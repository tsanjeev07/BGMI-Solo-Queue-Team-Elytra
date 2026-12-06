import { matchPicker, requirePlayed, historyPage } from '../src/discord/pickers.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/storage/store.js';
import {
  changePhase,
  verify,
  split,
  newLobby,
  decide,
  submitResult,
  penalize,
  eligible,
} from '../src/domain/circuit.js';
import { recordReaction, recordLeave, cancelMatch } from '../src/services/voice.js';
import { boardPath, renderIfDue } from '../src/services/leaderboard.js';
import { modal } from '../src/discord/interactions.js';
import { queuePanel, publish, btn, payload } from '../src/discord/ui.js';
import { overwrites } from '../src/discord/layout.js';
import { PermissionFlagsBits as P } from 'discord.js';

function fixture(t, count = 8) {
  const data = mkdtempSync(path.join(tmpdir(), 'circuit-test-')),
    file = path.join(data, 'arena.sqlite');
  const ctx = { data, s: new Store(file), file };
  t.after(() => {
    ctx.s.db.close();
    rmSync(data, { recursive: true, force: true });
  });
  ctx.s.tx(() => {
    changePhase(ctx.s, 'startseason', '1');
    changePhase(ctx.s, 'startlb');
    for (let i = 1; i <= count; i++) verify(ctx.s, String(i), 'Player ' + i, String(10000000 + i));
  });
  return ctx;
}
function game(s) {
  const m = newLobby(s);
  m.players = s
    .ranking()
    .slice(0, 8)
    .map((x) => x.id);
  m.slots = [m.players.slice(0, 4), m.players.slice(4)];
  m.host = m.players[0];
  m.state = 'playing';
  m.started = Date.now();
  s.put('match', m);
  return m;
}
test('all eight scores and the moderation decision commit exactly once', (t) => {
  const { s } = fixture(t),
    m = game(s);
  s.tx(() => submitResult(s, m, m.host, 'test.png'));
  assert.throws(() => s.tx(() => submitResult(s, m, m.host, 'other.png')));
  s.tx(() => decide(s, m, 1, 'mod', null));
  assert.throws(() => s.tx(() => decide(s, s.get('match', m.id), 1, 'mod', null)));
  for (const p of s.all('player')) {
    assert.equal(p.points, m.slots[0].includes(p.id) ? 10 : 0);
    assert.equal(p.wins + p.losses, 1);
  }
});
test('rejected evidence can be replaced, old buttons cannot approve the new attempt', (t) => {
  const { s } = fixture(t),
    m = game(s);
  submitResult(s, m, m.host, 'bad.png');
  s.tx(() => decide(s, m, 1, 'mod', 'Cropped image'));
  assert.equal(s.all('outbox').at(-1) !== undefined, true);
  assert.equal(m.state, 'playing');
  submitResult(s, m, m.host, 'good.png');
  assert.throws(() => s.tx(() => decide(s, m, 1, 'mod', null)));
  s.tx(() => decide(s, m, 2, 'mod', null));
  assert.equal(m.reviews.length, 2);
});
test('transaction rolls back partial points and cache invalidation', (t) => {
  const { s } = fixture(t),
    rev = s.meta('boardRevision');
  assert.throws(() =>
    s.tx(() => {
      s.updatePoints('1', 10);
      s.updatePoints('missing', 10);
    }),
  );
  assert.equal(s.player('1').points, 0);
  assert.equal(s.meta('boardRevision'), rev);
});
test('balanced split covers eight distinct players and achieves global minimum difference', () => {
  const ids = ['1', '2', '3', '4', '5', '6', '7', '8'];
  for (let i = 0; i < 25; i++) {
    const slots = split(ids, Number);
    assert.equal(slots[0].length, 4);
    assert.equal(new Set(slots.flat()).size, 8);
    assert.equal(
      slots[0].reduce((a, b) => a + Number(b), 0),
      18,
    );
    assert.equal(split(ids, () => 0).flat().length, 8);
  }
});
test('frozen top 75, standby promotion, manual champion archive, next season ID and permanent ban', (t) => {
  const { s } = fixture(t, 75),
    m = game(s);
  s.put('ban', { id: '1', until: null });
  changePhase(s, 'stoplb');
  assert.equal(s.season().phase, 'draining');
  submitResult(s, m, m.host, 'a.png');
  s.tx(() => decide(s, m, 1, 'mod', null));
  let v = s.season();
  assert.equal(v.phase, 'checkin');
  assert.equal(v.snapshot.length, 75);
  v.checked = v.snapshot.slice(1, 64).map((p) => p.id);
  s.set('season', v);
  assert.throws(() => changePhase(s, 'startplayoffs'));
  v.checked.push(v.snapshot[64].id);
  s.set('season', v);
  changePhase(s, 'startplayoffs');
  assert.equal(s.season().finalists.at(-1).id, v.snapshot[64].id);
  s.tx(() => changePhase(s, 'endseason', 'Elytra'));
  assert.equal(s.get('archive', '1').champion, 'Elytra');
  assert.equal(s.player(m.host).points, 0);
  assert.equal(s.get('ban', '1').until, null);
  changePhase(s, 'startseason', '2');
  changePhase(s, 'startlb');
  assert.equal(newLobby(s).id, 'S2-001');
  assert.equal(s.get('match', 'S1-001').state, 'complete');
});
test('persisted AFK tiers, 24h window, dodge penalties and cooldowns survive reopen', (t) => {
  const ctx = fixture(t),
    s = ctx.s,
    m = game(s),
    id = m.host;
  const now = 100000000;
  s.updatePoints(id, 50);
  for (let i = 1; i <= 3; i++) {
    m.players = [...(m.slots?.flat() ?? ['1', '2', '3', '4', '5', '6', '7', '8'])];
    s.tx(() => penalize(s, m, id, 'AFK', now + i));
    assert.equal(s.player(id).cooldown, now + i + [15, 30, 120][i - 1] * 60000);
  }
  assert.equal(s.player(id).points, 30);
  s.db.close();
  ctx.s = new Store(ctx.file);
  assert.equal(eligible(ctx.s, id, now + 5), false);
  ctx.s.tx(() => penalize(ctx.s, m, id, 'AFK', now + 86400005));
  assert.equal(ctx.s.player(id).afks.length, 1);
  ctx.s.tx(() => penalize(ctx.s, m, id, 'Draft dodge', now + 86400006));
  assert.equal(ctx.s.player(id).refundable, false);
});
test('draft disconnect strips host, saves grace; votes exclude target, outsiders and late reactions', (t) => {
  const ctx = fixture(t),
    m = game(ctx.s);
  m.vc = 'vc';
  m.state = 'draft';
  m.vote = { id: 'vote', target: '1', until: 100 };
  ctx.s.put('match', m);
  ctx.s.put('message', { id: 'vote/vote', message: 'msg' });
  recordLeave(ctx, 'vc', m.host, 10);
  assert.equal(ctx.s.get('match', m.id).host, undefined);
  assert.equal(ctx.s.get('match', m.id).grace[m.host], 60010);
  for (const [id, at] of [
    ['1', 90],
    ['2', 90],
    ['2', 91],
    ['3', 101],
    ['999', 99],
  ])
    recordReaction(ctx.s, 'msg', id, true, at);
  assert.deepEqual(ctx.s.get('match', m.id).vote.yes, ['2']);
  recordReaction(ctx.s, 'msg', '2', false, 99);
  assert.deepEqual(ctx.s.get('match', m.id).vote.yes, []);
});
test('debounce produces real PNG; cache stays intact during burst, renders once at deadline', (t) => {
  const ctx = fixture(t);
  renderIfDue(ctx);
  const before = readFileSync(boardPath(ctx));
  assert.equal(before.toString('ascii', 1, 4), 'PNG');
  const rev = ctx.s.meta('rendered');
  for (const p of ctx.s.all('player')) ctx.s.updatePoints(p.id, 10);
  renderIfDue(ctx, ctx.s.meta('renderAfter') - 1);
  assert.equal(ctx.s.meta('rendered'), rev);
  assert.deepEqual(readFileSync(boardPath(ctx)), before);
  renderIfDue(ctx, ctx.s.meta('renderAfter'));
  assert.equal(ctx.s.meta('rendered'), ctx.s.meta('boardRevision'));
  assert.notDeepEqual(readFileSync(boardPath(ctx)), before);
});
test('Discord components serialize, queue passwords stay in private channels, staff can read public review', (t) => {
  const ctx = fixture(t);
  ctx.guild = { id: 'guild', members: { me: { id: 'bot' } } };
  ctx.ids = { verified: 'verified', mod: 'mod' };
  const perms = overwrites(ctx, 'queue', 'arena', ['1']);
  assert.ok(perms.find((p) => p.id === 'guild').deny.includes(P.ViewChannel));
  assert.ok(perms.find((p) => p.id === '1').allow.includes(P.Connect));
  const review = overwrites(ctx, 'verification', 'arena').find((p) => p.id === 'guild');
  assert.ok(review.allow.includes(P.ViewChannel));
  assert.ok(review.deny.includes(P.SendMessages));
  assert.equal(modal('upload', 'S1-001').toJSON().components[0].component.type, 19);
  assert.equal(modal('no', 'S1-001', '2').toJSON().custom_id, 'ac:form:no:S1-001:2');
  const m = game(ctx.s);
  m.state = 'draft';
  assert.equal(queuePanel(m).components[0].toJSON().components.length, 2);
});
test('unchanged panels reuse message ID on restart; changed content edits it', async (t) => {
  const ctx = fixture(t);
  let sends = 0,
    edits = 0;
  const msg = { id: '321' },
    channel = {
      id: '123',
      send: async () => {
        sends++;
        return msg;
      },
      messages: {
        edit: async () => {
          edits++;
          return msg;
        },
      },
    };
  const body = payload('Test', 'Open', btn('test', 'Test'));
  await publish(ctx, 'demo', channel, body);
  ctx.s.db.close();
  ctx.s = new Store(ctx.file);
  await publish(ctx, 'demo', channel, body);
  await publish(ctx, 'demo', channel, payload('Test', 'Closed'));
  assert.equal(sends, 1);
  assert.equal(edits, 1);
});
test('force-cancelling the last pending match unblocks check-in', (t) => {
  const ctx = fixture(t),
    m = game(ctx.s);
  changePhase(ctx.s, 'stoplb');
  ctx.s.tx(() => cancelMatch(ctx, m, 'mod'));
  assert.equal(ctx.s.season().phase, 'checkin');
  assert.equal(ctx.s.get('match', m.id).state, 'cancelled');
});

test('match selection paginates, filters by roster and rejects stale or foreign submissions', (t) => {
  const ctx = fixture(t),
    { s } = ctx;
  for (let i = 0; i < 27; i++) {
    const m = game(s);
    m.started = i + 1;
    s.put('match', m);
  }
  const all = s.all('match'),
    id = all[0].host;
  assert.equal(
    matchPicker(s, id, 'upload').components[0].toJSON().components[0].options.length,
    25,
  );
  assert.equal(
    matchPicker(s, id, 'report', 1).components[0].toJSON().components[0].options.length,
    2,
  );
  assert.throws(() => requirePlayed(s, all[0].id, 'outsider', 'report'));
  const m = all[0];
  m.state = 'complete';
  m.result = { evidence: 'score.png' };
  s.put('match', m);
  assert.throws(() => requirePlayed(s, m.id, id, 'upload'));
  mkdirSync(path.join(ctx.data, 'evidence'));
  writeFileSync(path.join(ctx.data, 'evidence', 'score.png'), 'test');
  const gallery = historyPage(ctx, id, id, 2, m.id);
  assert.equal(gallery.embeds[0].toJSON().image.url, 'attachment://score.png');
  assert.equal(historyPage(ctx, id, id, 0).files, undefined);
});

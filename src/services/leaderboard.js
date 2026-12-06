import { createCanvas } from '@napi-rs/canvas';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function boardPath(ctx) {
  return path.join(ctx.data, 'leaderboard.png');
}
export function renderIfDue(ctx, now = Date.now()) {
  const { s } = ctx,
    file = boardPath(ctx),
    rev = s.meta('boardRevision', 0);
  if (
    existsSync(file) &&
    s.meta('boardStyle') === 3 &&
    (rev === s.meta('rendered', -1) || now < s.meta('renderAfter', 0))
  )
    return;
  const season = s.season();
  const players = (season.snapshot ?? s.ranking()).slice(0, 64);
  const canvas = createCanvas(1180, 126 + 32 * Math.max(1, Math.ceil(players.length / 2)));
  const g = canvas.getContext('2d');
  g.fillStyle = '#101923';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#f4f8fb';
  g.font = 'bold 29px sans-serif';
  g.fillText('ARENA CIRCUIT   /   SEASON ' + season.num, 24, 42);
  for (let col = 0; col < 2; col++) {
    const x = 24 + col * 578;
    g.fillStyle = '#84dcd1';
    g.font = 'bold 17px sans-serif';
    for (const [label, offset] of [
      ['RANK', 0],
      ['IGN', 74],
      ['PTS', 372],
      ['W / L', 460],
    ])
      g.fillText(label, x + offset, 91);
    const rows = Math.ceil(players.length / 2);
    players.slice(col * rows, (col + 1) * rows).forEach((p, i) => {
      const y = 123 + i * 32;
      g.fillStyle = i % 2 ? '#152331' : '#1c2c3b';
      g.fillRect(x - 6, y - 22, 552, 31);
      g.fillStyle = '#ffffff';
      g.font = '18px sans-serif';
      for (const [v, off, w] of [
        [1 + col * rows + i, 0, 60],
        [p.ign, 74, 282],
        [p.points, 372, 84],
        [p.wins + ' / ' + p.losses, 460, 86],
      ])
        g.fillText(String(v), x + off, y, w);
    });
  }
  if (!players.length) {
    g.fillStyle = '#ffffff';
    g.fillText('Awaiting verified players', 24, 124);
  }
  writeFileSync(file + '.tmp', canvas.toBuffer('image/png'));
  renameSync(file + '.tmp', file);
  s.tx(() => {
    s.set('rendered', rev);
    s.set('boardUpdated', now);
    s.set('boardStyle', 3);
  });
}

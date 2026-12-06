import { createCanvas } from '@napi-rs/canvas';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function boardPath(ctx) {
  return path.join(ctx.data, 'leaderboard.png');
}

function leaderboardImage(players, season) {
  const ranked = players.slice(3),
    rows = Math.ceil(ranked.length / 2);
  const canvas = createCanvas(1200, players.length ? (rows ? 280 + rows * 34 : 244) : 152);
  const g = canvas.getContext('2d');
  function rect(x, y, w, h, color) {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  }
  function text(value, x, y, font, color, width) {
    g.font = font + ' sans-serif';
    g.fillStyle = color;
    g.fillText(String(value), x, y, width);
  }
  rect(0, 0, canvas.width, canvas.height, '#191519');
  const header = g.createLinearGradient(0, 0, 1200, 0);
  header.addColorStop(0, '#631328');
  header.addColorStop(1, '#251920');
  rect(0, 0, 1200, 92, header);
  text('TEAM ELYTRA   /   BGMI 4v4 TDM', 24, 28, 'bold 16px', '#f1bac4', 650);
  text('ARENA CIRCUIT LEADERBOARD', 24, 70, 'bold 34px', '#ffffff', 800);
  text('SEASON ' + season, 986, 60, 'bold 24px', '#ffd9df', 194);
  if (!players.length) text('Awaiting verified players', 24, 132, '22px', '#eee4e7', 800);
  const podium = players.length >= 3 ? [1, 0, 2] : players.map((_, i) => i);
  const width = (1152 - 12 * (podium.length - 1)) / (podium.length || 1);
  for (const [column, index] of podium.entries()) {
    const p = players[index],
      x = 24 + column * (width + 12),
      y = index === 0 ? 102 : 113;
    const color = ['#f3c86b', '#d8d8e4', '#dc9b79'][index];
    rect(x, y, width, 117, index === 0 ? '#432a28' : '#30262b');
    rect(x, y, width, 4, color);
    text('RANK ' + (index + 1), x + 14, y + 28, 'bold 16px', color, width - 28);
    text(p.ign, x + 14, y + 64, 'bold 27px', '#fff', width - 28);
    text(
      p.points + ' pts    ' + p.wins + ' W / ' + p.losses + ' L',
      x + 14,
      y + 96,
      '20px',
      '#efe6e6',
      width - 28,
    );
  }
  for (let i = 0; i < ranked.length; i++) {
    const col = Math.floor(i / rows),
      row = i % rows,
      x = 24 + col * 584,
      y = 266 + row * 34,
      p = ranked[i];
    if (row === 0) {
      for (const [label, offset] of [
        ['RANK', 8],
        ['IGN', 82],
        ['PTS', 363],
        ['W / L', 462],
      ])
        text(label, x + offset, 253, 'bold 16px', '#e7b7c0', 96);
    }
    rect(x, y, 568, 32, row % 2 ? '#251f25' : '#30282e');
    for (const [v, offset, max] of [
      [i + 4, 8, 60],
      [p.ign, 82, 263],
      [p.points, 363, 86],
      [p.wins + ' / ' + p.losses, 462, 100],
    ])
      text(v, x + offset, y + 23, '19px', '#faf6f7', max);
  }
  return canvas.toBuffer('image/png');
}
export function renderIfDue(ctx, now = Date.now()) {
  const { s } = ctx,
    file = boardPath(ctx),
    rev = s.meta('boardRevision', 0);
  if (
    existsSync(file) &&
    s.meta('boardStyle') === 2 &&
    (rev === s.meta('rendered', -1) || now < s.meta('renderAfter', 0))
  )
    return;
  const season = s.season();
  const png = leaderboardImage((season.snapshot ?? s.ranking()).slice(0, 64), season.num);
  writeFileSync(file + '.tmp', png);
  renameSync(file + '.tmp', file);
  s.tx(() => {
    s.set('rendered', rev);
    s.set('boardUpdated', now);
    s.set('boardStyle', 2);
  });
}

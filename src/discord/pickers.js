import { StringSelectMenuBuilder } from 'discord.js';
import { existsSync } from 'node:fs';
import { payload, btn, row, matchStatus } from './ui.js';
import { evidencePath } from '../services/evidence.js';
import { requireThat as check } from '../storage/store.js';

export function select(id, placeholder, options) {
  return new StringSelectMenuBuilder()
    .setCustomId('ac:' + id)
    .setPlaceholder(placeholder)
    .addOptions(options);
}
export function history(s, id) {
  return s
    .all('match')
    .filter((m) => m.started && m.slots?.flat().includes(id))
    .sort((a, b) => b.started - a.started || b.id.localeCompare(a.id));
}
export function requirePlayed(s, match, id, action) {
  const m = s.get('match', match);
  check(m?.started && m.slots.flat().includes(id), 'Choose a match you played.');
  if (action === 'upload')
    check(
      m.state === 'playing' && ['grind', 'draining'].includes(s.season().phase),
      'This match is no longer awaiting a submission.',
    );
  return m;
}
export function matchPicker(s, id, action, n = 0) {
  const matches = history(s, id).filter((m) => action !== 'upload' || m.state === 'playing');
  if (!matches.length)
    return {
      content:
        action === 'upload'
          ? 'You have no matches awaiting a result.'
          : 'You have no played matches to report.',
      components: [],
      embeds: [],
    };
  const pages = Math.ceil(matches.length / 25);
  n = Math.max(0, Math.min(n, pages - 1));
  const data = payload(
    action === 'upload' ? 'Upload result' : 'Report a player',
    'Choose your match. Page ' + (n + 1) + ' of ' + pages + '.',
  );
  data.components.push(
    row(
      select(
        'pick:' + action,
        'Select a match',
        matches
          .slice(n * 25, n * 25 + 25)
          .map((m) => ({ label: m.id, value: m.id, description: matchStatus(m.state) })),
      ),
    ),
  );
  if (pages > 1)
    data.components.push(
      row(
        btn('list:' + action + ':' + (n - 1), 'Previous').setDisabled(n === 0),
        btn('list:' + action + ':' + (n + 1), 'Next').setDisabled(n === pages - 1),
      ),
    );
  return data;
}
export function attachImage(ctx, data, name) {
  data.attachments = [];
  if (!name || !existsSync(evidencePath(ctx, name))) return false;
  data.files = [{ attachment: evidencePath(ctx, name), name }];
  data.embeds[0].setImage('attachment://' + name);
  return true;
}
export function historyPage(ctx, player, owner, n = 0, selected) {
  const matches = history(ctx.s, player),
    pages = Math.max(1, Math.ceil(matches.length / 10));
  n = Math.max(0, Math.min(n, pages - 1));
  const games = matches.slice(n * 10, n * 10 + 10);
  const m = games.find((x) => x.id === selected) ?? games[0];
  const body = payload(
    'Match history • ' + (n + 1) + '/' + pages,
    games.map((x) => '**' + x.id + '**  •  ' + matchStatus(x.state)).join('\n') ||
      'No matches played.',
  );
  body.attachments = [];
  if (!m) return body;
  const present = attachImage(ctx, body, m.state === 'complete' && m.result.evidence);
  body.embeds[0].setFooter({
    text: m.id + (present ? ' • Approved scoreboard' : ' • No approved screenshot available'),
  });
  body.components.push(
    row(
      select(
        'gallery:' + player + ':' + owner + ':' + n,
        'View a scoreboard',
        games.map((x) => ({ label: x.id, value: x.id, default: x.id === m.id })),
      ),
    ),
  );
  body.components.push(
    row(
      btn('page:' + player + ':' + owner + ':' + (n - 1), 'Previous').setDisabled(n === 0),
      btn('page:' + player + ':' + owner + ':' + (n + 1), 'Next').setDisabled(n === pages - 1),
    ),
  );
  return body;
}

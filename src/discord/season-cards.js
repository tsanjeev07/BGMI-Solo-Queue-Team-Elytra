import { ButtonBuilder, ButtonStyle } from 'discord.js';
import { payload, row, btn } from './ui.js';

export function seasonCard(ctx, num, phase, champion) {
  const channel = (key) => '<#' + ctx.ids[key] + '>';
  const link = (label, key) =>
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(label)
      .setURL('https://discord.com/channels/' + ctx.guild.id + '/' + ctx.ids[key]);
  let data;
  switch (phase) {
    case 'access':
      data = payload(
        'Player registration is open',
        'Get verified for this season’s BGMI 4v4 matches. Already have Circuit Access? Your verification carries over.',
      );
      data.embeds[0].addFields({
        name: 'New players',
        value:
          'Post your IGN, permanent UID and an uncropped Basic Info screenshot in ' +
          channel('access') +
          '.',
      });
      data.components = [row(link('Open registration', 'access'))];
      break;
    case 'grind':
      data = payload(
        'Ranked queue is open',
        'Join ' +
          channel('join') +
          ' to play BGMI 4v4 TDM. Enter solo. Once eight players are ready, the host drafts two squads of four.',
      );
      data.embeds[0].addFields({
        name: 'Season points',
        value: 'Win **+10**  ·  Loss **−5**  ·  Minimum **0**',
      });
      data.components = [row(link('Open queue', 'join'), link('View standings', 'leaderboard'))];
      break;
    case 'draining':
      data = payload(
        'Ranked queue has closed',
        'Matches already underway can finish. Winning players should submit their final scoreboard in ' +
          channel('upload') +
          '.',
      );
      data.embeds[0].setFooter({
        text: 'Playoff check-in opens after staff resolve the remaining matches.',
      });
      break;
    case 'checkin':
      data = payload(
        'Playoff check-in is open',
        'The standings are final. Confirm your availability for the auction and playoffs below.',
        btn('check:' + num, 'Check in', 3),
      );
      data.embeds[0].addFields({
        name: 'Who can check in?',
        value: '**Ranks 1–64** qualify. **Ranks 65–75** are on standby for open places.',
      });
      break;
    case 'playoffs':
      data = payload(
        'The playoff field is set',
        'The 64 checked-in players are confirmed. The first 16 are captains. Staff will run the auction for the remaining 48 players.',
      );
      data.embeds[0].setFooter({
        text: 'Round of 16 through semifinals: best of three. Live final: best of seven.',
      });
      break;
    case 'off':
      data = payload('Season complete', '**Champion**\n' + champion);
      data.embeds[0].setFooter({ text: 'Final standings and match results have been archived.' });
      break;
    default:
      throw new Error('Unknown season phase: ' + phase);
  }
  data.embeds[0].setAuthor({ name: 'ARENA CIRCUIT  /  SEASON ' + num });
  return data;
}

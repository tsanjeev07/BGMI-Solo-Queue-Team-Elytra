# Arena Circuit

A single-server Discord bot for BGMI 4v4 TDM. Players queue solo and play ranked matches in Slot 1 and Slot 2. Your staff run the auction, bracket, series and YouTube final manually.

## Install on a bot host

1. Select **Node.js 24 LTS** (minimum 22.16). Upload the contents of this project to the directory where the host starts the bot. The startup file is **index.js**.
2. In the Discord Developer Portal, enable **Server Members Intent** and **Message Content Intent** for the bot. Invite it to your server with the **bot** scope.
3. Give the bot View Channels, Read Message History, Send Messages, Embed Links, Attach Files, Add Reactions, Manage Messages, Pin Messages, Manage Channels, Manage Roles, Connect, Move Members, Speak and Set Voice Channel Status. Place its role above Circuit Access, Queue Ping and Circuit Mod. The bot must be able to read and reply in the bootstrap channel.
4. Copy `.env.example` to `.env`. Set `DISCORD_TOKEN` to your bot token and `GUILD_ID` to your server ID. Host environment variables also work. Keep the token private.
5. Install packages and start the bot from the project root.

```sh
npm ci
npm test
npm start
```

Use one running instance per data directory. Keep `data/` on persistent writable storage across restarts and deployments. The PNG renderer uses a prebuilt native package. Keep npm optional dependencies enabled and use a standard Linux x64 or ARM64 Node image with a sans-serif font installed.

## Access panel example

The deployment ZIP includes the example screenshot in `assets/access-example/`. Extract it in the bot root, beside `index.js`. Existing installations keep their `.env` and `data/`. For a Git-only installation or to change the example, run `+admin`, select **Set access example**, enter the IGN and UID, and upload the BGMI Basic Info screenshot. The bot saves the example locally and refreshes the access card. Use `+repair` to restore a missing attachment. Previous WebP and JPG examples in the data directory are also supported.

Player stats include the verified profile screenshot when available. Match history lists ten matches per page and lets the viewer select which approved scoreboard to display. Valid access submissions are removed from the access channel after the approval card is posted. Queue join notices expire after ten seconds.

## First season

1. As an Administrator, run `+setup` in an existing staff channel. Open **Channel mapping**, choose each purpose and select its existing channel or category. Select **Check mapping**, then **Apply mapping**. Use dedicated channels: applying sets the bot’s access and posting permissions on the selected channels. Existing installations reuse their saved IDs. Assign **Circuit Mod** to staff. Use `+admin` in the mapped admin channel to change mappings, preview panels or run sample queue/result tests. If a mapped channel is deleted, `+repair` opens the mapping panel for a replacement. The bot creates dynamic lobbies, match VCs and report tickets during play.
2. Run `+startseason 1`. Players post their IGN, UID and one uncropped profile screenshot in **#access**. Staff approve or reject requests in **#access-approvals**. Members can opt into Queue Ping in **#queue-calling**.

   ```text
   IGN: ElytraLEO
   UID: 1234567890
   ```

3. Run `+startlb` to open ranked play. Staff choose when the 15–20 day grind ends.
4. Run `+stoplb` to close entry and cancel waiting queues and unstarted drafts. Matches already starting or awaiting evidence continue. An approval or emergency cancellation of the last outstanding match triggers the standings freeze.
5. The Top 64 and standby ranks 65–75 check in through **#updates**. Run `+startplayoffs` after at least 64 eligible players check in. The bot takes the highest-ranked 64 who checked in and posts the first 16 as captains and the remaining 48 as the auction pool. Staff choose the check-in deadline by starting playoffs.
6. Staff run the manual auction, BO3 R16/QF/SF and BO7 live final. Run `+endseason <champion team name>` to archive the champion, final ranked Top 64 and qualified playoff roster. The bot retains all match IDs, rosters and evidence. Start the next season with a higher number.

## Playing a match

Join **🔊 JOIN QUEUE**. Verified, eligible players enter the first available queue. Only roster members and staff can see the queue VC chat containing the room password. A returning drafted player can use JOIN QUEUE to return to the reserved slot.

| In the queue VC chat          | Action                                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `+roomid <roomID> <password>` | Claim Host at any occupancy. Both values are required. The Host can correct them.                                       |
| **Make Draft**                | Host only, all eight present. Minimizes the difference in total points. Random selection among equally balanced splits. |
| **Cancel Draft**              | Staff only. Unlocks the queue so the Host can redraw.                                                                   |
| `+afk @player`                | Start a 60-second reaction vote after drafting. Five other current roster members must vote ✅.                         |
| **Start Match**               | Host only, eight present, draft ready. Creates private slot VCs, moves the players and posts the match card.            |

Leaving after the draft starts a 60-second grace period. Losing Host status happens on disconnect. Another present player must set the room credentials. A draft dodge costs 5 points and a 15-minute cooldown. AFKs use a rolling 24-hour window. Penalties are 5 points and 15 minutes, 5 points and 30 minutes, then 10 points and 2 hours with a staff alert. The points floor is zero.

The winning player selects **Upload Result**, chooses one of their matches awaiting a result and attaches one PNG, JPEG or WebP image up to 10 MiB. Their assigned slot is the claimed winner. Staff check the scoreboard in the public read-only verification channel. Approval records the verifier, screenshot and scores. Rejection requires a reason and pings the claiming slot for a new upload. Private slot VCs expire after both are empty for three minutes, independently of match verification.

## Player commands

| In #cmd-use          | Output                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `+stats [@player]`   | Verified identity, seasonal rank and points, W/L, win rate, matches played and hosted, active cooldown |
| `+lb`                | Cached Top 64 PNG. Refresh serves the cache.                                                           |
| `+matches [@player]` | Match history across seasons, ten per page                                                             |
| `+match S1-001`      | Match state, rosters, Host, room ID and approved evidence when available                               |

**Report Player** lists your played matches. Select a match, another roster member and describe the incident to open a private staff ticket. Subsequent reports from that player use their open ticket. Staff can close the ticket with its button.

## Staff commands

| Command                                                                                   | Use                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `+setup`, `+repair`                                                                       | Administrator only. Map existing channels or repair missing roles and panels. |
| `+startseason <number>`, `+startlb`, `+stoplb`, `+startplayoffs`, `+endseason <champion>` | Administrator-only season transitions                                          |
| `+addpts @player <amount> <reason>`, `+rempts @player <amount> <reason>`                  | Adjust seasonal points while the grind is open or draining                     |
| `+banqueue @player <duration\|perm> <reason>`                                             | Queue ban, for example `30m`, `2h`, `7d`, `1w` or `perm`                       |
| `+unbanqueue @player`                                                                     | Remove queue ban                                                               |
| `+clearafk @player`                                                                       | Clear one active AFK cooldown and credit the specified 5-point refund once     |
| `+setign @player <new IGN>`                                                               | Update the display name and preserve the UID                                   |
| `+sethost <MatchID> @player <roomID> <password>`                                          | Override Host using a present roster member                                    |
| `+forcecancel <MatchID>`                                                                  | Emergency cancellation of an open queue, draft or match and cleanup of its VCs |

Staff actions go to **#admin-logs**. The bot privately flags three consecutive starts with the same group of eight. It also flags three results among the last five relevant matches with at least three of the same losing players against at least three of the same winning players. Staff review these alerts before taking action.

## Project layout

| Path                                         | Responsibility                                                                                       |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `index.js`, `src/index.js`                   | Host entry point, Discord client, serialized event handling, reconciliation and shutdown             |
| `src/storage/store.js`                       | SQLite records, transactions, persisted notices and centralized point updates                        |
| `src/domain/circuit.js`                      | Season transitions, ranking snapshots, draft balancing, penalties, verification and integrity alerts |
| `src/discord/`                               | Server setup, permissions, command handling, button/modals and reusable UI                           |
| `src/services/voice.js`                      | Lobby allocation, roster movement, reaction votes and cleanup deadlines                              |
| `src/services/sync.js`                       | Recoverable Discord updates, role grants, audit delivery and panel repair                            |
| `src/services/leaderboard.js`, `evidence.js` | Atomic PNG cache replacement and local screenshot storage                                            |
| `test/`                                      | Domain, storage, image, component and simulated Discord flow tests                                   |
| `data/`                                      | Generated at runtime. SQLite database, journal files, evidence and cached PNG                        |

## Operational details

- SQLite uses WAL mode and full synchronous commits. Result approval, all eight player updates and the review decision commit together. A repeat click or a stale approval for an earlier upload cannot score a match again.
- The bot saves resource IDs, draft rosters, evidence, deadlines, voter IDs, bans and season snapshots locally. Existing message buttons route by durable IDs. Startup reconciles saved state against Discord voice membership. The bot rechecks live reactions when recovering an open vote. If the bot is offline for the entire remainder of a vote, it uses the last saved votes at expiry. Discord does not supply timestamps for individual reactions fetched later.
- PNG rendering waits five seconds after the most recent point change. Initial setup and season changes initialize the relevant season image. Renaming an IGN appears in stats immediately and on the next render. The rank tie-break order is points, wins, fewer losses, then Discord user ID.
- Match IDs are allocated when a queue opens, so staff can force-cancel a lobby by ID. Cancelled queues can leave gaps between played matches. Started match history remains readable across seasons.
- Back up the complete `data/` directory with the bot stopped. Restore the full directory and restart using the same server ID. Screenshots and archived logs consume disk space over time.
- For a live acceptance test, use a private server. Verify channel visibility with an ordinary member, test an access approval, fill a queue with eight members, restart after the draft, upload a scoreboard, and confirm the first approval changes scores exactly once. The automated suite uses a simulated Discord server and local SQLite and PNG files.

# BGMI-Solo-Queue-Team-Elytra

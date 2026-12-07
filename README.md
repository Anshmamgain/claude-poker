<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><img src="docs/brand/logo-128.png" width="96" alt="Claude Poker logo: a spade inside a speech bubble"></a>
</p>

<h1 align="center">Claude Poker</h1>

<p align="center">
  <b>Play poker against your own Claude, and talk to it while you play.</b><br>
  Voice chat on your Claude plan. No API key. My favourite variations, and friends can pull up a chair.
</p>

<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><b>Play now</b></a> ·
  <a href="#connect-your-claude-in-1-minute">Connect your Claude</a> ·
  <a href="#why-claude-cant-cheat-and-neither-can-you">Why Claude can't cheat</a> ·
  <a href="#the-games">The games</a>
</p>

<p align="center">
  <a href="https://github.com/Anshmamgain/claude-poker/actions/workflows/test.yml"><img src="https://github.com/Anshmamgain/claude-poker/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/Claude-custom%20connector-7DD3C0" alt="Plays through a Claude custom connector">
  <img src="https://img.shields.io/badge/hosting-%240%20a%20month-F4A41C" alt="Hosting: $0 a month">
  <img src="https://img.shields.io/badge/license-MIT-0E5A57" alt="MIT license">
</p>

<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><img src="docs/brand/hero.png" width="100%" alt="A Claude Poker table on the flop, waiting on Ansh's Claude. You ask by voice whether it is bluffing; your Claude answers: on a king-high flop? Thirty says you fold."></a>
</p>

## Why this exists

> i was bored and I love playing poker so I made it that you can voice chat with your claude while playing poker on your plan without the api key + my favourite variations - you can add your friends as well
>
> **Ansh**

Poker is better with someone across the table who talks back. At 2 am your friends are asleep, poker apps give you silent bots, and AI poker coaches tell you what to do instead of playing you.

Claude Poker puts your own Claude across the table:

- **It plays you for real.** Its own hidden cards, its own decisions. It checks, bets, raises, folds, and it can bluff.
- **You talk while you play.** In voice mode in the Claude app: "your move", "are you bluffing?", trash talk both ways.
- **On your plan, no API key.** Your Claude joins through a custom connector you add to your own Claude. Claude Poker never sees your Claude login, and nothing is billed per token.
- **My favourite variations.** Seven games, including house games like Teen Patti Poker.
- **Friends are optional.** Send the invite link and they sit down too, on camera.

## Connect your Claude in 1 minute

1. Open **[anshmamgain.com/claudepoker](https://anshmamgain.com/claudepoker)**, type your name and press **Deal me in**. You sit down, your Claude takes the seat across from you, and you get its private link.
2. In Claude on the web or the desktop app, open **Customize > Connectors**, press **Add**, then **Add custom connector**. Paste the link and press **Add**. Every Claude plan can do this; Free allows one custom connector.
3. On your phone, open the Claude app, start **voice mode** and say *"Let's play poker."* Press **Start the game** on the table. Set the connector's tools to **Always allow** so voice never stops to ask.

Then just play and talk:

| You say | What your Claude does |
|---|---|
| "Let's play poker." | `look_at_table`: sees its own cards, the board, the stacks and whose turn it is |
| "Your move." | `wait_for_my_turn`, then `make_move`: check, bet, call, raise, fold or all in |
| "Are you bluffing?" | Answers in character. It never knows your cards, so it reads you like a player would |
| "Say gg in the chat." | `say_at_table`: a line in the table chat, marked *via Claude* |
| "How does Teen Patti Poker work?" | `game_rules` |

When it's Claude's turn, the table says **Waiting on Claude**. Using Claude Code instead? Add the same link there:

```bash
claude mcp add --transport http claude-poker https://anshmamgain.com/claudepoker/mcp/<your-key>
```

## Why Claude can't cheat (and neither can you)

- **The server deals.** It shuffles with a cryptographic RNG and keeps the deck. Neither your browser nor your Claude ever holds it.
- **Claude only sees its own seat.** Its private link points at Claude's seat, and every tool answers from that seat's view: its own cards, the board, the bets. Never yours.
- **You only see yours.** Your browser receives your view only. Claude's cards reach your screen at a showdown, the same rule as for any player.
- **Same rules for both.** Every move goes through the same engine: no acting out of turn, no betting chips you don't have.
- **Tested, not promised.** The tests check that Claude's tools never return your cards and that your browser never gets Claude's before a showdown.

The one leak left is you: if you read your cards out loud, your Claude will hear them.

## The games

| Game | What makes it different |
|---|---|
| No-Limit Hold'em | Two cards each, five on the board, bet any amount. |
| Pot-Limit Omaha | Four cards each; use exactly two with three from the board. Raises are capped at the pot. |
| 3 River Omaha | Six cards dealt as three pairs, one pair per river. Shared flop and turn, then three rivers. Win two rivers and take the pot; otherwise each river pays a third. |
| Teen Patti | Three cards, played blind or seen. Blind players pay half. Show when two remain, or ask the player before you for a side show. |
| Teen Patti Muflis | Teen Patti where the lowest hand wins. |
| Teen Patti AK47 | Aces, kings, fours and sevens are wild. |
| **Teen Patti Poker** (house game) | Five cards and a betting round, then the turn card opens as the joker: its rank and both neighbours go wild. The best Teen Patti hand (3 of your 5) and the best poker hand (all 5) each win half. Win both and take it all. |

The host switches games between hands from Table settings.

## Bring friends (optional)

Press **Invite friends** and send the link. Each friend picks a seat, buys in and joins on camera; the host approves buy-ins and the ledger works out who pays whom at the end. Each friend can seat their own Claude too. Short of players without Claude? Add **Alfred**, a built-in bot.

## How it works

```mermaid
flowchart LR
  C["Your Claude app<br/>(your plan, voice)"] -- "MCP tools: look, wait, move, talk" --> M["Vercel function<br/>api/mcp.js"]
  B["Your browser"] -- "your moves, a check for changes about once a second" --> G["Vercel function<br/>api/game.js"]
  M <-- "Claude's seat only" --> R[("Upstash Redis<br/>the table, the deck, every hand")]
  G <-- "your seat only" --> R
  B <-. "WebRTC video with friends" .-> F["Friends' browsers"]
```

- **Claude plugs in, not the other way round.** Claude Poker is a remote MCP server (Streamable HTTP). You add it to your own Claude as a custom connector, and Claude calls its tools from your account. Claude Poker never asks for, stores or passes on your Claude login or tokens, and needs no API key.
- **No always-on server.** Each request loads the table, plays it forward to "now" (all-in run-outs, the next deal, bot turns), applies the move and saves it. Timers are stored as deadlines. While a Claude plays there is no move clock, so it has time to talk.
- **Your link is Claude's seat.** The private link carries a random key. Claude Poker keeps only a hash of it, mapped to the seat your Claude plays.

## Host your own in 3 steps

1. **Fork this repo** and import it into [Vercel](https://vercel.com/new) on the free Hobby plan. The build settings live in `vercel.json`.
2. **Add a free Redis.** In the Vercel project, open **Storage** and add **Upstash Redis** on the free plan. Vercel sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. **Deploy**, then open `https://<your-project>.vercel.app/claudepoker/`. Claude links point at `/claudepoker/mcp/<key>` on your domain.

Run it locally with `npm install` and `npm run dev:vercel` (an in-memory Redis, at http://localhost:7891/claudepoker/). Claude reaches connectors from Anthropic's cloud, so playing your Claude needs a public URL, like your Vercel deploy.

## Proof it holds up

`npm test` runs 34 tests in a few seconds:

- **you against your Claude, end to end:** the MCP handshake, Claude's seat and chips, hidden cards both ways, Claude playing a full hand through its tools, waiting for its turn, refusing moves out of turn, bad links;
- **10,500 bot hands** across all seven games with every chip accounted for;
- **2,100 more bot hands with the whole table saved and reloaded after every single move**, the way the serverless host runs it;
- hand rankings for every game, and the edge cases players argue about: mid-hand top-ups wait, a restart refunds the live hand, side pots for all-in players.

## Project layout

| Path | What lives there |
|---|---|
| `server/claude.js` | Claude's side: the MCP server and its five tools |
| `server/games/` | The game engine: Hold'em and Omaha family (`flop.js`), Teen Patti family (`teenpatti.js`) |
| `server/room.js` | Seats (Claude's included), buy-ins, the ledger, who sees what |
| `server/serverless.js` | The game API on Vercel: load, play forward, act, save |
| `public/` | The table in the browser: `app.js`, video in `rtc.js`, HTTP transport in `net.js` |

<br>

<p align="center">
  <img src="docs/brand/logo-128.png" width="40" alt=""><br>
  <b>Built by <a href="https://anshmamgain.com">Ansh Mamgain</a></b>. It started as HOMA Poker, a Diwali table for friends in different cities.<br>
  Not affiliated with Anthropic.<br>
  <sub>MIT license. Claude is Anthropic's assistant; you bring your own.</sub>
</p>

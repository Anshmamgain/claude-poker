<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><img src="docs/brand/logo-128.png" width="96" alt="Claude Poker logo: a spade inside a speech bubble"></a>
</p>

<h1 align="center">Claude Poker</h1>

<p align="center">
  <b>Poker with your Claude, on your plan.</b><br>
  Play with your friends and talk every hand through with your own Claude, by voice. No API key. Seven games, house variations included.
</p>

<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><b>Play now</b></a> ·
  <a href="#add-your-claude-in-1-minute">Add your Claude</a> ·
  <a href="#the-games">The games</a> ·
  <a href="#how-it-works">How it works</a>
</p>

<p align="center">
  <a href="https://github.com/Anshmamgain/claude-poker/actions/workflows/test.yml"><img src="https://github.com/Anshmamgain/claude-poker/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/Claude-custom%20connector-FF9E7A" alt="Works as a Claude custom connector">
  <img src="https://img.shields.io/badge/hosting-%240%20a%20month-F4A41C" alt="Hosting: $0 a month">
  <img src="https://img.shields.io/badge/license-MIT-0E5A57" alt="MIT license">
</p>

<p align="center">
  <a href="https://anshmamgain.com/claudepoker"><img src="docs/brand/hero.png" width="100%" alt="A Claude Poker table on the flop. You ask Claude out loud for your odds; your Claude answers: about 13% against three players, calling 40 needs 25%, fold."></a>
</p>

## Why this exists

> i was bored and I love playing poker so I made it that you can voice chat with your claude while playing poker on your plan without the api key + my favourite variations - you can add your friends as well
>
> **Ansh**

Talking a hand through is half the fun of poker. Online, you sit alone with the buttons. AI poker coaches want their own app, their own subscription, or an API key billed by the token, and none of them know Teen Patti Poker.

Claude Poker fixes that:

- **Your Claude, at your seat.** Ask "what are my odds?" out loud, in the Claude app you already use, and talk the hand through like a friend is sitting next to you.
- **On your plan, no API key.** Claude Poker is a custom connector you add to your own Claude. It never sees your Claude login, and nothing is billed per token.
- **Friends at the same table.** Start a table, send the link, everyone on camera. Every player can bring their own Claude.
- **My favourite variations.** Seven games, including house games like Teen Patti Poker.
- **Fair by design.** Your Claude only reads your own cards. Seats show a dot while someone's Claude is listening, and the host can switch Claude off for the whole table.

## Add your Claude in 1 minute

1. Open **[anshmamgain.com/claudepoker](https://anshmamgain.com/claudepoker)**, start or join a table, and press **Bring your Claude**. Copy your private link.
2. In Claude on the web or the desktop app, open **Customize > Connectors**, press **Add**, then **Add custom connector**. Paste the link and press **Add**. Every Claude plan can do this; Free allows one custom connector.
3. Open the Claude app on your phone, start **voice mode** and say *"Look at my poker table."* Set Claude Poker's tools to **Always allow** so voice never stops to ask.

Then just talk:

| Say to Claude | What Claude does |
|---|---|
| "Look at my table." | `look_at_table`: the game, pot, board, your cards, every stack, whose turn it is |
| "What are my odds?" | `my_odds`: what you have, your chance against the players still in, the price to call |
| "What would you do?" | `suggest_move`: a numbers-based suggestion with the reason |
| "Call." / "Raise to 80." | `make_move`: plays it, only when you say so |
| "Tell the table good luck." | `send_chat`: posts in the table chat, marked *via Claude* |
| "How does Teen Patti Poker work?" | `game_rules` |

Using Claude Code instead? Add the same link there:

```bash
claude mcp add --transport http claude-poker https://anshmamgain.com/claudepoker/mcp/<your-key>
```

Your link reads your seat, so keep it private. It follows you to every table you join from the same browser.

## Play with friends

1. Press **Start table** and send the invite link to the group.
2. Each friend allows camera and mic, picks a seat and buys in. The host approves buy-ins.
3. Press **Start game**. Short of players? Add **Alfred**, a bot, from Table settings.

It works on phones. A table seats 8, and video is smoothest with up to 6 people on camera. The ledger works out who pays whom at the end.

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

## How it works

```mermaid
flowchart LR
  P["Your browser"] -- "moves, a check for changes about once a second" --> G["Vercel function<br/>api/game.js"]
  F["Friends' browsers"] -- "moves" --> G
  G <-- "load, play forward, save" --> R[("Upstash Redis<br/>one key per table")]
  C["Your Claude app<br/>(your plan, voice or text)"] -- "MCP tool calls" --> M["Vercel function<br/>api/mcp.js"]
  M <-- "your seat only" --> R
  P <-. "WebRTC video, browser to browser" .-> F
```

- **Claude plugs in, not the other way round.** Claude Poker is a remote MCP server (Streamable HTTP). You add it to your own Claude as a custom connector; Claude calls its tools from your account. Claude Poker never asks for, stores or passes on your Claude login or tokens, and needs no API key.
- **Your link is your seat.** The private link carries a random key. Claude Poker keeps only a hash of it, mapped to the seat you are sitting in, and every tool answers from that seat's view.
- **No always-on server.** Each request loads the table, plays it forward to "now" (turn clocks, all-in run-outs, the next deal, bot turns), applies the move and saves it. Timers are stored as deadlines, so whichever request comes next fires them.
- **Private hands.** The server builds a separate view for each player. The deck and everyone else's cards never leave it.
- **Video is peer to peer** over WebRTC with free STUN servers. No video API, no video bill.

## Host your own in 3 steps

1. **Fork this repo** and import it into [Vercel](https://vercel.com/new) on the free Hobby plan. The build settings live in `vercel.json`.
2. **Add a free Redis.** In the Vercel project, open **Storage** and add **Upstash Redis** on the free plan. Vercel sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. **Deploy**, then open `https://<your-project>.vercel.app/claudepoker/`. Your players' Claude links point at `/claudepoker/mcp/<key>` on your domain.

Or run it on your own machine:

```bash
npm install
npm start          # Socket.IO server: http://localhost:7890/claudepoker/
npm run dev:vercel # the serverless build with an in-memory Redis: http://localhost:7891/claudepoker/
```

Claude reaches connectors from Anthropic's cloud, so "Bring your Claude" needs a public URL, like your Vercel deploy.

## Proof it holds up

`npm test` runs 34 tests in a few seconds:

- **10,500 bot hands** across all seven games with every chip accounted for;
- **2,100 more bot hands with the whole table saved and reloaded after every single move**, the way the serverless host runs it;
- **the Claude connector end to end:** MCP handshake, a player's Claude sees only their own cards, suggestions, moves, chat, the host's off switch, and one link following a player to a new table;
- hand rankings for every game, and the edge cases friends argue about: mid-hand top-ups wait, a restart refunds the live hand, side pots for all-in players.

## Project layout

| Path | What lives there |
|---|---|
| `server/claude.js` | The Claude connector: MCP over HTTP and the six tools |
| `server/games/` | The game engine: Hold'em and Omaha family (`flop.js`), Teen Patti family (`teenpatti.js`) |
| `server/room.js` | Seats, buy-ins, the ledger, settings, who sees what |
| `server/serverless.js` | The game API on Vercel: load, play forward, act, save |
| `server/index.js` | The Socket.IO server for local or VPS hosting |
| `public/` | The table in the browser: `app.js`, video in `rtc.js`, HTTP transport in `net.js` |

<br>

<p align="center">
  <img src="docs/brand/logo-128.png" width="40" alt=""><br>
  <b>Built by <a href="https://anshmamgain.com">Ansh Mamgain</a></b>. It started as HOMA Poker, a Diwali table for friends in different cities.<br>
  Not affiliated with Anthropic.<br>
  <sub>MIT license. Claude is Anthropic's assistant; you bring your own.</sub>
</p>

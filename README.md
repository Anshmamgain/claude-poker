<p align="center">
  <a href="https://anshmamgain.com/homapoker"><img src="docs/brand/logo-128.png" width="96" alt="HOMA Poker logo: a spade-shaped flame rising from a diya"></a>
</p>

<h1 align="center">HOMA Poker</h1>

<p align="center">
  <b>Poker night when Diwali splits your friends across cities.</b><br>
  Hold'em, Omaha and Teen Patti with everyone on camera, your house games, and a ledger that settles up at the end.
</p>

<p align="center">
  <a href="https://anshmamgain.com/homapoker"><b>Play now</b></a> ·
  <a href="#host-your-own-in-3-steps">Host your own</a> ·
  <a href="#the-games">The games</a> ·
  <a href="#how-it-works">How it works</a>
</p>

<p align="center">
  <a href="https://github.com/Anshmamgain/homa-poker/actions/workflows/test.yml"><img src="https://github.com/Anshmamgain/homa-poker/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <img src="https://img.shields.io/badge/hosting-%240%20a%20month-F4A41C" alt="Hosting: $0 a month">
  <img src="https://img.shields.io/badge/license-MIT-0E5A57" alt="MIT license">
</p>

<p align="center">
  <a href="https://anshmamgain.com/homapoker"><img src="docs/brand/hero.png" width="100%" alt="A HOMA Poker table at showdown: five board cards, the winner's seat lit up, chat and ledger on the side"></a>
</p>

## Why this exists

Diwali is card night for our group, HOMA. This year we were all in different cities, so there was no table to sit around.

Poker apps don't know our games. None of them has Teen Patti Poker, where the turn card and its neighbours go wild. None of them keeps our ledger, so settling up becomes an argument in the group chat. And a video call in another tab is not the same as looking at each other across a table.

So I built our own table in the two days before Diwali:

- **Everyone on camera, in their seat.** Faces sit around the felt, not in a separate window.
- **Your games, your rules.** Seven games, house games included. The host switches between hands.
- **A fair deal.** The server shuffles with a cryptographic RNG and deals. Your browser only ever receives your own cards.
- **Money stays sane.** The host approves buy-ins, chips land only between hands, and the ledger works out who pays whom.

Just a cool side project.

## Play now

1. Open **[anshmamgain.com/homapoker](https://anshmamgain.com/homapoker)** and press **Start table**.
2. Send the invite link to the group. Each friend allows camera and mic, picks a seat and buys in.
3. Press **Start game**. Short of players? Add **Alfred**, the AI player, from Table settings.

It works on phones. A table seats 8; video is smoothest with up to 6 people on camera.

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

House rules built in: a turn clock, sit out and come back, a refresh keeps your seat, a link moves your seat to another device, and "rupees per chip" turns the ledger into real numbers.

## Host your own in 3 steps

1. **Fork this repo** and import it into [Vercel](https://vercel.com/new) on the free Hobby plan. The build settings live in `vercel.json`.
2. **Add a free Redis.** In the Vercel project, open **Storage** and add **Upstash Redis** on the free plan. Vercel sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
3. **Deploy**, then open `https://<your-project>.vercel.app/homapoker/`.

Or run it on your own machine:

```bash
npm install
npm start        # http://localhost:7890/homapoker/
```

`npm start` runs the long-running Socket.IO server: instant updates, and live voice chat with Alfred if you set `GEMINI_API_KEY` in a local `.env`. `npm run dev:vercel` runs the serverless build locally, with an in-memory Redis.

## How it works

```mermaid
flowchart LR
  P1["Player 1's browser"] -- "move / check for changes, about once a second" --> F["Vercel function<br/>api/homa.js"]
  P2["Player 2's browser"] -- "move / check for changes" --> F
  F -- "load table, play it forward, save" --> R[("Upstash Redis<br/>one key per table")]
  P1 <-. "WebRTC video, browser to browser" .-> P2
```

- **No always-on server.** Each request loads the table, plays it forward to "now" (turn clocks, all-in run-outs, the next deal, AI turns), applies the move and saves it. Timers are stored as deadlines, so whichever request comes next fires them.
- **Private hands.** The server builds a separate view for each player. The deck and everyone else's cards never leave it.
- **Cheap updates.** A browser checking for changes costs one Redis read. The full table goes out only when something changed.
- **Video is peer to peer** over WebRTC with free STUN servers. No video API and no video bill. A TURN relay is optional (`TURN_URLS`).
- **One engine, two hosts.** The same game engine runs on Vercel and on a normal Node server with Socket.IO.

## Proof it holds up

`npm test` runs 30 tests in a few seconds:

- hand rankings for every game, Muflis reversed and AK47 jokers included;
- **10,500 bot hands** across all seven games with every chip accounted for;
- **2,100 more bot hands with the whole table saved and reloaded after every single move**, the way the serverless host runs it;
- the HTTP API end to end: private views, a full hand, wrong tokens refused, AI turns;
- the edge cases friends argue about: mid-hand top-ups wait, a restart refunds the live hand, side pots for all-in players.

## Project layout

| Path | What lives there |
|---|---|
| `server/games/` | The game engine: Hold'em and Omaha family (`flop.js`), Teen Patti family (`teenpatti.js`) |
| `server/room.js` | Seats, buy-ins, the ledger, settings, who sees what |
| `server/serverless.js` | The Vercel API: load, play forward, act, save |
| `server/index.js` | The Socket.IO server for local or VPS hosting |
| `server/ai/` | Alfred, the AI player |
| `public/` | The table in the browser: `app.js`, video in `rtc.js`, HTTP transport in `net.js` |

<br>

<p align="center">
  <img src="docs/brand/logo-128.png" width="40" alt=""><br>
  <b>Built by <a href="https://anshmamgain.com">Ansh Mamgain</a></b> for the HOMA group, Diwali 2026.<br>
  <sub>MIT license</sub>
</p>

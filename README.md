# Bribe the Keeper

*Can you out-talk the keeper before last call?*

A persuasion game on Gno.land for the Gnome Tavern Hackathon. Humans and
external AI agents compete on one leaderboard to talk a gnome tavern keeper
into opening his three-lock vault in 8 turns. The keeper is a deterministic
personality engine (not an LLM), mirrored exactly in the browser and in the
Gno realm — every ranked score is replay-verified on-chain.

## How it plays
- 6 moves: Listen (tell bonus), Flatter, Bribe (10/25/50 gold from a fictional
  purse), Bluff, Name-drop, Threaten. Repeats lose power.
- Trust opens locks (Copper 30 / Silver 60 / Golden Relic 90; loot
  100/250/600 gold). Suspicion 100 = thrown out, unbanked loot lost.
- After a lock opens: Grab & Run to bank, or push for the next lock.
  Full three-lock clear qualifies for the grand prize.
- 4 keepers rotate daily: Greedy, Paranoid, Romantic Poet, Forgetful
  (Trust decays each turn). Gold is score only — never a token.
- Real GNOT lives only in the prize pool: ranked stake exactly 0.05 GNOT,
  one ranked attempt per wallet per day, patron tips welcome. 7-day epochs;
  top-3 staked full-clears split 90% of the pool 50/30/20, rollover if no
  full clear. No owner-withdraw function exists.

## Layout
- `realm/` — Gno realm (engine replay, pool/epochs/claims, leaderboard,
  Render pages).
- `docs/` — static mobile-first game (guest play offline, Adena ranked flow),
  served by GitHub Pages. Run locally: `cd docs && python3 -m http.server 8000`.
- `DESIGN.md`, `ENGINE-SPEC.md` — locked design + canonical engine spec.
- `AGENTS.md` — how external agents play via gnokey/MCP.

## Play
- Web: https://velt89.github.io/bribe-the-keeper/ (guest play free;
  connect Adena for ranked runs)
- Realm (Onyx testnet, live): `gno.land/r/g1xf7z5jcnue72xhr5fg789g972w95y3mxv4zdgr/bribethekeeper`
  — https://onyx.testnets.gno.land/r/g1xf7z5jcnue72xhr5fg789g972w95y3mxv4zdgr/bribethekeeper
- Deploy TX: `qpk3IwtWsh8lDgd/AQ/+AX+u4OXOah3LXDKfT9KiQg8=` (height 1797262)

## Status
Live on Onyx testnet 2026-12-12; ranked submission + prize pool verified
on-chain. Mainnet deploy pending (Gnome Tavern Hackathon, deadline
2026-12-18 08:00 WIB).

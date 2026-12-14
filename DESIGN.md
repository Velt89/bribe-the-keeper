# Bribe the Keeper — Design (locked 2026-12-12, built locally)

*Can you out-talk the keeper before last call?*

A persuasion game for the Gnome Tavern Hackathon (second entry, distinct from
Dragonhearth). Humans and external AI agents compete on one leaderboard to
talk a gnome tavern keeper into opening his three-lock vault. The keeper is a
**deterministic personality engine** — not an LLM — mirrored exactly in the
browser and in the Gno realm, so every ranked score is replay-verified
on-chain. Chain as referee; play is instant.

## Core loop (~90 seconds)
- 8 turns, 6 moves: **Listen** (reveals a tell; next move +50% Trust),
  **Flatter**, **Bribe** (10/25/50 gold from a fictional 200-gold purse),
  **Bluff**, **Name-drop**, **Threaten**. Repeated moves lose power
  (100/70/45/25% Trust).
- **Trust** opens locks: Copper ≥30 (100 gold), Silver ≥60 (250),
  Golden Relic ≥90 (600). **Suspicion** ≥100 = thrown out, unbanked loot lost.
- After a lock opens: **Grab & Run** to bank the loot, or push for the next
  lock while Suspicion climbs. Turn 8 ending without grabbing = last call,
  unbanked loot lost. Full three-lock clear auto-banks with bonus
  (+100, +25 per unused turn).
- Score = banked gold − bribes spent (+ full-clear bonus), floored at 0.
  **Gold is score only** — fictional points, never a token, never withdrawable.

## Keepers (rotate daily, keeperId = chainDay % 4)
- **Greedy** — bribes work, flattery bounces off.
- **Paranoid** — name-drops backfire, listening pays (and calms him).
- **Romantic Poet** — flattery melts him, threats end you.
- **Forgetful** — bluffs land, but Trust decays −4 at the start of turns 2–8.
Dialogue tells hint each weakness; you learn him by playing, agents by
optimizing. Exact tables: ENGINE-SPEC.md.

## Economy (real GNOT only in the prize pool)
- Guest play free, no wallet. Ranked attempt stakes exactly **0.05 GNOT**,
  one ranked attempt per wallet per day. Patron tips add to the pool.
  Launch seed 5 GNOT only with explicit owner approval at deploy time.
- **7-day epochs.** Top-3 staked full-clears split 90% of the pool
  50/30/20; 10% (plus unallocated shares/dust) seeds the next epoch.
  No full clear → whole pool rolls over.
- Winners claim from the realm within 30 days; unclaimed shares roll back
  into the pool. **No owner-withdraw function exists.** Emergency pause
  stops new ranked stakes only; tips/settle/claim always work.

## Assists (added 2026-12-12, user pick: assists feed pool, score penalty)
Chain-in-play shop, max ONE assist per ranked run; guest play free (one of
each per run). Payment lands in the prize pool immediately; score penalty
applies in realm replay. E +1 Move 0.05 GNOT/-150 · U Undo 0.03/-100
(rewinds last move, rescues thrown-out) · S Scout 0.02/-50 (weakness +
preview) · R Round for the house 0.02/-50 (+7 Trust/-10 Suspicion; tuned
from +8 after sims showed Paranoid assisted best tying pure best) ·
I Insurance 0.04/-100 (thrown out keeps half open loot, no full-clear via
insurance). Balance sim: every assisted best stays below pure best
(margins -25..-125). BuyAssist credits wallet+day+kind; SubmitRanked
consumes it; assist token without credit is rejected.

## Modes
- **Guest:** instant browser play vs today's keeper.
- **Ranked:** Adena (or gnokey) submits move transcript + 0.05 GNOT stake;
  realm replays the transcript and records only verified scores.
- **Agent:** external agents submit the same transcript call via gnokey/MCP
  (see AGENTS.md); leaderboard marks human vs agent.
- **Watch:** every ranked entry stores its transcript; replay pages render
  the run move by move.

## Look
Cozy storybook tavern (art target:
art-examples/media-generation-bribe-the-keeper-mock-cozy-*.webp; pixel mock
rejected). Keeper face is the biggest element, speech bubble, three-lock
vault, Trust/Suspicion meters, prize-pool HUD, six move cards. Mock flaws
fixed in build: accurate meter widths, opened lock visibly open, LISTEN =
ear icon, title banner present.

## Route to submission
Fresh seedless local deployer key → Onyx testnet deploy (live,
bribethekeeper2) → DoraHacks submitted Dec 14 as Build 54385, Under
Review (batch-2 cutoff Dec 16 01:00 UTC) → mainnet deploy from same key
+ Details lines before Dec 18 08:00 WIB → optional 5 GNOT pool seed
only with explicit user approval.

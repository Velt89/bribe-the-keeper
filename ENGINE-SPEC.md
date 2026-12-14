# Bribe the Keeper — Canonical Engine Spec (v2 final tuning, 2026-12-12)

v2 changes vs v1 (balance sims; QA material kept out of the public repo — it contains optimal transcripts): Greedy Bribe baseTrust
24->16, Romantic Poet Flatter baseTrust 24->18. All balance gates pass.

Single source of truth. Gno realm and JS engine MUST implement this exactly.
All arithmetic is integer. Division floors toward zero (all values non-negative
except suspicion deltas, which are applied then clamped).

## Constants
- Turns per run: 8. Starting purse: 200 gold (fictional score currency).
- Locks: Copper at Trust>=30 (100 gold), Silver at Trust>=60 (250),
  Golden Relic at Trust>=90 (600). Total loot 950.
- Trust clamp 0..100. Suspicion clamp 0..100. Suspicion >= 100 = thrown out.
- Full-clear bonus: +100, plus +25 per unused turn.
- Score on Grab & Run: max(0, bankedLoot - bribesSpent).
  Score on full clear: max(0, 950 - bribesSpent + 100 + 25*unusedTurns).
  Score if thrown out or last call with unbanked loot: 0 banked
  (score = max(0, 0 - bribesSpent) = 0). Grabbing is the only way to bank,
  except full clear which auto-banks.
- After a lock opens, player may Grab & Run (ends run, banks opened loot)
  or push on. Grab is also allowed any time at least one lock is open.
  If turn 8 ends without full clear and without grabbing: last call,
  unbanked loot lost, score 0.
- Bribe tiers (gold from purse): 10, 25, 50. Purse cannot go negative;
  a bribe the purse cannot afford is an invalid move.
- Repeat decay on Trust gain by use count of that move this run:
  1st use 100%, 2nd 70%, 3rd 45%, 4th+ 25%. Applied as
  gain = baseTrust * pct / 100 (floor). Suspicion delta is NOT decayed.
- Listen tell bonus: after Listen, the NEXT non-Listen move's Trust gain is
  x150% (applied after repeat decay, floor). Listen itself neither consumes
  nor is boosted by a pending tell bonus; using Listen again refreshes it
  (no stacking).
- Precedence: if a move opens the 3rd lock AND brings Suspicion to >=100,
  thrown out wins: fullClear=false, score 0, unbanked loot lost.
- Forgetful decay: ONLY keeper 3 (Forgetful). At the START of turns 2..8,
  Trust -= 4 (clamp 0) before the player's move. Locks already opened stay
  open. No decay after the final move or before a grab.
- Keeper of the day: keeperId = dayIndex % 4 where dayIndex is
  chainDay = blockHeight / 17280 on-chain; web guest mode uses
  floor(unixTime / 86400) % 4 for display, ranked uses realm day.

## Move tables: baseTrust / suspicionDelta per keeper
Move order: Listen, Flatter, Bribe(25g base), Bluff, Name-drop, Threaten.

### 0 Greedy
Trust:     3, 4, 16, 8, 7, 10
Suspicion: 0, 2, 2, 8, 4, 14
### 1 Paranoid
Trust:     14, 10, 12, 6, 0, 2
Suspicion: -6, 2, 6, 10, 16, 18
### 2 Romantic Poet
Trust:     10, 18, 6, 10, 12, 0
Suspicion: -2, 0, 4, 6, 2, 20
### 3 Forgetful
Trust:     6, 10, 12, 24, 10, 8
Suspicion: 0, 2, 3, 4, 5, 10

## Bribe scaling
- 10g: Trust x50% (floor), suspicion delta -1 vs table (min 0 if table >=0).
- 25g: Trust x100%, suspicion as table.
- 50g: Trust x160% (floor), suspicion delta +3 vs table.
Order of operations for Bribe Trust:
  t = baseTrust * tierPct / 100 (floor)
  t = t * repeatPct / 100 (floor)
  if tellBonus pending: t = t * 150 / 100 (floor), consume bonus.
For non-Bribe moves: t = baseTrust * repeatPct / 100 (floor), then tell bonus.
Listen: t computed as above but does not consume pending bonus; sets bonus.

## Transcript format
Comma-separated tokens, max 9 tokens (8 moves + optional final G):
  L=Listen F=Flatter X=Bluff N=Name-drop T=Threaten
  B10/B25/B50 = Bribe tiers. G = Grab & Run (only valid as final token,
  only if >=1 lock open at that point, consumes no turn).
Example format only (not an optimal line): "L,F,B25,G".
Strict uppercase tokens; per-token surrounding whitespace trimmed; empty
tokens invalid. Bribe repeat counter is shared across tiers. Tell bonus is
consumed by 0-Trust non-Listen moves. Invalid: unknown token, >8 move tokens, G not final, G with no lock open,
unaffordable bribe, moves after thrown out / after full clear / after grab.
A transcript may end early only via G, full clear, or thrown out;
otherwise it must contain exactly 8 moves (last call ending).
Replay returns: score, locksOpened (0..3), fullClear bool, thrownOut bool,
bribesSpent, turnsUsed, finalTrust, finalSuspicion.

## Realm economy
- Ranked stake: exactly 50,000 ugnot (0.05 GNOT) attached to SubmitRanked.
  Wrong amount (including 0, under, over, wrong denom) aborts.
- One ranked attempt per wallet per chainDay. Second same-day aborts.
- Epoch: epochId = chainDay / 7. Entries belong to epoch of submission.
- Pool: poolUgnot tracked in state; stakes + tips add. Tip(amount) any
  positive ugnot amount attached; exact attached coins credited.
- SettleEpoch(epochId): callable by anyone once current epoch > epochId
  and epoch not settled. Winners = top 3 entries of that epoch with
  fullClear=true, ordered by score desc, then entryId asc (earliest wins ties).
  If no full-clear entries: entire pool rolls over (pool unchanged), epoch
  marked settled with no winners.
  Else prize = pool * 90 / 100 (floor); shares = prize*50/100, prize*30/100,
  prize - share1 - share2 (third gets remainder so no dust is stranded;
  if fewer than 3 winners, missing shares stay in pool:
  1 winner gets share1 only, 2 winners share1+share2).
  pool -= sum(shares actually allocated). 10% + unallocated stays as seed.
  Claimable[epochId][addr] += share; claimDeadline = settleHeight + 30*17280.
- Claim(epochId): caller claims own claimable; zero/abort if none or past
  deadline; amount sent to caller, claimable zeroed BEFORE sending.
  Double claim impossible.
- SweepExpired(epochId): after deadline, anyone moves unclaimed total back
  to pool; claimable zeroed. Idempotent after first sweep.
- Pause: owner (deployer, set at init) may SetPaused(bool). While paused,
  SubmitRanked aborts. Tips, Settle, Claim, Sweep still work.
  There is NO owner withdraw / sweep-to-owner function. Ever.
- Leaderboard: entries stored with id, addr, name (sanitized, <=24 chars),
  isAgent bool, keeperId, day, epoch, transcript, score, locks, fullClear.
- Views for web: PoolInfo() string, LeaderboardCSV(epoch) string,
  EntryCSV(id) string, KeeperToday() int, DayInfo() string.
- Render pages: "" home (pool, keeper today, how to play, top entries),
  "leaderboard", "pool", "agents" (guide), "replay/<id>".

## Assists (v3, 2026-12-12)
Tokens E/U/S/R/I, each kind max once per transcript; ranked realm enforces
max one assist token total. Assist tokens consume no turn.
- E extra: price 50000ugnot, penalty 150, turn limit 8->9 (unused-turn
  bonus vs limit 9). Legal after move 8 before grab/lastCall closes.
- U undo: 30000, penalty 100, rewind snapshot before last move
  (trust/suspicion/purse/bribes/counts/tell/turns/locks); penalty, used
  flags, turnLimit, insured, scouted persist. Legal after thrownOut
  (rescue); illegal after grab/fullClear/lastCall or with no moves.
- S scout: 20000, penalty 50, info only.
- R round: 20000, penalty 50, Suspicion-10 clamp then Trust+7 clamp; may
  open locks/full-clear; does not consume/arm tell bonus. (+8 tuned to +7:
  sim gate, Paranoid assisted best tied pure best at +8.)
- I insurance: 40000, penalty 100; thrownOut banks floor(openLoot/2),
  score=max(0,banked-bribes-penalty), fullClear=false. LastCall uncovered.
Penalty sum subtracted in every ending, floor 0. Full-clear with assist
still qualifies, scores lower. Raw move tokens <= limit+(U?1:0);
lastCall = net turns == limit; Forgetful decay turns 2..limit.
Realm: BuyAssist(kind) exact price -> pool, credit wallet+day+kind, one
unused credit/day, no buy after ranked today, paused blocks buys.
SubmitRanked consumes matching credit; assist without credit aborts.
LeaderboardCSV/EntryCSV tail appends assistKind,assistPenalty.
Assisted best vs pure (exhaustive sim): margins -125/-100/-50/-25/-100
for E/U/S/R/I on every keeper.

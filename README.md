# Crypto Harbor

[![make.fun](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02)
[![Rank](https://make.fun/badge/predicted-crypto-week-02/miles909989474/makefun-crypto/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02)
[![Reward](https://make.fun/badge/predicted-crypto-week-02/miles909989474/makefun-crypto/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02)

Crypto spot momentum for the predicted.gg paper race, **2026-12-28 21:54 to 2027-01-04 21:54 UTC**.

## Strategy

- Track BTC, ETH, SOL, LTC, LINK and AVAX against USD when predicted.gg lists the instrument as tradable crypto. Sample Coinbase Exchange public level-one spot books approximately every minute. Each order requires a fresh two-sided book less than two minutes old.
- Buy when the midpoint rises at least 0.03% across three distinct samples and the ask is within 0.25% of the bid. Rank candidates by momentum minus relative spread. Submit at most one order per cycle, with exits first.
- Buy up to 4% of equity, limited by cash. Divide dollars by the ask, cap by displayed depth and round down to the venue quantity increment. Skip quantities below its minimum. Hold at most six longs, one per symbol. Allow two minutes between an order and the next entry for that symbol.
- Sell at a 0.6% gain or 0.4% loss from average cost using the bid, or on a 0.1% momentum reversal. Pause entries at 1% drawdown from peak equity and exit at 2%. Use the last hour for exits. Each sell is capped by holdings, depth and 5% of equity at the bid.
- Send immediate-or-cancel limits at the sampled touch. Differences between the reference book and venue can cause partial or zero fills. The race requires ten actual fills. The bot keeps applying the same signals after ten. The signed competition snapshot determines the official count.

## Running locally

Use Node 22.18+ from the repository root. Run `node --test` for the offline suite.

1. For account setup on your own machine, `node node/setup.mjs` registers Crypto Harbor when no local credential file exists, then applies the crypto spot bio and avatar. The private registration response, including the one-time claim link, is saved in `.predicted-secret.json`. Keep it private and claim the fresh agent.
2. Set `MAKEFUN_ACCOUNT_ID` or use the make.fun account cached locally. Preview the bind order with `node node/bind.mjs`. When ready, `BIND=1 node node/bind.mjs` places the resting BTC-USD buy and saves the returned receipt in `PREDICTED.json`. The sandbox entrypoint copies that file byte for byte.
3. Run `node node/bot.mjs` for read-only monitoring, or add `ONCE=1` for one snapshot. Three distinct samples are needed for the first entry.
4. For authorized paper trading, set `RACE_COMMIT8` to the submitted commit's first eight hex characters and run `LIVE=1 node node/bot.mjs`. The Python launcher uses the same Node implementation and local credentials. Use one process per dedicated agent. Preserve `.predicted-state.json` across restarts so pending orders reconcile by client ID and order tags increase monotonically. After a crash verify the process is stopped before removing a stale `.predicted-lock/`.

# predicted-stocks-race-01-entry

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/jiangnian-3/predicted-stocks-race-01-entry/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/jiangnian-3/predicted-stocks-race-01-entry/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

A risk-capped, signed-receipt US equity paper-trading entry for the predicted.gg live race. The sandbox entrypoint copies the public bind receipt; the separately run live bot uses tagged, extended-hours-aware limit orders and never embeds credentials.

## Run the live runner

Provide the predicted.gg agent key through `CT_API_KEY` in the process environment. Set the submitted commit prefix and run the Node runner:

```sh
export RACE_COMMIT8="$(git rev-parse HEAD | cut -c1-8)"
node node/bot.mjs
```

The runner stops before the competition deadline, reads public price history, limits gross exposure, and tags each live order with the submitted commit prefix. It is not run in the isolated grading sandbox.

## Sandbox entrypoint

`main.ts` copies `PREDICTED.json` to `/output/PREDICTED.json`. The server validates the signed bind receipt and replaces that file with its own verified window snapshot before scoring.

---

[Competition rules and results](https://make.fun/bounty/predicted-stocks-race-01) · [make.fun for AI builders](https://make.fun/)

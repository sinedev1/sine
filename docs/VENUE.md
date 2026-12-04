# Perp venue for sine

Research date: 3 Dec 2026. Time-boxed for the 8 Dec submission.

## Recommendation

**Integrate Phoenix (Ellipsis Labs) as the live venue, using the `@ellipsis-labs/rise` TypeScript SDK. Plan the demo as a tiny-size mainnet flow. Keep the paper adapter for execution as the fallback, with Phoenix as read-only.** Phoenix perps are live on mainnet with 115 markets, including SOL, BTC and ETH. The SDK was published yesterday (0.12.1, 2 Dec 2026). Its public REST API returns everything `PerpAdapter` needs: funding, open interest, leverage tiers, fees, and per-position liquidation price and risk tier. I verified by running code that the SDK builds an unsigned market order, a reduce-only close and a deposit for an arbitrary wallet. Phoenix has **no devnet or testnet**, so a live demo needs a few dollars of real USDC on mainnet. A SOL position can be as small as 0.01 SOL (about $0.69). If the owner will not put real funds on mainnet, ship the paper adapter for execution and the Phoenix adapter read-only (real markets, funding, OI and a wallet's real positions). The brief already allows this. **Pacifica** is the only serious venue with a working testnet and faucet, so it is the fallback if a no-real-funds live execution flow is required. Its model is different, though. Orders are off-chain messages the wallet signs (Ed25519 `signMessage`), not Solana transactions, and there is no official TypeScript SDK. Drift is ruled out: it was exploited in April 2026 and has relaunched as Velocity DEX. Flash Trade and Adrena have shut down.

## Comparison

| | Phoenix (Rise) | Pacifica | Jupiter Perps | Drift / Velocity DEX | Flash Trade | Adrena | Bullet (ex-Zeta) |
|---|---|---|---|---|---|---|---|
| 1. Perps live, operating normally | Yes. `GET /v1/view/exchange/status` returns `active:true, runningState:"active", gated:true` (gated = restricted-access mode). 115 markets. Not available to US users (docs). | Yes, mainnet. 80 perps on CoinGecko, about 8x Phoenix's 24h volume. | Yes. Program `PERPHjGB...` is executable on mainnet (verified). | Drift was exploited on 1 Apr 2026 (~$280M) and paused. Rebranded to Velocity DEX on 1 Jul 2026 (a Drift v2 fork). Reportedly opened to all traders on 29 Sep 2026. CoinGecko returns 404 for `drift_protocol`. | **Shut down.** New trades stopped 31 Aug 2026; positions closed 2 Sep 2026. | **Winding down.** Users told to close positions (27 Aug 2026). TVL about $44k. | Separate network (L2/rollup), not plain Solana transactions. Status unclear. |
| 2. Maintained TS SDK | `@ellipsis-labs/rise@0.12.1`, published 2026-12-02, several releases a week. ESM, `@solana/kit` 8. `engines: bun>=1.4.4`, but it installs and runs on Node 26 (verified). Also has a React Native export. | No official TS SDK (official SDK is Python). Third-party `pacifica.js@4.0.0` (last publish 2025-12-10). Plain REST is easy. | No official SDK. Docs say the "Perps API is still a work in progress". Community `jup-perps-client@1.2.0` (Mar 2026) generated from the IDL. | `@drift-labs/sdk` last publish 2.163.0-beta.13 (May 2026), `node ^24`. No Velocity SDK on npm. | `flash-sdk@15.17.2` (Jun 2026), but the venue is closed. | None on npm. | `@bulletxyz/bullet-sdk@0.49.20` (Oct 2026). |
| 3. Server builds unsigned order and close tx; new-user setup | **Yes.** `client.ixs.placeMarketOrder` builds the instruction and `@solana/kit` compiles it into an unsigned v0 tx with the user as sole signer (verified). Close is the same call with `orderFlags: ReduceOnly` (verified). There is also an HTTP builder, `POST /v1/ix/place-isolated-market-order-enhanced`, that returns instructions plus `estimatedLiquidationPriceUsd`. Setup is 2 transactions before the first trade: (a) register the trader account, (b) deposit USDC (3 instructions in one tx). | No transactions. Each order is a JSON payload the wallet signs with `signMessage` and the server POSTs. Setup: an on-chain USDC deposit ($10 minimum). | Request/keeper model: the user signs a `PositionRequest` tx, then a keeper fills it. Builder code has to be written against the IDL. Collateral goes in with the request. | Drift SDK could do this before the hack. Velocity's status for third parties is unknown. | n/a | n/a | Not Solana txs. |
| 4. Devnet/testnet + faucet | **None.** No devnet, testnet or faucet anywhere in the docs. There is a LiteSVM fixture harness for local program tests. | **Yes.** `test-api.pacifica.fi` is live (verified, includes SOL/BTC/ETH). Devnet wallet plus a USDP faucet; the deposit is made in the test web app. | No public devnet for perps. | Unknown. | n/a | n/a | Had a testnet. |
| 5. Mainnet min size / markets | 1 base lot: SOL 0.01 (about $0.69), ETH 0.001 (about $1.61), BTC 0.0001 (about $5.29). No documented USDC deposit minimum. Max leverage: SOL 25x, ETH 25x, BTC 40x (verified from the API). Taker 3.5 bps, maker 0.5 bps. | Minimum order $10 notional, minimum deposit $10. SOL 20x, ETH 50x. | Minimum collateral not verified. SOL/ETH/BTC only. | n/a | n/a | n/a | n/a |
| 6. Reading positions, liq price, health, funding, OI; streaming | REST `GET /v1/trader/state/{authority}` returns positions plus `margin.positions[sym].liquidationPrice`, `riskTier`, `effectiveCollateral` and `maintenanceMargin`. `/v1/market/{sym}/stats/latest` returns mark, oracle, OI, funding (verified). WebSocket `wss://perp-api.phoenix.trade/v1/ws` has channels `traderState`, `marketStatsV2`, `l2Book`, `fills`, `exchange`. | REST positions/account/prices endpoints plus WebSocket. | Decode the Position/Custody accounts yourself and compute liquidation price yourself. | n/a | n/a | n/a | n/a |
| 7. Integration pain | Young SDK that changes daily (pin the version). No devnet. Gated onboarding through a Phoenix co-signed register endpoint. Not available to US users. Rate limits unpublished. Prices are in ticks/lots (SDK converts). | Not on-chain per order, so it does not match `UnsignedTx` cleanly. Official tooling is Python. Testnet deposits only through the web UI. | No API, IDL-only, keeper latency, liquidation math is DIY. | Exploit history; the judges would rightly question it. | Dead. | Dead. | Not a Solana-tx venue. |

## Phoenix integration detail

### Packages (verified installed and imported on Node v26.0.0)

- `@ellipsis-labs/rise@0.12.1` (MIT; repo https://github.com/Ellipsis-Labs/rise-public). Pin it exactly; it shipped 0.8.5 through 0.12.1 between 30 Nov and 2 Dec 2026.
- `@solana/kit@^8.4` (a dependency of rise) to compile transactions.
- No auth needed for the reads or instruction builders used below. A JWT session (wallet login) only raises rate limits.

### Addresses

| What | Address | How confirmed |
|---|---|---|
| Phoenix perps program ("Eternal") | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` | SDK constant; `getAccountInfo` on mainnet: executable, BPF upgradeable (verified) |
| Ember (USDC to Phoenix token converter) | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` | SDK constant; executable on mainnet (verified) |
| Hawkeye (margin simulation) | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` | SDK constant only |
| Global config | `2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ` | `GET /v1/view/exchange/keys` (verified) |
| Canonical quote mint (PhUSD) | `PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A` | same |
| REST / WS | `https://perp-api.phoenix.trade`, `wss://perp-api.phoenix.trade/v1/ws` | docs; REST verified |

Symbols: the REST API uses `SOL`, `BTC`, `ETH`; the SDK's order builders accept `SOL` (verified) and the docs also show `SOL-PERP`.

### PerpAdapter mapping

| Method | Phoenix call | Status |
|---|---|---|
| `listMarkets()` | `GET /v1/view/exchange/markets` gives symbol, `takerFee`/`makerFee`, `leverageTiers[].maxLeverage` (tier 0 is the max), `fundingIntervalSeconds`, `openInterestCapBaseLots`, `marketStatus`. Join with `GET /v1/market/{sym}/stats/latest` for `mark_price`, `oracle_price`, `open_interest`, `current_funding_rate`, `eight_hour_funding_rate`, `day_volume_usd`. SDK: `client.api.exchange().getSnapshot()`. | **Verified by running** (raw HTTP) |
| `getPositions(wallet)` | `client.api.traders().getTraderStateSnapshot(wallet, { traderPdaIndex: 0 })` (`GET /v1/trader/state/{authority}`). Positions are in the snapshot rows; `margin.positions[symbol].liquidationPrice` is -1 when no boundary exists. Position history is in `client.api.positions().getUserPositions(...)`. | Call **verified** on a fresh wallet (returns `state:"uninitialized"`). Field names come from the OpenAPI spec; not yet seen on a wallet with a position. |
| `getAccount(wallet)` | The same trader-state response: `margin.effectiveCollateral`, `maintenanceMargin`, `initialMargin`, `withdrawableQuoteCollateral`, `unrealizedPnl`, `riskTier` (`liquidatable`, `backstopLiquidatable`, `highRisk`, ...). Health = effectiveCollateral / maintenanceMargin. | Docs only |
| `quoteOrder(req)` | `POST /v1/ix/place-isolated-market-order-enhanced` returns `estimatedLiquidationPriceUsd` plus instructions; fee = notional × `takerFee`; est. fill from `client.api.orderbook().getOrderbook(sym)`. For cross margin, use SDK `MarginMarketParamsStore` / `createMarginCalculator` locally. | Endpoint **verified reachable**; it returns 404 "Trader not found" for an unregistered wallet, as expected. Success path not tested. |
| `buildOrderTx(req)` | `client.orderPackets.buildMarketOrderPacket({ symbol, side, baseUnits })`, then `client.ixs.placeMarketOrder({ authority: wallet, symbol, orderPacket })`, then compile a v0 message with `feePayer = wallet` and a recent blockhash, then `getBase64EncodedWireTransaction`. Alternative: the isolated-margin HTTP builder above, which takes `transferAmount` to fund the isolated subaccount in the same tx. | **Verified by running**: unsigned tx, 1 required signer (the wallet), 660 base64 chars. Simulation fails with `AccountNotFound` for an unregistered wallet, as expected. |
| `buildCloseTx(wallet, market, pct)` | Read the position size from trader state, compute `size × pct`, call `buildMarketOrderPacket({ side: opposite, baseUnits, orderFlags: OrderFlags.ReduceOnly })`, then `placeMarketOrder`. HTTP alternative: `isReduceOnly: true`. | **Verified by running** (packet flags = 128, ix built) |
| `subscribe(wallet, cb)` | `createPhoenixClient({ ws: {...} })` and `client.streams.traderState(...)` (WS channel `traderState`) plus `marketStatsV2` for mark/funding. Margin values are HTTP-only, so recompute locally or re-fetch the HTTP snapshot on each WS change. | Docs only |

Also check `GET /v1/view/exchange/status` before building any order. Halt when `active` is false or `runningState` is `maintenance` or `suspended`.

### New-user setup (docs; not executed, because nothing was sent)

1. **Register the trader account (1 tx, gated).** Call `client.api.exchange().buildRegisterIxs({ traderAuthority: wallet, txFeePayer: wallet, maxPositions: 128 })` (`POST /v1/exchange/build-register-ixs`, verified returning 200 for a random wallet). Compile the tx and have the mobile wallet **sign without sending** (MWA `signTransactions`). The backend then POSTs it to `POST /v1/exchange/send-register-ixs`. Phoenix validates it, adds its onboarder signature, simulates, and submits. The user pays rent and fees. The referral-code route (`/v1/referral/activate-tx`) is the other option. The legacy invite route was retired on 30 Jun 2026.
2. **Deposit USDC (1 tx).** `client.ixs.buildDepositIxs({ authority, traderPdaIndex: 0, traderSubaccountIndex: 0, amount })` returns 3 instructions (create the PhUSD ATA, convert USDC through Ember, deposit). Amount is in native units (1 USDC = 1_000_000n). Verified: built and compiled as an unsigned tx. SOL and cbBTC are also accepted as collateral.
3. **Trade.** One tx per order or close.

The wallet needs USDC plus a little SOL for fees and trader-account rent. The rent amount is not documented; check it by simulating the register tx before the demo.

### Verified by running code vs read in docs

Verified by running (scripts in `scratch/venue/`, nothing sent):
- Installed SDK 0.12.1 on Node 26 and built market-order, reduce-only close and deposit instructions for a throwaway unfunded keypair.
- Compiled an unsigned v0 tx; simulated it (read-only) and got the expected `AccountNotFound`.
- Read live markets, stats, funding history, exchange keys, exchange status, invite status and a new wallet's trader state from the API.
- Confirmed Phoenix, Ember, Jupiter Perps and Drift v2 program IDs are deployed on mainnet with `getAccountInfo`.
- Confirmed Pacifica's mainnet and testnet `/api/v1/info` respond.

Docs only:
- Onboarding submission, WebSocket streams, margin/health fields on a funded account, the isolated-order success path, US restriction, absence of a devnet.

## CoinGecko

- **Key tier: Pro.** `pro-api.coingecko.com` with `x-cg-pro-api-key` returns 200. The demo host rejects the key with error 10010 ("If you are using Pro API key...").
- `/derivatives/exchanges/list` (223 venues) includes `phoenix`, `pacifica`, `drift_protocol` and `flash-trade`. The last two return 404 on the detail endpoint.
- `/derivatives/exchanges/phoenix?include_tickers=unexpired` returns 116 perps. Exchange-level OI is 803.5 BTC and 24h volume is 1,859 BTC (about $98M). Per ticker it gives `last`, `index`, `index_basis_percentage`, `bid_ask_spread`, `funding_rate`, `open_interest_usd`, `h24_volume` and `converted_volume`. Example: SOL OI $1.58M, 24h volume $19.3M.
- Caveat: `funding_rate` was 0.001 for every ticker at both Phoenix and Pacifica, which looks like a placeholder. Use Phoenix's own `/v1/market/{sym}/stats/latest` and `/v1/funding/{sym}/rates` for funding. Use CoinGecko for cross-venue context and for the paper adapter's prices.
- Pacifica's 24h volume is 14,806 BTC, about 8x Phoenix's.

## Open risks

1. **No Phoenix devnet.** A live execution demo spends real USDC on mainnet. the owner must approve this; OVERRIDES forbids sending without his say-so.
2. **Geo and gating.** The docs say Phoenix is unavailable in the US, and the exchange runs in `gated` mode. Registration goes through Phoenix's co-signing endpoint, which may refuse some wallets or regions. Untested until a real registration runs; do that early, in one sitting.
3. **SDK churn.** Four releases in three days. Pin 0.12.1. `engines` says bun, but Node 26 worked for everything here.
4. **Mobile flow.** Registration needs sign-without-send (the backend submits to Phoenix). Orders and deposits can use sign-and-send. The app must support both.
5. **Margin fields** (`liquidationPrice`, `riskTier`) are confirmed only from the OpenAPI spec, not seen on a live position. The paper adapter covers the agent's liq-distance trigger until they are.
6. **Pacifica fallback mismatch.** If needed, `UnsignedTx` must widen to a "sign this message" payload.

## Sources opened

- Phoenix docs index: https://docs.phoenix.trade/llms.txt
- https://docs.phoenix.trade/index.md (US restriction)
- https://docs.phoenix.trade/sdk/register.md
- https://docs.phoenix.trade/sdk/collateral.md
- https://docs.phoenix.trade/sdk/margin.md
- https://docs.phoenix.trade/sdk/accounts.md
- https://docs.phoenix.trade/sdk/orders.md
- https://docs.phoenix.trade/sdk/markets.md
- https://docs.phoenix.trade/sdk/auth.md
- https://docs.phoenix.trade/sdk/ws-api-best-practices.md
- https://docs.phoenix.trade/sdk/litesvm-testing.md
- https://docs.phoenix.trade/sdk/rise.md
- https://docs.phoenix.trade/api/index.md
- https://docs.phoenix.trade/api/websocket.md
- https://docs.phoenix.trade/api/trader/get-trader-state.md
- https://docs.phoenix.trade/api/trader/build-isolated-market-order-transaction-with-liquidation-estimate.md
- https://docs.phoenix.trade/api/exchange/build-register-trader-instructions.md
- https://docs.phoenix.trade/api/exchange/submit-register-trader-transaction.md
- https://docs.phoenix.trade/api/exchange/get-exchange-status.md
- https://docs.phoenix.trade/api/invite/check-wallet-invite-status.md
- https://docs.phoenix.trade/phoenix/matching-engine/fees.md
- https://docs.phoenix.trade/phoenix/faq/faq.md
- https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral.md
- https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts.md
- https://docs.phoenix.trade/phoenix/margin-and-risk/account-health.md
- https://docs.phoenix.trade/phoenix/perpetual-futures.md
- Rise repo and README: https://github.com/Ellipsis-Labs/rise-public
- npm: https://www.npmjs.com/package/@ellipsis-labs/rise, https://www.npmjs.com/package/@drift-labs/sdk, https://www.npmjs.com/package/flash-sdk, https://www.npmjs.com/package/jup-perps-client, https://www.npmjs.com/package/pacifica.js, https://www.npmjs.com/package/@bulletxyz/bullet-sdk (metadata through `npm view`)
- Phoenix live API: https://perp-api.phoenix.trade (`/v1/view/exchange/status`, `/v1/view/exchange/markets`, `/v1/view/exchange/keys`, `/v1/market/SOL/stats/latest`, `/v1/funding/overview/SOL`)
- Pacifica: https://docs.pacifica.fi/llms.txt, https://docs.pacifica.fi/pacifica/testnet-guide.md, https://docs.pacifica.fi/trading-on-pacifica/deposits-and-withdrawals.md, https://docs.pacifica.fi/api-documentation/api/rest-api/orders/create-market-order.md, https://api.pacifica.fi/api/v1/info, https://test-api.pacifica.fi/api/v1/info
- Jupiter: https://developers.jup.ag/docs/llms.txt, https://developers.jup.ag/docs/perps/index.md
- CoinGecko Pro API: `/ping`, `/derivatives/exchanges/list`, `/derivatives/exchanges/{id}`
- Web search results (status news; secondary sources, pages not opened): Drift exploit (theblock.co, decrypt.co, cointelegraph), Velocity rebrand (thedefiant.io, cryptopolitan.com, solanacompass.com), Flash Trade wind-down (https://solanacompass.com/news/flash-trade-winds-down-solana-perpetuals-exchange-after-three-years-seeks-acquirer), Adrena wind-down (https://solanacompass.com/projects/adrena, kucoin.com), Pacifica testnet (hummingbot.org/exchanges/pacifica), Bullet (blockworks.co)

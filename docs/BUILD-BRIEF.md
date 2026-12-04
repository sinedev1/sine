<!-- Copy of the Claude Doc "Build Brief: Perp Companion Backend", exported 3 Dec 2026. See docs/OVERRIDES.md for later changes. -->

# Build Brief: Perp Companion Backend
 · 

## Mission
Build the backend for a consumer mobile perp trading app on Solana whose core feature is an always-on market agent that helps traders avoid emotional decisions. You (Claude Code) are building this largely unattended. Go is in finals and will pick it up for finishing touches next week, so the goal is a working, demoable backend, not a perfect one.
Positioning: trading built on psychology. The app uses behavioral science and AI to help traders stay consistent with their own strategy. The user makes every trade; the agent never trades for them. Use this framing in the README and in any user-facing copy the backend produces. Do not claim the app improves returns.
The same product is entered in two hackathons:
 | Hackathon
 | Submissions close
 | What it needs from us

 | Solana Foundation, Perps and Prediction Markets
 | Tue Dec 8, 2026, 4:00pm ET (1:00pm PT)
 | A perps product people would actually use. Judges score what is built during the hackathon.

 | Long Tail (CoinGecko x Superteam), Consumer Apps track
 | Dec 15, 2026, 23:59 UTC
 | Meaningful use of the CoinGecko API, documented in the README, with CoinGecko attribution in the app.

The frontend is out of scope for this brief. Go has existing branding and a mobile UI design and will build the client. Your job is the data layer, the agent, and a clean API the mobile app can call.
All code must be new work written during the hackathon window. Do not copy in code from older projects.

## Priority: the Dec 8 Solana submission
Everything through Dec 8 serves the Solana Foundation perps hackathon. Long Tail work starts only after that submission is in. Where this section and a later one disagree, this section wins.
The finish line. By end of day Dec 7, a deployed backend at a public URL that Go's mobile app can call to run this flow start to finish on Solana:
- Connect a wallet and sign in.

- Browse perp markets with price, funding, open interest, and volatility context.

- Open a leveraged position by signing a transaction the backend built.

- Record a thesis and invalidation conditions (or skip).

- Receive an agent alert when a trigger fires.

- See the reframed portfolio, with numbers hidden if the user chose that.

- Request a close, see the check-in, and close anyway or keep the position.

- Read a recap.

How it is judged. One question: could this be a real product people will actually use? In practice that means a real user and problem, a working end-to-end demo, a clear reason it belongs on Solana, and quality of execution. Only work built during the hackathon is scored.
Must be built by Claude Code for Dec 8
 | #
 | Item
 | Why it is required

 | 1
 | Public GitHub repo, created fresh, with license and README
 | The submission link; proves new work

 | 2
 | Database schema and migrations
 | Everything depends on it

 | 3
 | CoinGecko client and derived market stats
 | Market context and reframing

 | 4
 | Wallet sign-in (verify a signed message)
 | Identity without passwords

 | 5
 | Paper adapter
 | Guaranteed working demo and deterministic scenarios

 | 6
 | Live Solana perp adapter
 | The product must really be on Solana, not a simulation

 | 7
 | Thesis capture and invalidation conditions
 | Core product

 | 8
 | Trigger engine and agent alert messages
 | Core product

 | 9
 | Close check-in
 | Core product, the signature moment of the demo

 | 10
 | Reframed portfolio, hide-numbers setting, and recap
 | Core product, confirmed by Go

 | 11
 | Settings with an off switch for every agent feature
 | User control is a headline claim

 | 12
 | REST API with OpenAPI spec and a generated typed TypeScript client
 | Go connects the mobile app with no guesswork

 | 13
 | Deployment to a public HTTPS URL with a health check
 | The mobile app and judges need a live backend

 | 14
 | Demo scenario endpoint and seed data
 | Go can trigger a dip, alert, and check-in on camera

 | 15
 | npm run demo script that walks the whole flow from the terminal
 | Proof it works end to end before the app is connected

 | 16
 | README section "What was built during the hackathon" and "Why Solana"
 | Judges read these

 | 17
 | STATUS.md, DECISIONS.md, REQUESTS.md, and a draft SUBMISSION.md (project description, feature list, known limits)
 | Handoff and submission text

Not for Dec 8. Weekly process review, agent chat, long-tail token support, news, wallet-holdings endpoints, real push delivery, and anything on the stretch list. Stub the interfaces if needed and move on.
Go handles. The mobile app and all UI, the design brief, the demo video, API keys and accounts, choosing the hosting account, and the submission itself.
Where the product lives. The user-facing product is a mobile app that Go builds. Your output is the backend service it talks to, deployed and reachable, plus the typed client. Pick a simple host (Railway, Fly, or Render), add what you need to REQUESTS.md, and until Go provides access keep a one-command deploy script ready.

## Product concept
The agent watches the market so the trader does not have to. That is the whole product thesis, and every backend decision should serve it.
It rests on two findings from behavioral finance:
- Myopic loss aversion. Losses hurt roughly twice as much as equal gains feel good, and the more often people check a position, the more losses they see. Frequent checking leads to worse decisions, even for professional traders.

- Framing effect. The same result reads differently depending on how it is presented. A position that is up 30% overall but down 6% today feels like a loss if the screen leads with today.

How the product applies them:
- Thesis at entry. When opening a position, the user records why they are entering, their intended time horizon, and what would prove them wrong (invalidation conditions). This is optional and skippable.

- Quiet by default. The agent monitors continuously but only notifies when an invalidation condition is hit, liquidation risk crosses a threshold, or something material changes. Normal volatility produces no notification.

- Reframed performance. P&L is reported over the trade's intended horizon and at portfolio level. Drawdowns are shown against the asset's own typical volatility ("a 7% daily move happens about once every 9 days for this asset").

- Panic-close check. If the user closes a position while it is in drawdown and no invalidation condition has been met, the agent returns a short check-in: what has and has not changed since entry. The user can dismiss it instantly.

- Process over outcome. A periodic review scores decisions against the user's own stated plan, not against profit. This is the growth-mindset piece.

- Learns the user. The agent keeps a per-user memory of holdings, stated goals, past theses, and behavior patterns (for example, closes early on red days) and uses it to tailor what it says.

Check-less mode and recap (core feature, build in milestone 3)
This is the most direct application of the research and Go has confirmed it for the main build.
- Hide the numbers. A per-user setting (hide_pnl) with three levels: show everything, hide per-position P&L, hide all balances and P&L. When hidden, API responses omit or null the monetary fields and return a hidden: true flag so the client can render a calm state. The user can reveal at any time with one call.

- Recap. A digest generated on the user's chosen cadence (digest_cadence: daily, weekly, or off). It covers what changed for their positions, thesis status for each, anything that needs attention, and a single portfolio-level result for the period. Endpoints: GET /digests, GET /digests/latest.

- Long-term portfolio section. Positions tagged with a long horizon are grouped separately, default to hidden numbers and weekly recap, and are reported only at portfolio level.

- Safety override. High-severity triggers (invalidation hit, liquidation distance) always notify regardless of check-less settings. Hiding numbers must never hide risk.

Tone for all agent output: calm, specific, brief, never preachy. It is an assistant, not a gatekeeper.

## Hard rules
These are not negotiable. If a design choice conflicts with one, the rule wins.
User control
- The agent never blocks, delays, or modifies a trade. Every check-in is advisory and dismissible in one tap. The API must let a trade proceed without waiting on any agent call.

- The agent never places, closes, or changes a position on its own. No autonomous execution anywhere in this build.

- The backend never holds private keys or signs for the user. It builds unsigned transactions; the mobile wallet signs them.

- Every agent feature has a per-user off switch stored in settings, and the API respects it.

- Agent output is information, not financial advice. No price predictions, no "you should buy/sell". It reports facts, the user's own stated plan, and what has changed.

Safety while building
- Devnet or paper trading only. Never send a mainnet transaction or use real funds.

- Secrets live in .env only. Commit a .env.example with names and no values. Never commit or log a key.

- Agent claims about the market must come from fetched data, not model recall. Each agent message stores the data points it was based on.

Working unattended
- Do not stop to ask questions. Make the most reasonable choice, record it in DECISIONS.md with one line of reasoning, and keep going.

- If you need an API key or access you do not have, add it to REQUESTS.md (what, why, which plan or tier), build against a mock or recorded fixture, and continue. Go will fill requests in batches.

- Keep STATUS.md current: what works, what is stubbed, what is next, how to run it. Go should be able to read that one file and be oriented in two minutes.

- Commit small and often with clear messages. Keep main runnable at all times.

- Prefer a thin working slice of every feature over a polished version of one.

## Architecture and stack
A single TypeScript service with five modules and one Postgres database. Keep it a monolith; there is no time for anything else.
 | Module
 | Responsibility

 | market
 | CoinGecko client, caching, rate limiting, volatility and funding calculations

 | perps
 | Protocol adapter interface, paper-trading adapter, one live devnet adapter

 | agent
 | Trigger evaluation, LLM calls with tools, per-user memory, message generation

 | api
 | REST endpoints for the mobile app, wallet-signature auth

 | jobs
 | Scheduler and webhook/WebSocket consumers that feed the agent

Data flow: CoinGecko and the perp protocol feed market and perps. jobs runs cheap rule checks on a schedule and on incoming events. Only when a rule fires does it call agent, which uses the LLM to write a message. Messages are stored and delivered through api and push notifications.
Default stack (change only with a reason logged in DECISIONS.md):
- Runtime: Node 20+, TypeScript, Fastify or Hono

- Database: Supabase (Postgres, auth helpers, row-level security)

- LLM: Claude API with tool use. Use a small fast model for routine checks and a stronger model for check-ins and reviews.

- CoinGecko: official TypeScript SDK (@coingecko/coingecko-typescript); the CoinGecko MCP server is fine for your own exploration

- Solana: @solana/web3.js or @solana/kit, devnet RPC (the perps hackathon offers a free OrbitFlare RPC plan; add to REQUESTS.md if wanted)

- Push: Expo push notifications, behind an interface so it can be stubbed

- Tests: Vitest, with recorded API fixtures so tests run offline

Cost control matters because the agent is always on. Rule checks must be plain code. The LLM is called only on a fired trigger or a user request, never on a polling loop.

## Data layer: CoinGecko
CoinGecko is the single source of market truth for the agent. It is read-only; it cannot place trades. Read the docs index at docs.coingecko.com/llms.txt before writing the client, and confirm paths and parameters there rather than trusting this table.
 | Data
 | Endpoint
 | Tier
 | Used for

 | Live prices
 | /simple/price
 | Demo
 | Portfolio valuation, P&L

 | Price history
 | /coins/{id}/market_chart, /coins/{id}/ohlc
 | Demo
 | Volatility baselines, drawdown context

 | Perp tickers
 | /derivatives
 | Demo
 | Funding rate, open interest, basis, spread per contract (refreshes every 30s)

 | Perp aggregates
 | /derivatives/underlyings
 | Paid
 | Cross-venue funding and 1h/24h open-interest change per asset

 | Solana token and pool data
 | onchain token, pool, pool OHLCV
 | Demo
 | Long-tail tokens with no CoinGecko coin ID, liquidity checks

 | Wallet holdings
 | wallet balances, transfers
 | Paid
 | Agent's view of the user's spot portfolio

 | News
 | /news
 | Paid
 | "What changed" context in check-ins

 | AI insights
 | /insights
 | Paid
 | Optional extra context per coin

 | Trending, gainers and losers
 | /search/trending, top gainers/losers
 | Demo / Paid
 | Market mood, FOMO detection

 | Price-move events
 | Webhooks (cg.coin.price.moved)
 | Check docs
 | Waking the agent without polling

 | Streaming prices
 | WebSocket (CGSimplePrice, OnchainOHLCV)
 | Check docs
 | Liquidation-distance monitoring

The hackathon offers builders free API access. Reports say this is an Analyst plan covering REST and WebSocket but not webhooks (Go to confirm when claiming the key). Use WebSocket rather than webhooks for real-time triggers, and build every paid-tier feature behind a capability flag with a graceful fallback (for example, read wallet balances from Solana RPC if the wallet endpoints are unavailable).
Client requirements:
- One typed client module. Nothing else in the codebase calls CoinGecko directly.

- Cache by endpoint with TTLs that match each endpoint's update frequency. Respect rate limits with a queue and backoff.

- Record real responses as fixtures for tests and for offline demo mode.

- Log every endpoint used and why in the README section "How CoinGecko API is used". The Long Tail judges read this.

Derived metrics to compute and store (these power the reframing features):
- Rolling realized volatility per asset over 7, 30, and 90 days

- Distribution of daily and hourly moves, so any move can be expressed as "happens about once every N days"

- Max drawdown and typical recovery time per asset over the lookback window

- Funding rate percentile versus the asset's own 30-day history

- Open-interest change flags (sharp rise or drop)

## Perp protocol adapter
The live perp venue is not decided yet, so execution sits behind one interface and the paper adapter ships first. Everything else in the system talks only to the interface.
interface PerpAdapter {
  listMarkets(): Promise<Market[]>;              // symbol, max leverage, fees, funding
  getPositions(wallet: string): Promise<Position[]>;
  getAccount(wallet: string): Promise<Account>;  // collateral, margin, health
  quoteOrder(req: OrderRequest): Promise<Quote>; // est. fill, fees, liq price
  buildOrderTx(req: OrderRequest): Promise<UnsignedTx>;
  buildCloseTx(wallet: string, market: string, pct: number): Promise<UnsignedTx>;
  subscribe(wallet: string, cb: (e: PositionEvent) => void): Unsubscribe;
}
Build order:
- Paper adapter (required). Simulates positions, margin, funding accrual, and liquidation in the database using CoinGecko prices. This makes the whole product demoable with zero protocol dependency and is the fallback for both submissions.

- One live Solana adapter (required for Dec 8, time-boxed to one working day). Evaluate the Solana perp protocols that currently have a maintained TypeScript SDK and a working devnet deployment. Check their current docs and status rather than relying on recall; this space changes fast. Look at Phoenix first, since it is on the judging panel, and confirm from its docs that it offers perps with a usable SDK. Otherwise pick the one you can integrate fastest, log the choice and reasoning in DECISIONS.md, and note it in REQUESTS.md so Go can confirm or redirect.

- If full order building is not stable within the time box, reduce the live adapter to read-only (real markets, funding, and a wallet's real positions) and keep the paper adapter for execution. Say so plainly in the README. Do not sink the timeline here.

Every adapter must report liquidation price and margin health per position. The agent's liquidation-distance trigger depends on it.

## Data model
Start with these tables. Add columns as needed, but keep the names so the frontend can rely on them.
 | Table
 | Key fields
 | Notes

 | users
 | wallet address, created_at
 | Wallet is the identity. No email or password.

 | settings
 | user_id, agent_enabled, checkins_enabled, notify_level, quiet_hours, max_leverage_nudge, hide_pnl, digest_cadence
 | Every agent feature has a switch here.

 | positions
 | user_id, market, side, size, entry_price, leverage, liq_price, opened_at, closed_at, adapter
 | Mirrored from the adapter.

 | theses
 | position_id, reasoning, horizon, target, created_at
 | Free text plus structured horizon. Optional per position.

 | invalidations
 | thesis_id, type, params, status
 | Typed conditions: price level, time elapsed, funding above X, OI drop, custom text.

 | triggers
 | user_id, position_id, kind, fired_at, data_snapshot
 | What woke the agent and the data at that moment.

 | agent_messages
 | user_id, position_id, kind, body, evidence, delivered_at, dismissed_at, user_action
 | evidence is the JSON of data points the message relied on.

 | decisions
 | user_id, position_id, action, followed_plan, context
 | One row per open, close, add, or reduce. Feeds the process review.

 | user_memory
 | user_id, key, value, updated_at
 | Agent's durable notes: goals, risk comfort, observed patterns.

 | market_stats
 | asset, window, volatility, move_distribution, funding_pctile, updated_at
 | Derived metrics from the data layer.

 | reviews
 | user_id, period, body, scores
 | Weekly process review output.

Use row-level security so a wallet can only read its own rows. The user must be able to view and delete everything in user_memory; expose that in the API.

## Agent engine
The agent has two layers: cheap deterministic triggers that run constantly, and LLM-written messages that run only when a trigger fires or the user asks.
Triggers (plain code, no LLM)
 | Trigger
 | Fires when
 | Default severity

 | invalidation_hit
 | Any invalidation condition on a thesis becomes true
 | High, always notify

 | liq_distance
 | Price is within a set percentage of liquidation (default 15%, then 7%)
 | High, always notify

 | funding_extreme
 | Funding for a held market is above the 90th percentile of its 30-day range
 | Medium

 | oi_shift
 | Open interest changes sharply in 1h for a held market
 | Medium

 | horizon_reached
 | The thesis time horizon has elapsed
 | Medium

 | abnormal_move
 | A move larger than the asset's typical range (beyond about 2 standard deviations)
 | Medium

 | normal_move
 | A move inside the typical range
 | Never notifies. Logged only.

 | close_in_drawdown
 | User requests a close while in loss and no invalidation is hit
 | Returns a check-in inline

 | overtrading
 | Unusual burst of opens and closes versus the user's own baseline
 | Low

Thresholds are per-user settings with these defaults. Respect quiet hours for everything except high severity.
LLM tools
Give the model these tools and require it to use them for any market claim: get_price, get_history_stats, get_funding_and_oi, get_news, get_position, get_thesis, get_user_memory, write_user_memory. No trading tools. The agent cannot build or submit transactions.
Behaviors to implement
- Thesis capture. Turn the user's free-text reasoning into a structured thesis and suggested invalidation conditions. The user confirms or edits; nothing is saved without confirmation.

- Alert message. For a fired trigger, write two to four sentences: what happened, how it relates to the user's thesis, and the relevant facts. No recommendation to buy or sell.

- Close check-in. For close_in_drawdown, return a compact card: thesis in the user's own words, invalidation status (hit or not), how common this size of move is for the asset, and what has changed since entry. Must return fast (target under 2 seconds; fall back to a template built from stored stats if the LLM is slow). The close proceeds regardless.

- Reframed position summary. P&L over the thesis horizon, portfolio-level P&L, drawdown versus typical volatility, distance to liquidation.

- Weekly process review. Score each decision on whether it followed the user's own plan. Highlight one thing done well and one pattern to watch. Never score on profit alone.

- Ask the agent. A chat endpoint where the user can ask about their positions or the market, grounded in the same tools.

- Memory. After interactions, store durable facts the user stated and patterns observed from decisions. Keep entries short and factual.

Every agent message is saved with its evidence and with the user's response (dismissed, read, acted). That history is what lets the agent learn and what makes the weekly review possible.
Write an evaluation script with at least ten scripted scenarios (normal dip, real invalidation, near liquidation, panic close, overtrading burst) and check that the right trigger fires and the message contains no advice language.

## API surface
REST with JSON, authenticated by a signed wallet message exchanged for a session token. Publish an OpenAPI spec at /docs; that spec is the contract Go builds the mobile client against.
 | Area
 | Endpoints

 | Auth
 | POST /auth/nonce, POST /auth/verify

 | Markets
 | GET /markets, GET /markets/:symbol (price, funding, OI, volatility context)

 | Portfolio
 | GET /portfolio (reframed summary), GET /positions, GET /positions/:id

 | Trading
 | POST /orders/quote, POST /orders/build, POST /positions/:id/close/build, POST /tx/confirm

 | Thesis
 | POST /positions/:id/thesis/draft (agent structures free text), PUT /positions/:id/thesis, GET /positions/:id/thesis

 | Agent
 | GET /agent/feed, POST /agent/messages/:id/dismiss, POST /agent/chat, GET /positions/:id/close/checkin

 | Reviews
 | GET /reviews, GET /reviews/:id

 | Memory
 | GET /agent/memory, DELETE /agent/memory/:key

 | Settings
 | GET /settings, PUT /settings, POST /push/register

 | System
 | GET /health, POST /webhooks/coingecko

Two design constraints:
- close/build and close/checkin are separate calls. The client can request both in parallel and is never forced to wait for the check-in.

- Include a POST /demo/scenario endpoint (dev only) that replays a recorded market scenario against the paper adapter, so the demo video can show a dip, an alert, and a check-in on demand.

## UI and design
Left blank on purpose. Go has a separate design brief and will add it here. Do not make UI or visual design decisions; build only the backend and the API contract.

## Milestones
The Dec 8 deadline leaves about four build days, so the first three milestones must produce an end-to-end demo on the paper adapter. Work in this order and do not start a milestone until the previous one runs.
 | #
 | Target
 | Deliverable
 | Done when

 | 1
 | Dec 4
 | Repo scaffold, database schema, CoinGecko client with cache and fixtures, derived market stats
 | GET /markets/SOL returns live price, funding, OI, and volatility context

 | 2
 | Dec 5
 | Paper adapter, positions, thesis capture, trigger engine, live Solana adapter started (read markets and positions)
 | A scripted price path fires the correct triggers in tests

 | 3
 | Dec 6
 | Agent messages, close check-in, reframed portfolio, hide-numbers and recap, full API with OpenAPI spec, demo scenario endpoint
 | The demo scenario runs start to finish from curl

 | 4
 | Dec 7
 | Live adapter order building, deployment to a public URL, typed client, README, eval script, STATUS.md handoff
 | Go can clone, run one command, and connect the mobile client

 |  | Dec 8, 1:00pm PT
 | Perps hackathon submission
 | Go submits with demo video

 | 5
 | Dec 9 to 11
 | Paid-tier CoinGecko features: wallet holdings, news, webhooks or WebSocket for real-time triggers, long-tail token support through onchain endpoints
 | Agent alerts fire from live events, not polling

 | 6
 | Dec 12 to 13
 | Weekly process review, agent chat, memory view and delete, items picked from the stretch list
 | Each has an endpoint and a test

 | 7
 | Dec 14
 | Freeze, README "How CoinGecko API is used", attribution, cleanup
 | Fresh clone passes setup and tests

 |  | Dec 15, 3:59pm PT
 | Long Tail submission
 | Go submits on Superteam Earn

If you fall behind before Dec 8, cut in this order: push delivery, eval script breadth, live order building (fall back to read-only). Never cut the paper adapter, thesis capture, triggers, the close check-in, hide-numbers and recap, or deployment. Those are the product.

## Definition of done
The backend is ready for handoff when all of these are true:
- npm install && npm run dev starts the service from a fresh clone using only .env.example names

- Runs fully in offline demo mode from fixtures with no API keys

- Tests pass, including the trigger scenarios and the agent evaluation script

- OpenAPI spec is served and matches the implemented endpoints

- A trade can be quoted, built, and closed on the paper adapter without any agent call succeeding

- Every agent feature can be turned off in settings and the API honors it

- No secrets in the repo or logs; no mainnet transactions anywhere

- README covers setup, architecture, and "How CoinGecko API is used" with every endpoint listed

- CoinGecko attribution text is exposed for the app to display

- STATUS.md, DECISIONS.md, and REQUESTS.md are current

## Open questions for Go
None of these block you. Proceed on the stated default and record it.
 | Question
 | Default until answered

 | Which live Solana perp protocol?
 | Paper adapter first; you pick the fastest devnet integration and log it

 | Which CoinGecko plan does the hackathon access include?
 | Assume Analyst tier without webhooks once Go supplies the key; Demo tier and fixtures until then

 | Exact submission requirements and judging criteria for each hackathon
 | Public GitHub repo, README, and a demo video of at most three minutes; code must be new work from Dec 1

 | Which assets to support at launch?
 | SOL, BTC, ETH perps plus five long-tail Solana tokens for the Long Tail theme

 | App name and agent name
 | Use placeholders APP_NAME and AGENT_NAME in config

 | Push notifications provider
 | Expo push, stubbed until a token is provided

Keys Go will supply through .env: CoinGecko API key, Claude API key, Supabase URL and service key, Solana devnet RPC URL. Request anything else in REQUESTS.md.

## Stretch list
Only after milestone 4. Each should be a small, self-contained addition. Go will mark which ones to build.
- Cooling-off timer the user can set for themselves (self-imposed, removable at any time)

- Leverage nudge that shows how liquidation distance compares with the asset's normal daily range

- Pre-commitment rules the user writes in advance ("if SOL falls below X, remind me of my plan")

- Spoken version of the recap, read aloud as a short morning brief

- Position journal with voice or text notes attached to each decision

- Funding cost projection over the thesis horizon

- Long-tail token risk card from onchain pool liquidity and holder data


/**
 * API types. Everything here comes from `schema.d.ts`, which is generated from
 * backend/openapi.json (`npm run gen:api`), so a contract change shows up as a
 * type error. `npm run check:api` also fails if an endpoint has no client call.
 * The API uses standard trading terms; the UI translates them into sine's words.
 */
import type { components } from "./schema";

type S = components["schemas"];

export type ApiError = S["Error"];
export type DataSource = S["DataSource"];
export type Health = S["Health"];

// markets
export type MarketList = S["MarketList"];
export type MarketSummary = S["MarketSummary"];
export type MarketDetail = S["MarketDetail"];
export type Funding = S["Funding"];
export type OpenInterest = S["OpenInterest"];
export type VolatilityContext = S["VolatilityContext"];
export type Move24h = S["Move24h"];
export type PerpVenue = S["PerpVenue"];
export type MarketStatsRow = S["MarketStatsRow"];

// auth
export type NonceResponse = S["NonceResponse"];
export type Session = S["Session"];
export type Me = S["Me"];

// trading
export type OrderSide = "long" | "short";
export type OrderRequest = S["OrderRequest"];
export type Quote = S["Quote"];
export type UnsignedTx = S["UnsignedTx"];
export type BuildResponse = S["BuildResponse"];
export type CloseBuildResponse = S["CloseBuildResponse"];
export type ConfirmResponse = S["ConfirmResponse"];
export type Position = S["Position"];
export type Portfolio = S["Portfolio"];

// thesis
export type Thesis = NonNullable<S["Thesis"]>;
export type Invalidation = S["Invalidation"];
export type ThesisInput = S["ThesisInput"];
export type InvalidationInput = S["InvalidationInput"];
export type InvalidationType = Invalidation["type"];
export type ThesisDraft = S["ThesisDraft"];
export type DraftInvalidation = ThesisDraft["draft"]["invalidations"][number];

// settings and triggers
export type Settings = S["Settings"];
export type SettingsUpdate = S["SettingsUpdate"];
export type TriggerSettings = S["TriggerSettings"];
export type TriggerKind = keyof TriggerSettings;
export type HidePnl = Settings["hide_pnl"];
export type Trigger = S["Trigger"];

// agent, check-in, reframed portfolio, recaps
export type AgentFeed = S["AgentFeed"];
export type AgentMessage = S["AgentMessage"];
export type CloseCheckin = S["CloseCheckin"];
export type ReframedPortfolio = S["ReframedPortfolio"];
export type ReframedPosition = S["ReframedPosition"];
export type Digest = S["Digest"];
export type DemoScenarioRequest = S["DemoScenarioRequest"];
export type PriceHistory = S["PriceHistory"];
export type CandleSeries = S["Candles"];
export type CandlePool = S["CandlePool"];

// venue (Phoenix)
export type VenueAccount = S["VenueAccount"];
export type VenueTx = S["VenueTx"];
export type ChainTxStatus = S["ChainTxStatus"];

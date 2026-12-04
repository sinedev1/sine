/**
 * Every word on screen. The product keys are ported verbatim from the sine
 * design work (app/src/strings.ts, which lifts them from marketing/copy.md).
 * Keys under "app." are new for the native app: real data, not-yet-connected
 * orders, loading and error states. Placeholders look like {market}.
 */
export const strings = {
  // Navigation
  "nav.trade": "Trade",
  "nav.waves": "Waves",
  "nav.positions": "Positions",
  "nav.history": "History",
  "nav.learn": "How it works",
  "nav.account": "Account",
  "nav.mockBadge": "Mock",

  // Markets
  "market.btc": "BTC wave",
  "market.eth": "ETH wave",
  "market.sol": "SOL wave",
  "market.pickerTitle": "Choose a wave",
  "market.price": "Price",
  "market.change24h": "Last 24 hours",
  "market.funding": "Funding",
  "market.fundingValue": "0.010% every 8 hours",
  "market.nextFunding": "Next pull to centre in {h}h {m}m",
  "market.period": "Period",

  // Order ticket
  "ticket.title": "Ride the {market}",
  "ticket.sideLong": "Crest",
  "ticket.sideLongHint": "Long. You gain if the price rises.",
  "ticket.sideShort": "Trough",
  "ticket.sideShortHint": "Short. You gain if the price falls.",
  "ticket.amplitude": "Amplitude",
  "ticket.amplitudeHint": "Leverage. {x}× makes every move {x} times bigger.",
  "ticket.size": "Size",
  "ticket.sizeHint": "How big your position is, in {asset}",
  "ticket.margin": "Margin",
  "ticket.marginHint": "The money you put in. This is the most you can lose.",
  "ticket.entry": "Entry price",
  "ticket.entryHint": "The price you start riding from",
  "ticket.liquidation": "Closes on its own at",
  "ticket.liquidationPlainLong": "If {market} falls to {price}, this position closes and your margin is gone.",
  "ticket.liquidationPlainShort": "If {market} rises to {price}, this position closes and your margin is gone.",
  "ticket.fee": "Fee",
  "ticket.available": "Available",

  // Buttons
  "btn.openLong": "Ride the crest",
  "btn.openShort": "Ride the trough",
  "btn.close": "Close position",
  "btn.closeAll": "Close all",
  "btn.confirm": "Confirm",
  "btn.cancel": "Cancel",
  "btn.addFunds": "Add mock funds",
  "btn.reset": "Reset demo",
  "btn.chooseWave": "Choose a wave",
  "btn.max": "Max",

  // Positions
  "pos.title": "Your positions",
  "pos.side": "Side",
  "pos.pnl": "Profit and loss",
  "pos.pnlUp": "Up {amount}",
  "pos.pnlDown": "Down {amount}",
  "pos.onCrest": "On the crest",
  "pos.inTrough": "In the trough",

  // Empty states
  "empty.positions": "No open positions. The water is calm.",
  "empty.positionsCta": "Choose a wave to start.",
  "empty.history": "Nothing here yet. Closed positions will rest here.",
  "empty.funds": "No mock funds yet. Add some to start riding.",

  // Confirmations
  "confirm.openTitle": "Ride the {side} on the {market}?",
  "confirm.openBody": "{size} {asset} at {x}× amplitude, using {margin} margin. Closes on its own at {price}.",
  "confirm.closeTitle": "Close this position?",
  "confirm.closeBody": "You will lock in {pnl} at today's price.",
  "confirm.resetTitle": "Reset the demo?",
  "confirm.resetBody": "Positions and history clear. Mock funds go back to {amount}.",

  // Toasts
  "toast.opened": "You are on the {side} of the {market}.",
  "toast.closed": "Position closed. {pnl}.",
  "toast.fundingIn": "Funding received. {amount}.",
  "toast.fundingOut": "Funding paid. {amount}.",
  "toast.liquidated": "Your {market} position reached {price} and closed.",
  "toast.fundsAdded": "{amount} in mock funds added.",
  "toast.reset": "Demo reset. Fresh water.",

  // Tooltips
  "tip.funding": "Funding is a small payment between crest and trough riders, every 8 hours, that pulls the price back towards spot.",
  "tip.amplitude": "Amplitude is leverage: it makes every price move, up or down, that many times bigger for you.",
  "tip.liquidation": "If the price reaches this line, your position closes on its own and you lose the margin you put in.",
  "tip.margin": "Margin is the money you put into a position, and the most you can lose on it.",
  "tip.perpetual": "A perpetual has no end date, so you can ride it as long as your margin lasts.",

  // Errors
  "err.noFunds": "Not enough mock funds. Lower the size or add funds.",
  "err.sizeZero": "Enter a size above zero.",
  "err.amplitudeMax": "Amplitude goes up to 20×.",
  "err.tooClose": "That amplitude would close your position almost at once. Try a smaller one.",
  "err.generic": "Something went wrong. Try again.",
  "err.offline": "The price feed paused. It will pick up again in a moment.",

  // Landing page: hero
  "landing.hero.headline": "Every market is a wave.",
  "landing.hero.subline":
    "sine is a perpetual futures exchange drawn as one calm line. Ride the crest, ride the trough, set your own amplitude.",
  "landing.hero.primary": "Choose a wave",
  "landing.hero.secondary": "How it works",

  // Landing page: sections
  "landing.s1.headline": "The price is a line.",
  "landing.s1.body":
    "No candlesticks, no walls of numbers. Just the price moving through time, the way it actually feels. Everything else waits until you ask for it.",
  "landing.s2.headline": "Crest or trough. Your call.",
  "landing.s2.body":
    "Think the price will rise? Ride the crest. Think it will fall? Ride the trough. Two buttons, both in plain words.",
  "landing.s3.headline": "Amplitude, not jargon.",
  "landing.s3.body":
    "Leverage is amplitude. Set it from 1× to 20× and watch the wave grow taller. Bigger waves move your money faster, both ways.",
  "landing.s4.headline": "No expiry. Just waves.",
  "landing.s4.body":
    "A perpetual never ends. Funding gently pulls the price back towards spot every period, so the wave keeps returning to centre.",

  // Landing page: how it works, in three waves
  "landing.how.title": "How it works, in three waves",
  "landing.how.1.title": "Choose a wave.",
  "landing.how.1.body": "BTC, ETH or SOL. Each one is a market, drawn as a single line.",
  "landing.how.2.title": "Pick your side and size.",
  "landing.how.2.body":
    "Crest if you think it rises, trough if you think it falls. Set your amplitude and how much to put in.",
  "landing.how.3.title": "Ride it, then step off.",
  "landing.how.3.body":
    "Watch your position move with the line. Close whenever you like. We show you, in plain words, where it would close on its own.",

  // Landing page: big numerals (copy deck, poster lines)
  "landing.num.1.figure": "20×",
  "landing.num.1.line": "The tallest wave we let you ride.",
  "landing.num.2.figure": "0",
  "landing.num.2.line": "Expiry dates.",
  "landing.num.3.figure": "8h",
  "landing.num.3.line": "One period. Then the pull to centre.",
  "landing.num.footnote": "Illustrative figures. sine is a mock exchange.",

  // Landing page: footer
  "landing.footer.line": "sine. Every market is a wave.",
  "landing.footer.disclaimer":
    "sine is an illustrative mock. No real trading, no real money, and every number you see is made up.",

  // extra: small labels not in the copy deck
  "extra.timeframe.15m": "15 min",
  "extra.timeframe.1h": "1 hour",
  "extra.timeframe.1d": "1 day",
  "extra.timeframe.label": "Time shown",
  "extra.centre": "Centre",
  "extra.entryLine": "Your entry",
  "extra.now": "Now",
  "extra.rising": "Rising",
  "extra.falling": "Falling",
  "extra.pullNow": "Pull to centre now",
  "extra.closedOnItsOwn": "Closed on its own",
  "extra.closedByYou": "Closed",
  "extra.exit": "Exit price",
  "extra.belowChart": "below the chart",
  "extra.aboveChart": "above the chart",
  "extra.dismiss": "Dismiss",
  "extra.marketsLabel": "Waves",
  "extra.balance": "Mock balance",
  "extra.amplitudeShort": "Amplitude (leverage)",
  "extra.notSet": "Set a margin first",

  // app: new for the native app (real market data, orders not connected yet)
  "app.sideLongFirst": "Crest (long)",
  "app.sideShortFirst": "Trough (short)",
  "app.amplitudeFirst": "Amplitude (leverage)",
  "app.liquidationFirst": "Closes on its own (liquidation) at",
  "app.pull": "Pull to centre",
  "app.pullFirst": "Pull to centre (funding)",
  "app.pullCrestPays": "Crest riders pay {rate} each period",
  "app.pullTroughPays": "Trough riders pay {rate} each period",
  "app.pullFlat": "No pull this period",
  "app.pullUnknown": "Not reported right now",
  "app.tipPull": "Funding is a small payment between crest and trough riders, each period, that pulls the price back towards spot. Most venues pay it every 8 hours; some every hour.",
  "app.loading": "Finding the waves.",
  "app.loadingMarket": "Reading the {market}.",
  "app.errorTitle": "The market data is out of reach.",
  "app.errorBody": "Check the connection, then try again. Nothing you entered is lost.",
  "app.errorUnknownMarket": "sine does not follow that wave yet.",
  "app.retry": "Try again",
  "app.stale": "The price feed paused. Showing the last prices we had.",
  "app.recorded": "Recorded prices, not live.",
  "app.attribution": "Market data provided by CoinGecko",
  "app.illustrativeLine": "Illustrative line. Price history is not connected yet.",
  "app.notConnectedTitle": "Orders are not connected yet",
  "app.notConnectedToast": "Not connected yet. Nothing was sent.",
  "app.confirmNotConnected": "Ride it",
  "app.sampleBadge": "Sample",
  "app.sampleNote": "Sample positions. Your real positions will show here once your wallet is connected.",
  "app.estimate": "Estimate. The venue sets the final price.",
  "app.tipLiquidationEstimate": "If the price reaches this line, your position closes on its own and you lose the margin you put in. sine estimates it from the price now; the venue sets the final line.",
} as const;

export type StringKey = keyof typeof strings;

/** Look up a string and fill {placeholders}. */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return strings[key].replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

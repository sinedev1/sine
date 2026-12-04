# App status

_Updated 4 Dec 2026._

## Works

- **Expo app** (SDK 58, TypeScript, Expo Router under `src/app/`). Runs on web; bundles for iOS (`npx expo export --platform ios` succeeds). Only Expo Go modules: react-native-svg, expo-font, expo-secure-store, expo-router, safe-area-context, screens. No Reanimated: motion uses React Native's `Animated` with the sine bezier easings, which works the same in Expo Go and on web.
- **Design system port:** typed tokens, Bricolage Grotesque at 400, 500, 600 and 700 (static TTFs from `@expo-google-fonts/bricolage-grotesque`, loaded with expo-font), `wave.ts` ported verbatim, the 18 icons, the mark from `markPaths()` and the lockup, and the six market glyphs.
- **Components:** Pill (plain, quiet, small, selected), Button (hero, crest, trough, quiet, big, disabled), IconButton, Mock badge, crest and trough toggle, amplitude slider (drawn sine track, 1x to 20x, draggable, adjustable for screen readers, keys on web), margin well with Max, facts grid, top bar with menu sheet, wave picker, price stage, tabs with counts, position and history rows, empty states, tooltip (a note along the bottom edge, as the phone design), toast, confirm dialog, loading, error and stale states, CoinGecko attribution.
- **Wired to the backend:** `GET /markets` (picker, every 20 s) and `GET /markets/:symbol` (stage, every 20 s): price, 24 hour change, the API's volatility sentence ("A daily drop of 2.3% or more happens about once every 4 days for SOL."), funding as "Pull to centre: Crest riders pay 0.008% each period", and the `source` attribution with a "Recorded prices, not live" note in offline mode. Failed refreshes keep the last data and show a calm note; a first failure shows "The market data is out of reach" with Try again.
- **Order ticket:** side, amplitude, margin, size, entry, fee and a local estimate of where the position closes on its own, with the plain liquidation sentence. Submit opens the confirm dialog ("Orders are not connected yet"); confirming shows a toast "Not connected yet. Nothing was sent." Nothing is sent.
- **Positions and History:** rendered from `src/mock/positions.ts` (sample rows in the brief's data model), marked with a Sample badge. "Close position" shows the not-connected toast.

## Verified (4 Dec)

- `npx tsc --noEmit`: clean. `npx expo-doctor`: 20 of 20 checks passed.
- Web build against the backend in offline mode (port 8799, in-memory PGlite, through `scripts/dev-proxy.mjs`), screenshotted at 390 by 844 with headless Chrome: `docs/screens/`. Compared with the design's mobile screens: layout, type sizes, hairlines, chart, ticket and toggle match closely.
- `npx expo export --platform ios`: bundles to Hermes bytecode without errors.
- Not verified: running on a physical phone in Expo Go (no device here, no simulator).

## Known differences between web and native

- Fonts are static instances, so the variable font's optical sizing (tighter cut for huge numerals) is not used. Same on both platforms.
- Hover colours and the 3px indigo focus ring exist on web only; on a phone, pressed states use the same colours.
- The amplitude slider's arrow keys are web only; on native it is an `adjustable` control (VoiceOver swipe up and down) and drag.
- The sparkline stroke scales with the drawing (no `vector-effect` in react-native-svg), so it is set slightly heavier to look like the 1.5px web line.
- Tooltips open on tap and close on tap (no hover). This also fixes the touch double-toggle noted in the design doc.

## Needs from backend

1. **Price history for the chart.** Nothing in the API gives a series, so the stage draws an illustrative line (true sines scaled by the market's typical move, ending at the real price, and for 1 day starting at the real price 24 hours ago), labelled "Illustrative line. Price history is not connected yet." The sparklines use the same placeholder. Needed:
   ```
   GET /markets/{symbol}/history?window=15m|1h|1d
   200 {
     "symbol": "SOL",
     "window": "1h",
     "points": [ { "t": "2026-12-04T00:00:00Z", "price": 68.71, "index": 68.69 }, ... ],  // oldest first, evenly spaced, ending now
     "source": DataSource
   }
   ```
   About 180 points for 15m, 240 for 1h, 288 for 1d. `price` is the line (mark, ideally from the venue the user trades on), `index` the centre (spot or oracle). If only one series is available, send `price` and leave `index` null; the app will draw the centre flat at the spot price. CoinGecko `market_chart` (5 minute data for 1 day) would cover 1d; 15m and 1h need the venue or the snapshot job.
2. **CORS headers** on the API (at least `GET`, and later `Authorization`) so the app works on the web without `scripts/dev-proxy.mjs`. Phones do not need this.
3. **Funding interval and next funding time** for the venue (for "Next pull to centre in 6h 54m", which the design shows). The API's rate is per each venue's own interval and not normalized, so the app says "each period" for now.
4. **POST /orders/quote** to replace the local fee and liquidation estimate in the ticket (`src/lib/trading.ts`), and **GET /positions** to replace `src/mock/positions.ts`.
5. **24 hour series for the picker sparklines** can come from the same history endpoint (`window=1d`, 48 points is enough).

## Seams left for later

- `src/api/client.ts`: `setSessionToken()` adds `Authorization: Bearer` once wallet sign-in exists; add trading, thesis, agent and settings calls there.
- `src/mock/positions.ts`: `loadPositions()` is the one function to swap for `GET /positions`. `SAMPLE_BALANCE` goes when the wallet balance exists.
- `TradeScreen.submit()` and the dialog's `onConfirm` are where `POST /orders/build` and the wallet signature go.
- The top bar's menu sheet is where account, settings and the agent feed will link.

## Not done

- No linter config yet (`npx expo lint` would add ESLint).
- Desktop layout (two columns from 960px) is not built; the web build is a phone-width layout at any width.

# sine app

The native mobile client for sine, built with Expo (SDK 58, React Native 0.88, TypeScript, Expo Router). It runs in **Expo Go** on a phone and on the **web** through react-native-web. It ports the sine design language from `~/demo/sine` (tokens, wave maths, icons, logo, market glyphs, copy and component designs).

What is here today: sign-in with a practice wallet or Phantom, real paper trading through the backend (quote, open, close), the thesis sheet, the close check-in, the agent feed, the reframed portfolio, recaps, settings with hide numbers, and a guarded live path to Phoenix. See `STATUS.md`.

## Open it in Expo Go on a phone

1. Install **Expo Go** from the App Store (or Play Store). The phone and the Mac must be on the same Wi-Fi.
2. Start the backend on the Mac (from the repo root):
   ```sh
   cd backend && npm install && npm run dev      # or OFFLINE=1 npm run dev for recorded data
   ```
   It listens on port 8787.
3. Find the Mac's LAN address: `ipconfig getifaddr en0` (for example `192.168.1.20`).
4. Start the app, pointing it at that address (a phone cannot reach the Mac as `localhost`):
   ```sh
   cd app && npm install
   EXPO_PUBLIC_API_URL=http://192.168.1.20:8787 npx expo start
   ```
5. Scan the QR code in the terminal with the iPhone camera (or from inside Expo Go on Android). The app opens on the SOL wave.

If the phone shows "The market data is out of reach", check that the backend is running, that the address in `EXPO_PUBLIC_API_URL` is the Mac's current one, and that the macOS firewall allows incoming connections to Node. If the QR code does not connect at all (guest or office Wi-Fi), use `npx expo start --tunnel`; the backend address still has to be reachable from the phone.

`EXPO_PUBLIC_API_URL` is read when the bundle is built, so restart `expo start` after changing it. You can also put it in `app/.env.local` (git-ignored): `EXPO_PUBLIC_API_URL=http://192.168.1.20:8787`.

## Run it on the web

```sh
cd app
EXPO_PUBLIC_API_URL=http://localhost:8787 npx expo start --web
```

The backend now sends CORS headers. `scripts/dev-proxy.mjs` (`node scripts/dev-proxy.mjs http://localhost:8787 8788`) is only needed for an older backend.

## iOS simulator

`EXPO_PUBLIC_API_URL=http://localhost:8787 npx expo start --ios`. The simulator can reach the Mac as `localhost`. Practice sign-in works there. Phantom cannot be installed in the simulator, so test Phantom on a phone.

## Try Phantom and Phoenix on a phone

1. Install Phantom and Expo Go on the phone. Phantom needs a wallet with a little SOL for fees and USDC to deposit.
2. Run the backend with the Phoenix adapter (`PERP_ADAPTER=phoenix`, a mainnet `SOLANA_RPC_URL`, and caps set by `PHOENIX_MAX_NOTIONAL_USD` and `PHOENIX_MAX_DEPOSIT_USD`). Point the app at it as in "Open it in Expo Go" above. Optionally set `EXPO_PUBLIC_SOLANA_RPC_URL` to a private RPC; the public one is rate limited.
3. In the app, tap "Connect Phantom". Phantom asks you to approve sine and then to sign the sign-in message; that signature moves no funds. Phantom hands back to Expo Go.
4. From the menu, open "Live trading on Phoenix". Register if asked, then deposit a small amount. Each step shows what it does, and Phantom asks you to approve it.
5. Open a small position. The confirm dialog shows the exact notional and collateral. Nothing is signed until you tap confirm and approve in Phantom.

## Commands

| Command | What it does |
| - | - |
| `npx expo start` | Dev server for Expo Go and web |
| `npx tsc --noEmit` | Typecheck |
| `npx expo-doctor` | Dependency and config checks |
| `npx expo export --platform ios` | Bundle check for iOS without a simulator |
| `npm test` | Phantom protocol unit tests |
| `npm run gen:api` / `npm run check:api` | Regenerate API types from `backend/openapi.json` / check every operation has a client call |
| `node scripts/flow.mjs <web> <api> docs/screens` | Drive the whole paper flow headless at 390 by 844 and save screenshots (backend with `OFFLINE=1 LLM_MODE=off PERP_ADAPTER=paper`) |
| `node scripts/shots.mjs <url> <outDir>` | Phone-sized (390 by 844) screenshots of a running web build, with Chrome |
| `node scripts/gen-brand.mjs` | Regenerate `src/brand/glyphData.ts` (wordmark and market glyph outlines) from `~/demo/sine/brand` |
| `node scripts/gen-icons.mjs` | Regenerate the app icons from the brand logo |

## Layout

```
src/
  app/              routes: welcome, trade/[symbol], settings, venue (Phoenix setup), agent, portfolio, recap, phantom/[method] (deeplink return)
  screens/          TradeScreen: the trade flow (quote, build, confirm, thesis, close with check-in)
  components/       primitives, TopBar, WavePicker, PriceStage, OrderTicket, Positions, ThesisSheet, AgentCards, controls, overlays
  api/              client.ts (the only backend caller), schema.d.ts (generated), types.ts, cards.ts, hooks.ts
  wallet/           Wallet interface, practice wallet, Phantom deeplinks (phantomCore.ts is pure and tested), chain send
  session/          SessionProvider (token, settings, hide numbers), AccountProvider (portfolio, history)
  trading/          execute.ts (paper and live paths), quote hook, error messages
  mock/positions.ts offline fallback only
  lib/              formatting, series, storage, prefs
  strings.ts        every word on screen
docs/screens/       web screenshots at 390 by 844
```

## Design rules kept

- Flat colour, hairlines, no gradients or shadows. Sine eases only (`theme/tokens.ts`), no springs; reduced motion holds the slider wave and loader still and makes arrivals instant.
- Direction is always a word or an icon plus colour ("Falling 2.30%" with an arrow, "On the crest, 5×").
- Every figure uses tabular numerals. Prices split into a big whole and small cents.
- Touch targets are at least 44pt (hit slop where the drawn control is smaller). Controls carry accessibility labels; the amplitude slider is an adjustable control (swipe up or down with VoiceOver, arrow keys on web).
- On first launch the sine words are paired with the usual ones: "Crest (long)", "Amplitude (leverage)", "Pull to centre (funding)". The flag is stored with expo-secure-store (localStorage on web).

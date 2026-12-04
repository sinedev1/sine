# sine app

The native mobile client for sine, built with Expo (SDK 58, React Native 0.88, TypeScript, Expo Router). It runs in **Expo Go** on a phone and on the **web** through react-native-web. It ports the sine design language from `~/demo/sine` (tokens, wave maths, icons, logo, market glyphs, copy and component designs).

What is here today: the trade screen for one market (wave picker, price stage, order ticket, positions and history tabs), wired to the backend's market endpoints. Orders are not sent anywhere yet, and positions are sample data. See `STATUS.md`.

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

The backend does not send CORS headers yet, so a browser cannot call it directly. A small dev proxy adds them:

```sh
cd app
node scripts/dev-proxy.mjs http://localhost:8787 8788      # terminal 1
EXPO_PUBLIC_API_URL=http://localhost:8788 npx expo start --web   # terminal 2
```

## Commands

| Command | What it does |
| - | - |
| `npx expo start` | Dev server for Expo Go and web |
| `npx tsc --noEmit` | Typecheck |
| `npx expo-doctor` | Dependency and config checks |
| `npx expo export --platform ios` | Bundle check for iOS without a simulator |
| `node scripts/shots.mjs <url> <outDir>` | Phone-sized (390 by 844) screenshots of a running web build, with Chrome |
| `node scripts/gen-brand.mjs` | Regenerate `src/brand/glyphData.ts` (wordmark and market glyph outlines) from `~/demo/sine/brand` |
| `node scripts/gen-icons.mjs` | Regenerate the app icons from the brand logo |

## Layout

```
src/
  app/              Expo Router routes: _layout (fonts, overlays), index (redirect), trade/[symbol]
  screens/          TradeScreen: composes the trade screen and holds its state
  components/       primitives (Text, Pill, Button, IconButton, Badge, LinkButton), TopBar, WavePicker,
                    PriceStage, AmplitudeSlider, OrderTicket (side toggle, margin well, facts grid),
                    Positions (tabs, rows, empty states), overlays (tooltip, toast, confirm dialog), status
  brand/            wave.ts (ported verbatim), Icon (18 icons), Logo (mark from markPaths, lockup), MarketGlyph
  theme/tokens.ts   colour, type scale, space, radius, lines, durations, sine easings
  api/              client.ts (the only place that calls the backend), types.ts, hooks.ts (polling)
  mock/positions.ts the only mock: sample positions in the brief's data model
  lib/              formatting, order maths (local estimates), placeholder price series, prefs, hooks
  strings.ts        every word on screen (ported copy plus app.* keys)
docs/screens/       web screenshots at 390 by 844
```

## Design rules kept

- Flat colour, hairlines, no gradients or shadows. Sine eases only (`theme/tokens.ts`), no springs; reduced motion holds the slider wave and loader still and makes arrivals instant.
- Direction is always a word or an icon plus colour ("Falling 2.30%" with an arrow, "On the crest, 5×").
- Every figure uses tabular numerals. Prices split into a big whole and small cents.
- Touch targets are at least 44pt (hit slop where the drawn control is smaller). Controls carry accessibility labels; the amplitude slider is an adjustable control (swipe up or down with VoiceOver, arrow keys on web).
- On first launch the sine words are paired with the usual ones: "Crest (long)", "Amplitude (leverage)", "Pull to centre (funding)". The flag is stored with expo-secure-store (localStorage on web).

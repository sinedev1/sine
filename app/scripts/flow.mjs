// Drives the real paper flow in headless Chrome at 402 by 874 (a current iPhone)
// and saves screenshots of the tab layout: welcome, practice sign-in, Markets,
// a market screen and its More sheet, the order modal (number pad, amplitude
// sheet, details sheet), confirm, thesis, the position on the market screen,
// close with the check-in, Agent, You, recap, settings with hide numbers.
// Needs the backend with the paper adapter and a web build:
//   EXPO_PUBLIC_API_URL=<api> npx expo start --web --port 8090
// Usage: node scripts/flow.mjs [webUrl] [apiUrl] [outDir]
// FLOW_FULL=1 also runs the steps that can reach the model (thesis suggestion,
// the recorded dip, the close check-in, making a recap). Without it they are skipped.
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const url = process.argv[2] ?? "http://localhost:8090";
const apiUrl = process.argv[3] ?? "http://localhost:8787";
const out = process.argv[4] ?? "docs/screens";
const full = process.env.FLOW_FULL === "1";
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 402, height: 874, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const logs = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
const api = [];
page.on("response", (r) => r.url().startsWith(apiUrl) && api.push(`${r.request().method()} ${r.url().slice(apiUrl.length).replace(/\?.*/, "")} ${r.status()}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  await sleep(700);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log("saved", name);
};
const waitText = (text, timeout = 20000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text);
const waitId = (id, timeout = 20000) => page.waitForSelector(`[data-testid="${id}"]`, { timeout });
/** Click the last visible control whose text or label is `text` (the newest screen is drawn last). */
const click = (text, { within, first = false } = {}) =>
  page.evaluate(
    (text, within, first) => {
      const roots = within ? [...document.querySelectorAll(`[data-testid="${within}"]`)] : [document];
      const root = roots[roots.length - 1] ?? document;
      const all = [...root.querySelectorAll("[role=button],[role=radio],[role=tab],[role=switch],[role=checkbox],[role=link],button,a")].filter(
        (e) => (e.textContent?.trim() === text || e.getAttribute("aria-label") === text) && e.getClientRects().length > 0,
      );
      const el = first ? all[0] : all[all.length - 1];
      el?.click();
      return !!el;
    },
    text,
    within ?? null,
    first,
  );
const must = async (text, o) => {
  if (!(await click(text, o))) throw new Error(`nothing to click: ${text}`);
};
const clickId = async (id) => {
  const ok = await page.evaluate((id) => {
    const all = [...document.querySelectorAll(`[data-testid="${id}"]`)].filter((e) => e.getClientRects().length > 0);
    const el = all[all.length - 1];
    el?.click();
    return !!el;
  }, id);
  if (!ok) throw new Error(`nothing to click: #${id}`);
};
const type = async (selector, text) => {
  await page.focus(selector);
  await page.keyboard.type(text, { delay: 15 });
};
const tab = (label) => must(label, { first: true });

try {
  // 1. welcome and practice sign-in
  await page.goto(url, { waitUntil: "networkidle0" });
  await waitText("Practise with play money");
  await shot("01-welcome");
  await must("Practise with play money");
  await waitText("Account value");
  await waitId("market-SOL");
  await sleep(1200);
  await shot("02-markets");

  // 2. a market
  await clickId("market-SOL");
  await waitId("market");
  await sleep(2500);
  await shot("03-market");
  await clickId("more-row");
  await waitId("more-sheet");
  await shot("04-market-more");
  await must("Dismiss", { within: "more-sheet" });
  await sleep(400);

  // 3. the order modal: pad, amplitude sheet, details sheet
  await must("Crest");
  await waitId("order");
  await sleep(800);
  await shot("05-order-empty");
  for (const k of ["1", "0", "0"]) await clickId(`key-${k}`);
  await waitId("quote-line");
  await page.waitForResponse((r) => r.url().includes("/orders/quote"), { timeout: 10000 }).catch(() => {});
  await sleep(600);
  await shot("06-order-filled");
  await clickId("amplitude-pill");
  await waitId("amplitude-sheet");
  await shot("07-amplitude-sheet");
  await must("Done");
  await sleep(400);
  await clickId("quote-line");
  await waitId("details-sheet");
  await shot("08-order-details");
  await must("Dismiss", { within: "details-sheet" });
  await sleep(400);

  // 4. open: build, then the confirm dialog with the backend's figures
  await must("Ride the crest");
  await waitText("Play money on the practice venue");
  await shot("09-confirm-open");
  await must("Ride the crest", { within: "confirm-dialog" });

  // 5. thesis at entry
  await waitText("Why this ride?");
  await shot("10-thesis");
  if (full) {
    await type('textarea[aria-label="Why you are riding"]', "SOL held 60 three times this month. I think it climbs back to 75 within a week. Wrong if it closes below 60.");
    await must("Suggest from my words");
    await sleep(2500);
    await must("1 week");
    await must("Save the plan");
    await waitText("Plan saved");
  } else {
    await must("Skip");
  }
  await waitId("position-card");
  await sleep(2000);
  await shot("11-market-position");

  // 6. a recorded dip (dev-only endpoint), so the close is in drawdown and the agent has something to say
  if (full) {
    const token = await page.evaluate(() => JSON.parse(localStorage.getItem("sine.session") ?? "{}").token);
    const dip = await page.evaluate(
      async (apiUrl, token) => {
        const r = await fetch(`${apiUrl}/demo/scenario`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ scenario: "dip", market: "SOL" }) });
        return `${r.status} ${(await r.text()).slice(0, 160)}`;
      },
      apiUrl,
      token,
    );
    console.log("dip:", dip);
    await page.reload({ waitUntil: "networkidle0" });
    await waitId("position-card");
    await sleep(2000);
  }

  // 7. position detail, then close: the dialog opens at once; the check-in arrives beside it
  await clickId("position-card");
  await waitId("position-sheet");
  await shot("12-position-sheet");
  await must("Dismiss", { within: "position-sheet" });
  await sleep(400);
  await must("Close position");
  await waitText("Close this position?");
  await sleep(full ? 3000 : 1200);
  await shot("13-close-confirm");
  console.log("check-in shown:", await page.evaluate(() => !!document.querySelector('[data-testid="checkin"]')));
  await must("Close position", { within: "confirm-dialog" });
  await waitText("Position closed");
  await sleep(600);

  // 8. the tabs
  await must("Back");
  await waitId("markets");
  await tab("Agent");
  await sleep(2000);
  await shot("14-agent");
  await tab("You");
  await waitId("you");
  await sleep(1500);
  await shot("15-you");
  await clickId("recap-row");
  await waitText("Make one now");
  if (full && (await click("Make one now"))) await sleep(3000);
  await sleep(800);
  await shot("16-recap");
  await must("Back");
  await sleep(500);

  // 9. settings and hide numbers
  await must("Settings");
  await waitText("Hide the numbers");
  await shot("17-settings");
  await must("Hide all money");
  await sleep(1000);
  await must("Back");
  await tab("Markets");
  await sleep(1500);
  await shot("18-markets-hidden");
  await tab("You");
  await sleep(1200);
  await shot("19-you-hidden");
  // restore so the next run starts showing numbers
  await must("Hide the numbers");
  await sleep(1000);
} catch (e) {
  console.error("FLOW FAILED:", e.message);
  await page.screenshot({ path: path.join(out, "zz-failure.png") });
  process.exitCode = 1;
} finally {
  console.log("\nAPI calls:\n" + [...new Set(api)].join("\n"));
  console.log("\nconsole errors and warnings:\n" + (logs.join("\n") || "(none)"));
  await browser.close();
}

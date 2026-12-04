// Drives the real paper flow in headless Chrome at 390 by 844 and saves screenshots:
// practice sign-in, quote, open, thesis, positions, a recorded dip, close with the
// check-in, history, settings with hide numbers, agent feed, portfolio, recap.
// Needs the backend in offline paper mode behind scripts/dev-proxy.mjs and
// `EXPO_PUBLIC_API_URL=<proxy> npx expo start --web`.
// Usage: node scripts/flow.mjs [webUrl] [apiUrl] [outDir]
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const url = process.argv[2] ?? "http://localhost:8081";
const apiUrl = process.argv[3] ?? "http://localhost:8788";
const out = process.argv[4] ?? "docs/screens";
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const logs = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));
const api = [];
page.on("response", (r) => r.url().startsWith(apiUrl) && api.push(`${r.request().method()} ${r.url().slice(apiUrl.length)} ${r.status()}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => {
  await sleep(700);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log("saved", name);
};
const waitText = (text, timeout = 20000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text);
const click = (text, { last = false, within } = {}) =>
  page.evaluate(
    (text, last, within) => {
      const root = within ? document.querySelector(`[data-testid="${within}"]`) ?? document : document;
      const all = [...root.querySelectorAll("[role=button],[role=radio],[role=tab],[role=switch],[role=checkbox],[role=link],button,a")].filter(
        (e) => e.textContent?.trim() === text || e.getAttribute("aria-label") === text,
      );
      const el = last ? all[all.length - 1] : all[0];
      el?.click();
      return !!el;
    },
    text,
    last,
    within ?? null,
  );
const must = async (text, o) => {
  if (!(await click(text, o))) throw new Error(`nothing to click: ${text}`);
};
/** Scroll the scroller that holds `text` so the text sits `offset` px below its top. */
const scrollToText = (text, offset = 16) =>
  page.evaluate(
    (text, offset) => {
      const t = [...document.querySelectorAll("div")].find((e) => e.childElementCount === 0 && e.textContent === text);
      if (!t) return false;
      let box = t.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight + 10 && getComputedStyle(box).overflowY !== "visible")) box = box.parentElement;
      if (!box) return false;
      box.scrollTop += t.getBoundingClientRect().top - box.getBoundingClientRect().top - offset;
      return true;
    },
    text,
    offset,
  );
const type = async (selector, text) => {
  await page.focus(selector);
  await page.keyboard.type(text, { delay: 15 });
};

try {
  // 1. welcome and practice sign-in
  await page.goto(url, { waitUntil: "networkidle0" });
  await waitText("Practise with play money");
  await shot("13-welcome");
  await must("Practise with play money");
  await waitText("Ride the SOL wave");
  await sleep(1500);
  await shot("14-signed-in");

  // 2. quote
  await scrollToText("Ride the SOL wave");
  await type('input[aria-label="Margin"]', "100");
  await waitText("Quoted by the venue");
  await shot("15-ticket-quoted");

  // 3. open: build, then the confirm dialog with the backend's figures
  await must("Ride the crest");
  await waitText("Play money on the practice venue");
  await shot("16-confirm-open");
  await must("Ride the crest", { within: "confirm-dialog" });

  // 4. thesis at entry
  await waitText("Why this ride?");
  await shot("17-thesis-empty");
  await type('textarea[aria-label="Why you are riding"]', "SOL held 60 three times this month. I think it climbs back to 75 within a week. Wrong if it closes below 60.");
  await must("Suggest from my words");
  await sleep(1500);
  await must("1 week");
  await shot("18-thesis-filled");
  await must("Save the plan");
  await waitText("Plan saved");
  await sleep(600);

  // 5. positions
  await scrollToText("Your positions", 8);
  await shot("19-positions");

  // 6. a recorded dip (dev-only endpoint), so the close is in drawdown and the agent has something to say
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
  await waitText("Ride the SOL wave");
  await sleep(2000);
  await shot("20-stage-after-dip");
  await scrollToText("Your positions", 8);
  await shot("21-positions-after-dip");

  // 7. close: the dialog opens at once; the check-in arrives beside it
  await must("Close position");
  await waitText("Close this position?");
  await sleep(2500);
  await shot("22-close-confirm");
  const hadCheckin = await page.evaluate(() => !!document.querySelector('[data-testid="checkin"]'));
  console.log("check-in shown:", hadCheckin);
  await must("Close position", { within: "confirm-dialog" });
  await waitText("Position closed");
  await must("History, 1").catch(() => click("History"));
  await sleep(800);
  await scrollToText("History", 8);
  await shot("23-history");

  // 8. settings, hide numbers, one-tap reveal
  await page.goto(`${url}/settings`, { waitUntil: "networkidle0" });
  await waitText("Hide the numbers");
  await shot("24-settings");
  await must("Hide all money");
  await sleep(1200);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => {
    const s = [...document.querySelectorAll("div")].find((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== "visible");
    if (s) s.scrollTop = 1200;
  });
  await shot("25-settings-triggers");
  await page.goto(`${url}/trade/SOL`, { waitUntil: "networkidle0" });
  await waitText("Ride the SOL wave");
  await sleep(1500);
  await shot("26-hidden-top");
  await must("Hidden");
  await sleep(1500);
  await shot("27-revealed");

  // 9. agent feed, portfolio, recap
  await page.goto(`${url}/agent`, { waitUntil: "networkidle0" });
  await sleep(1500);
  await shot("28-agent-feed");
  await page.goto(`${url}/portfolio`, { waitUntil: "networkidle0" });
  await sleep(1500);
  await shot("29-portfolio");
  await page.goto(`${url}/recap`, { waitUntil: "networkidle0" });
  await sleep(1200);
  if (await click("Make one now")) await sleep(2000);
  await shot("30-recap");
  // restore so the next run starts showing numbers
  await page.goto(`${url}/settings`, { waitUntil: "networkidle0" });
  await waitText("Hide the numbers");
  await must("Show everything");
  await sleep(800);
  await page.goto(`${url}/welcome`, { waitUntil: "networkidle0" });
  await shot("31-welcome-phantom");
} catch (e) {
  console.error("FLOW FAILED:", e.message);
  await page.screenshot({ path: path.join(out, "zz-failure.png") });
  process.exitCode = 1;
} finally {
  console.log("\nAPI calls:\n" + [...new Set(api)].join("\n"));
  console.log("\nconsole errors and warnings:\n" + (logs.join("\n") || "(none)"));
  await browser.close();
}

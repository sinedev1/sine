// Phone-sized screenshots of the web build, for comparing with the design's mobile screens.
// Usage: node scripts/shots.mjs [url] [outDir]   (needs Google Chrome installed)
import fs from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";

const url = process.argv[2] ?? "http://localhost:8081";
const out = process.argv[3] ?? "docs/screens";
fs.mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`pageerror: ${e.message}`));

const shot = async (name) => {
  await new Promise((r) => setTimeout(r, 600));
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log("saved", name);
};
const scrollTo = (y) =>
  page.evaluate((y) => {
    const el = [...document.querySelectorAll('[data-testid="trade-scroll"]')].find((d) => d.scrollHeight > d.clientHeight + 10);
    if (el) el.scrollTop = y;
  }, y);
const scrollToText = (text, offset) =>
  page.evaluate(
    (text, offset) => {
      const t = [...document.querySelectorAll("div")].find((e) => e.childElementCount === 0 && e.textContent === text);
      if (!t) return false;
      const box = [...document.querySelectorAll('[data-testid="trade-scroll"]')].find((d) => d.scrollHeight > d.clientHeight + 10);
      if (!box) return false;
      box.scrollTop += t.getBoundingClientRect().top - box.getBoundingClientRect().top - offset;
      return true;
    },
    text,
    offset,
  );
const clickText = (text, last = false) =>
  page.evaluate((text, last) => {
    const all = [...document.querySelectorAll("[role=button],[role=radio],[role=tab],button,a")].filter((e) => e.textContent?.trim() === text || e.getAttribute("aria-label") === text);
    const el = last ? all[all.length - 1] : all[0];
    el?.click();
    return !!el;
  }, text, last);

await page.goto(`${url}/trade/SOL`, { waitUntil: "networkidle0" });
await page.waitForFunction(() => document.body.innerText.includes("SOL wave"), { timeout: 30000 });
await shot("01-trade-top");
await scrollToText("Ride the SOL wave", 16);
await shot("02-ticket-empty");
// type a margin
await page.evaluate(() => {
  const el = document.querySelector("input");
  el?.focus();
});
await page.keyboard.type("1000");
await shot("03-ticket-filled");
await clickText("Trough (short)") || (await clickText("Trough"));
await shot("04-ticket-trough");
await clickText("Ride the trough");
await shot("05-confirm");
await clickText("Ride the trough", true);
await new Promise((r) => setTimeout(r, 400));
await shot("06-toast");
await scrollToText("Your positions", 16);
await shot("07-positions");
await clickText("History, 1");
await shot("08-history");
await scrollTo(0);
await clickText("Open menu");
await shot("09-menu");
await clickText("Close menu");
for (let i = 0; i < 3; i++) await clickText("Dismiss");
await clickText("About funding");
await shot("10-tooltip");
await page.goto(`${url}/trade/BTC`, { waitUntil: "networkidle0" });
await page.waitForFunction(() => document.body.innerText.includes("BTC wave"), { timeout: 30000 });
await clickText("1 day");
await shot("11-btc-1day");
// offline: refuse every API call and show the calm error state
await page.setRequestInterception(true);
page.on("request", (r) => (/:\d+\/(markets|health)/.test(r.url()) && !r.url().startsWith(url) ? r.abort() : r.continue()));
await page.goto(`${url}/trade/SOL`, { waitUntil: "networkidle0" });
await page.waitForFunction(() => document.body.innerText.includes("out of reach"), { timeout: 30000 }).catch(() => {});
await shot("12-offline");
console.log(logs.filter((l) => !l.startsWith("log:") && !l.startsWith("debug:")).join("\n"));
await browser.close();

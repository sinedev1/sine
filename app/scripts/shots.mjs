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
    const el = document.querySelector('[data-testid="trade-scroll"]');
    el?.scrollTo(0, y);
  }, y);
const clickText = (text) =>
  page.evaluate((text) => {
    const el = [...document.querySelectorAll("[role=button],[role=radio],[role=tab],button,a")].find((e) => e.textContent?.trim() === text || e.getAttribute("aria-label") === text);
    el?.click();
    return !!el;
  }, text);

await page.goto(`${url}/trade/SOL`, { waitUntil: "networkidle0" });
await page.waitForFunction(() => document.body.innerText.includes("SOL wave"), { timeout: 30000 });
await shot("01-trade-top");
await scrollTo(700);
await shot("02-ticket-empty");
// type a margin
await page.evaluate(() => {
  const el = document.querySelector("input");
  el?.focus();
});
await page.keyboard.type("1000");
await scrollTo(760);
await shot("03-ticket-filled");
await clickText("Trough (short)") || (await clickText("Trough"));
await shot("04-ticket-trough");
await clickText("Ride the trough");
await shot("05-confirm");
await clickText("Ride the trough");
await new Promise((r) => setTimeout(r, 400));
await shot("06-toast");
await scrollTo(1500);
await shot("07-positions");
await clickText("History, 1");
await shot("08-history");
await scrollTo(0);
await clickText("Open menu");
await shot("09-menu");
await clickText("Close menu");
await clickText("About funding");
await shot("10-tooltip");
await page.goto(`${url}/trade/BTC`, { waitUntil: "networkidle0" });
await page.waitForFunction(() => document.body.innerText.includes("BTC wave"), { timeout: 30000 });
await clickText("1 day");
await shot("11-btc-1day");
console.log(logs.filter((l) => !l.startsWith("log:") && !l.startsWith("debug:")).join("\n"));
await browser.close();

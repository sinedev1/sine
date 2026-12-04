// Renders the app icons from the brand logo SVGs with headless Chrome.
// Usage: node scripts/gen-icons.mjs [path-to-sine-brand]   (default ~/demo/sine/brand)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const brand = process.argv[2] ?? path.join(os.homedir(), "demo/sine/brand");
const svg = (name) => fs.readFileSync(path.join(brand, "logo", name), "utf8").replace(/<title>.*?<\/title>/, "");
const HERO = "#2E3891";
const jobs = [
  // name, size, background, svg, mark diameter as a share of the canvas
  ["assets/icon.png", 1024, HERO, svg("mark-paper.svg"), 0.6],
  ["assets/splash-icon.png", 512, "transparent", svg("mark-hero.svg"), 0.9],
  ["assets/favicon.png", 48, "transparent", svg("mark-hero.svg"), 1],
  ["assets/android-icon-foreground.png", 1024, "transparent", svg("mark-paper.svg"), 0.42],
  ["assets/android-icon-background.png", 1024, HERO, "", 0],
  ["assets/android-icon-monochrome.png", 1024, "transparent", svg("mark-paper.svg").replaceAll("#F2ECE1", "#FFFFFF"), 0.42],
];
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
try {
  const page = await browser.newPage();
  for (const [out, size, bg, body, share] of jobs) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    const d = Math.round(size * share);
    await page.setContent(
      `<html><body style="margin:0;width:${size}px;height:${size}px;background:${bg};display:flex;align-items:center;justify-content:center">` +
        `<div style="width:${d}px;height:${d}px">${body.replace("<svg ", '<svg style="width:100%;height:100%" ')}</div></body></html>`,
    );
    await page.screenshot({ path: out, omitBackground: bg === "transparent" });
    console.log("wrote", out);
  }
} finally {
  await browser.close();
}

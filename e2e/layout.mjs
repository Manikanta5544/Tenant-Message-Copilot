// Layout matrix: which layout is active at each width, rail vs top bar, no horizontal overflow, evidence docked from 1360 px else a sheet.
// Runs inside e2e/run.mjs and on its own (CI on windows-latest: `node e2e/layout.mjs` against `next start`, no database needed).
import { chromium } from "playwright";
import { newVisitor } from "./visitor.mjs";
const noise = (t) => /OTS parsing|Failed to decode downloaded font/.test(t);
const labelLinks = (page) => page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Primary"] ul a')].filter((a) => a.getClientRects().length && getComputedStyle(a).visibility !== "hidden" && a.innerText.trim()).length);

export const WIDTHS = [320, 360, 390, 768, 1024, 1100, 1280, 1366, 1536, 1920];
const EXT = () => {
  const touch = () => {
    document.documentElement.setAttribute("data-darkreader-mode", "dynamic");
    document.body?.setAttribute("cz-shortcut-listen", "true");
    document.querySelectorAll("svg, svg *").forEach((v) => v.setAttribute("data-darkreader-inline-stroke", ""));
    if (document.head && !document.head.querySelector("style.darkreader")) { const st = document.createElement("style"); st.className = "darkreader"; st.textContent = "/* extension */"; document.head.appendChild(st); }
  };
  new MutationObserver(touch).observe(document, { subtree: true, childList: true });
  document.addEventListener("DOMContentLoaded", touch);
};

const STATUS = { demo_mode: true, synthetic_data: true, as_of: "2026-11-19", provider_mode: "live", model_name: "openai/gpt-oss-120b", provider_backend: "groq", mock_with_key: false, provider: "reachable", models: null, budget: { day: "2026-11-19", cap_micro_usd: 1000000, remaining_micro_usd: 900000, runs_used: 3, runs_cap: 100 } };

/** The status text arrives after the page has painted and is longer than the placeholder. The controls beside it must not move when it does. */
export async function statusBarStability({ browser, BASE, check, widths, expectFeed }) {
  for (const w of widths) {
    const ctx = await newVisitor(browser, { viewport: { width: w, height: 900 } });
    const page = await ctx.newPage();
    await page.route("**/api/demo/status", async (route) => { await new Promise((r) => setTimeout(r, 600)); await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS) }); });
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    const boxes = () => page.evaluate(() => ["footer button[aria-label]", "footer span[title^=\"Leases\"]"].map((q) => document.querySelector(q)?.getBoundingClientRect()).map((r) => r ? [Math.round(r.x), Math.round(r.width)] : null).concat([(() => { const r = document.querySelector("[data-testid=live-state]")?.getBoundingClientRect(); return r ? Math.round(r.right) : null; })()]));
    const line = page.getByTestId("status-line");
    await line.waitFor({ state: "attached" });
    check((await line.innerText()) === "Synthetic data", `${w}px: the status bar starts with the short placeholder`);
    // The feed state exists only while the page holds a stream, and the page opens one only once the inbox has loaded. Without a database it never does.
    // Where it can appear it is waited for first, so that its arrival is not mistaken for a move; where it cannot, the wait is short.
    await page.getByTestId("live-state").waitFor({ state: "attached", timeout: expectFeed ? 8000 : 3000 }).catch((e) => { if (expectFeed) throw e; });
    const before = await boxes();
    await page.waitForFunction(() => /gpt-oss-120b/.test(document.querySelector("[data-testid=status-line]")?.textContent ?? ""), null, { timeout: 8000 });
    check(JSON.stringify(await boxes()) === JSON.stringify(before), `${w}px: the controls beside the status text, including the right edge of the feed state, do not move when it arrives (${JSON.stringify(before)})`);
    const overlap = await page.evaluate((feed) => {
      const t = document.querySelector("[data-testid=status-line]")?.getBoundingClientRect(), l = document.querySelector("[data-testid=live-state]")?.getBoundingClientRect(), f = document.querySelector("footer")?.getBoundingClientRect();
      return { clear: !!t && (!feed || (!!l && t.right <= l.left + 0.5)), inside: !!t && !!f && t.right <= f.right };
    }, expectFeed);
    check(overlap.clear && overlap.inside, `${w}px: the status text ends before the feed state and inside the footer`);
    await ctx.close();
  }
}

/** The worklist on the front page: counts in one row, the list beside the inbox, the tour control, and nothing that makes the document scroll. */
async function overviewRegions(page, w) {
  const r = await page.evaluate(() => {
    const box = (q) => { const e = document.querySelector(q); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, left: b.left, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
    const counts = [...document.querySelectorAll("[data-testid=overview-counts] > div")].map((e) => Math.round(e.getBoundingClientRect().top));
    const pane = box(".pane-detail"), list = box("[data-testid=worklist]"), toggle = box("[data-testid=tour-toggle]"), facts = box("[data-testid=overview-facts]");
    const th = [...document.querySelectorAll("[data-testid=worklist] th.r")].map((e) => getComputedStyle(e).textAlign);
    const rows = [...document.querySelectorAll("[data-testid=worklist] tbody tr")].map((tr) => { const c = getComputedStyle(tr); return { rule: c.borderBottomWidth, cells: tr.children.length }; });
    return { counts, pane, list, toggle, facts, th, rows };
  });
  const out = [];
  out.push([r.counts.length === 3 && new Set(r.counts).size === 1, `${w}px: the three counts share one row`]);
  out.push([!!r.list && !!r.pane && r.list.left >= r.pane.left && r.list.right <= r.pane.right + 0.5, `${w}px: the worklist stays inside the detail pane`]);
  out.push([!!r.toggle && r.toggle.right <= r.pane.right + 0.5 && r.toggle.h >= 28, `${w}px: the Guided tour control is inside the pane and at least 28 px tall`]);
  out.push([!!r.facts && !!r.pane, `${w}px: the eval and model lines are present`]);
  out.push([r.th.every((a) => a === "right"), `${w}px: numeric worklist headers are right aligned`]);
  out.push([r.rows.every((x) => x.rule === "1px"), `${w}px: every worklist row has its own rule`]);
  return out;
}

/** Layout matrix: every width, device pixel ratio 1 and 2, root font 16 and 24 px, with extension attributes injected.
 *  Per cell: data-layout, rail or top bar, one pane at a time on phones, no horizontal overflow, no console error or warning.
 *  A px breakpoint means the enlarged root font must NOT change which layout is active. */
export async function layoutMatrix({ browser, BASE, check, tolerateApiErrors = false, quick = process.env.E2E_QUICK === "1" }) {
  const flows = process.env.E2E_FLOWS !== "0";
  const widths = quick ? [360, 768, 1280, 1920] : WIDTHS;
  let sel = null;
  if (flows) { try { const inbox = await (await fetch(BASE + "/api/inbox")).json(); sel = inbox.messages.find((m) => m.scenario_label === "Scenario 2" && m.run); } catch { /* no API */ } }
  const bad = [];
  for (const w of widths) for (const dsf of quick ? [1] : [1, 2]) for (const font of quick ? [16] : [16, 24]) {
    const tag = `${w}px dpr${dsf} font${font}`;
    const ctx = await newVisitor(browser, { viewport: { width: w, height: 900 }, deviceScaleFactor: dsf });
    await ctx.addInitScript(EXT);
    const page = await ctx.newPage();
    const probs = [];
    page.on("console", (m) => { const t = m.text(); if (["error", "warning"].includes(m.type()) && !noise(t) && !(tolerateApiErrors && /Failed to load resource/.test(t))) probs.push(t.slice(0, 160)); });
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    if (font !== 16) await page.addStyleTag({ content: `html{font-size:${font}px !important}` });
    await page.waitForTimeout(250);
    const desktop = w >= 768;
    const ok = [];
    ok.push([(await page.evaluate(() => document.documentElement.dataset.layout)) === (desktop ? "desktop" : "mobile"), "data-layout"]);
    const nav = await page.locator('nav[aria-label="Primary"]').boundingBox();
    ok.push([desktop ? nav.width <= 64 && nav.height > 400 : nav.height <= 80 * (font / 16) && nav.width >= w - 2, desktop ? "56 px rail" : "top bar"]);
    ok.push([(await labelLinks(page)) === 0, "no text links in the bar (icons on desktop, a menu button on phones)"]);
    ok.push([await page.getByRole("button", { name: "Open menu" }).isVisible() === !desktop, desktop ? "no menu button on desktop" : "menu button on phones"]);
    ok.push([desktop || (await page.getByTestId("section-title").innerText()) === "Inbox", desktop ? "rail" : "top bar names the section"]);
    ok.push([await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow on /"]);
    if (desktop) ok.push(...(await overviewRegions(page, w)));
    const panes = await page.evaluate(() => { const v = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }; return { list: v(".pane-list"), detail: v(".pane-detail") }; });
    ok.push([desktop ? panes.list && panes.detail : panes.list && !panes.detail, desktop ? "list and detail side by side" : "phone shows the list only"]);
    const shell = await page.evaluate(() => document.querySelector(".shell")?.getBoundingClientRect().width ?? 0);
    ok.push([w >= 1700 ? Math.round(shell) <= 1601 : Math.round(shell) >= w - 1, w >= 1700 ? "capped at 1600 px" : "full width"]);
    if (sel) {
      await page.goto(BASE + `/?m=${sel.message_id}`, { waitUntil: "networkidle" });
      if (font !== 16) await page.addStyleTag({ content: `html{font-size:${font}px !important}` });
      // Wait for the condition, not a fixed time: against a remote database (Neon) the detail and the evidence rail arrive hundreds of ms later.
      await page.locator(w >= 1360 ? ".evidence-dock" : ".pane-detail").first().waitFor({ state: "visible", timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(100);
      const d = await page.evaluate(() => { const v = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }; return { list: v(".pane-list"), detail: v(".pane-detail"), dock: v(".evidence-dock") }; });
      ok.push([desktop ? d.list && d.detail : d.detail && !d.list, desktop ? "detail opens beside the list" : "phone shows the detail only"]);
      ok.push([d.dock === (w >= 1360), w >= 1360 ? "evidence rail docked" : "evidence is a sheet (button), not docked"]);
      ok.push([await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal overflow on a message"]);
    }
    for (const [pth] of quick ? [["/system"]] : [["/system"], ["/evals"], ["/about"]]) {
      await page.goto(BASE + pth, { waitUntil: "networkidle" });
      if (font !== 16) await page.addStyleTag({ content: `html{font-size:${font}px !important}` });
      await page.waitForTimeout(200);
      ok.push([await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal overflow on ${pth}`]);
      // The shell scrolls inside #scroll; a taller document means something escaped it and the rail and status bar scroll away.
      ok.push([await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight), `the document itself does not scroll on ${pth}`]);
    }
    const failed = ok.filter(([k]) => !k).map(([, n]) => n);
    check(failed.length === 0 && probs.length === 0, `${tag}: ${ok.length} layout checks${failed.length ? " FAILED: " + failed.join("; ") : ""}${probs.length ? " console: " + JSON.stringify(probs.slice(0, 2)) : ""}`);
    await ctx.close();
  }
  await statusBarStability({ browser, BASE, check, widths, expectFeed: !tolerateApiErrors });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("layout.mjs")) {
  const fails = []; const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };
  const browser = await chromium.launch();
  await layoutMatrix({ browser, BASE: process.env.BASE_URL ?? "http://localhost:3000", check, tolerateApiErrors: true });
  await browser.close();
  console.log(fails.length ? `\n${fails.length} check(s) failed` : "\nlayout matrix passed");
  process.exit(fails.length ? 1 : 0);
}

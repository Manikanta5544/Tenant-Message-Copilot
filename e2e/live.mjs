// Live inbox against a running server (BASE_URL): a change made in one browser appears in another within a second, in place (same DOM nodes,
// same selection, same scroll), the connection indicator and the polite announcer say so, the page falls back to polling when the stream is
// refused, and nothing stays subscribed after the pages close. Needs `npm run seed` first.
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const fails = [];
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };
const browser = await chromium.launch();
// A visitor is identified by a cookie, so two browser contexts that share one are the same visitor on two devices.
const open = async (route, cookies = []) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (cookies.length) await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  if (route) await page.route("**/api/inbox/events", route);
  await page.goto(BASE + "/", { waitUntil: "load" });
  await page.locator("[data-inbox-row]").first().waitFor();
  return { ctx, page };
};
const state = (page) => page.getByTestId("live-state").innerText();

const a = await open();
const mine = await a.ctx.cookies();
const b = await open(undefined, mine);
await b.page.getByTestId("live-state").getByText("Live").waitFor({ timeout: 10_000 });
check((await state(b.page)).includes("Live"), "the indicator shows Live once the stream is open");

const rows = b.page.locator("[data-inbox-row]");
await rows.nth(2).click();
const pick = await rows.nth(1).getAttribute("data-id");
await b.page.evaluate((id) => { document.querySelector(`[data-id="${id}"]`).dataset.probe = "kept"; }, pick);
const sel = await b.page.locator('[aria-current="true"]').getAttribute("data-id");
await b.page.getByTestId("inbox-scroll").evaluate((e) => { e.scrollTop = 40; });
const before = await b.page.getByTestId("inbox-scroll").evaluate((e) => e.scrollTop);
const countBefore = await rows.count();

const residents = await (await fetch(BASE + "/api/inbox")).json();
// Off-screen rows are not rendered (content-visibility), so "attached" is the right wait for a row below the fold.
const text = `Live check ${Date.now()}: is the lift working today?`;
const t0 = Date.now();
await a.page.evaluate(async ([r, t]) => { const x = await fetch("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resident_id: r, text: t }) }); if (!x.ok) throw new Error(String(x.status)); }, [residents.residents[0].id, text]);
await b.page.getByText(text).first().waitFor({ state: "attached", timeout: 5000 });
const took = Date.now() - t0;
check(took <= 1000, `a message added in one browser appears in the other within 1 s (${took} ms)`);
check((await rows.count()) === countBefore + 1, "exactly one row was added");
check((await b.page.locator(`[data-id="${pick}"]`).getAttribute("data-probe")) === "kept", "existing rows keep their DOM nodes (no list re-render)");
check((await b.page.locator('[aria-current="true"]').getAttribute("data-id")) === sel, "the selection is unchanged");
check((await b.page.getByTestId("inbox-scroll").evaluate((e) => e.scrollTop)) === before, "the scroll position is unchanged");
check(/New message from/.test(await b.page.getByTestId("inbox-announcer").innerText()), "the update is announced politely");
check((await b.page.getByTestId("inbox-announcer").getAttribute("aria-live")) === "polite", "the announcer is a polite live region");

// The stream refused (as at the stream cap): the page keeps working by polling and says so.
const c = await open((r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "too many live streams", code: "stream_cap" }) }), mine);
await c.page.getByTestId("live-state").getByText("Checking every 3 s").waitFor({ timeout: 10_000 });
check(true, "when the stream is refused the indicator says the page is checking every 3 s");
const text2 = `Poll check ${Date.now()}: can I get a parking sticker?`;
const t1 = Date.now();
await a.page.evaluate(async ([r, t]) => { await fetch("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resident_id: r, text: t }) }); }, [residents.residents[0].id, text2]);
await c.page.getByText(text2).first().waitFor({ state: "attached", timeout: 8000 });
check(Date.now() - t1 <= 5000, `the polling fallback shows the change within 5 s (${Date.now() - t1} ms)`);

// Another visitor's inbox never receives it, over the stream or by polling.
const d = await open();
await d.page.getByTestId("live-state").getByText("Live").waitFor({ timeout: 10_000 });
await d.page.waitForTimeout(1500);
check((await d.page.getByText(text).count()) === 0 && (await d.page.getByText(text2).count()) === 0, "another visitor's inbox never shows these messages");
await a.ctx.close(); await b.ctx.close(); await c.ctx.close(); await d.ctx.close();
let open_ = -1, subs = -1;
for (let i = 0; i < 20; i++) {
  const s = await (await fetch(BASE + "/api/system")).json();
  open_ = s.limits.streams_open; subs = s.change_feed.subscribers;
  if (open_ === 0 && subs === 0) break;
  await new Promise((r) => setTimeout(r, 500));
}
check(open_ === 0 && subs === 0, `no stream and no subscription remains after the pages close (streams ${open_}, subscribers ${subs})`);
await browser.close();
if (fails.length) { console.log(`\n${fails.length} live check(s) failed`); process.exit(1); }
console.log("\nlive checks passed");

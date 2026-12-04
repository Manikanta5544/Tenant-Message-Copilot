// Review actions by keyboard: Approve, Edit (then approve the edit), Discard and Escalate each work from the keyboard, have a clear accessible name,
// and leave focus on the recorded decision instead of dropping it to the top of the page. Cancelling an edit returns focus to Edit.
// Runs inside e2e/run.mjs and on its own (`node e2e/review.mjs`). It creates the runs it needs as its own visitor, so it does not depend on baselines
// or on what earlier runs left behind; it skips, naming the precondition, when the server cannot produce drafts.
import { chromium } from "playwright";
import { newVisitor, reviewableMessages } from "./visitor.mjs";

const CELLS = [
  { width: 360, scheme: "light", motion: "no-preference" },
  { width: 768, scheme: "dark", motion: "reduce" },
  { width: 1280, scheme: "light", motion: "reduce" },
  { width: 1280, scheme: "dark", motion: "no-preference" },
];
const ACTIONS = [
  { name: "approve", button: /^approve$/i, status: /Approved by you, \d\d:\d\d · recorded\./ },
  { name: "edit", button: /^edit$/i, status: /Approved with your edits by you, \d\d:\d\d · recorded\./ },
  { name: "discard", button: /^discard draft$/i, status: /Draft discarded by you, \d\d:\d\d · recorded\./ },
  { name: "escalate", button: /^escalate$/i, status: /Escalated to a person by you, \d\d:\d\d · recorded\./ },
];
const focused = (page) => page.evaluate(() => { const e = document.activeElement; return { tag: e?.tagName ?? "", role: e?.getAttribute("role") ?? "", id: e?.id ?? "", name: (e?.getAttribute("aria-label") || e?.textContent || "").trim().slice(0, 60) }; });

export async function reviewFlows({ browser, BASE, check }) {
  for (const c of CELLS) {
    // A visitor decides each message once and sees only their own regenerated runs, so each cell is a new visitor that makes the runs it needs.
    const ctx = await newVisitor(browser, { viewport: { width: c.width, height: 900 }, colorScheme: c.scheme, reducedMotion: c.motion });
    const page = await ctx.newPage();
    const { messages, missing } = await reviewableMessages(ctx, BASE, ACTIONS.length);
    if (missing) { console.log(`SKIP  review flows: needs ${missing}`); await ctx.close(); return; }
    const tag = `${c.width}px ${c.scheme} motion:${c.motion}`;
    for (const [i, a] of ACTIONS.entries()) {
      await page.goto(`${BASE}/?m=${messages[i].message_id}`, { waitUntil: "networkidle" });
      const draft = page.getByRole("region", { name: "Draft reply" });
      await draft.waitFor({ timeout: 20000 });
      const button = draft.getByRole("button", { name: a.button });
      check(await button.isVisible(), `${tag}: the ${a.name} button is visible with that accessible name`);
      await button.focus();
      await page.keyboard.press("Enter");
      if (a.name === "edit") {
        const area = draft.getByRole("textbox", { name: "Edit draft" });
        await area.waitFor({ timeout: 5000 });
        check((await focused(page)).tag === "TEXTAREA", `${tag}: Edit moves focus into the text box`);
        await draft.getByRole("button", { name: /^discard edit$/i }).focus();
        await page.keyboard.press("Enter");
        await draft.getByRole("button", { name: a.button }).waitFor({ timeout: 5000 });
        check((await focused(page)).name === "Edit", `${tag}: cancelling an edit returns focus to Edit`);
        await page.keyboard.press("Enter");
        await area.waitFor({ timeout: 5000 });
        await page.keyboard.type(" Thank you for letting us know.");
        await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /^approve edited reply$/i.test(b.textContent ?? "") && !b.disabled));
        await draft.getByRole("button", { name: /^approve edited reply$/i }).focus();
        await page.keyboard.press("Enter");
      }
      const status = draft.getByRole("status").filter({ hasText: a.status });
      await status.waitFor({ timeout: 20000 });
      const f = await focused(page);
      check(f.role === "status" && a.status.test(f.name), `${tag}: after ${a.name}, focus is on the recorded decision (${f.tag} "${f.name.slice(0, 24)}")`);
    }
    await ctx.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("review.mjs")) {
  const fails = []; const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) fails.push(msg); };
  const browser = await chromium.launch();
  await reviewFlows({ browser, BASE: process.env.BASE_URL ?? "http://localhost:3000", check });
  await browser.close();
  console.log(fails.length ? `\n${fails.length} check(s) failed` : "\nreview flows passed");
  process.exit(fails.length ? 1 : 0);
}

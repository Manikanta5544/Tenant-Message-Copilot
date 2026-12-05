import { afterAll, describe, expect, it } from "vitest";
import { renderPlain, type Draft } from "../core/facts";
import { MockProvider, type MockOptions } from "../core/providers/mock";
import type { DraftInput, ProviderResult } from "../core/provider";
import { completeDraft } from "../core/verifier";
import { closeAllPools } from "../db/client";
import { runMessage } from "../evals/harness";
import { APP_URL, HAS_DB, OWNER_URL } from "./helpers";

const ASOF = "2026-11-19";
const PAYMENT_CLAIM = "I paid ₹8,000 last week. Why is my outstanding balance still ₹12,000?";

/** A model that answers correctly and leaves out the fact that states whether the claimed payment was found, which the live model does. */
class OmitsClaimMatch extends MockProvider {
  override async draft(i: DraftInput): Promise<ProviderResult<unknown>> {
    const r = await super.draft(i);
    const drop = new Set(i.bundle.facts.filter((f) => f.kind === "claim_match").map((f) => f.id));
    const d = r.value as Draft;
    return { ...r, value: { ...d, segments: d.segments.filter((s) => s.type === "text" || !drop.has(s.id)) } };
  }
}

const run = (provider: MockProvider, message = PAYMENT_CLAIM, unit = "101") =>
  runMessage({ appUrl: APP_URL!, ownerUrl: OWNER_URL!, provider, unit, message, asOf: ASOF });

describe.skipIf(!HAS_DB)("a draft that leaves out required evidence", () => {
  afterAll(closeAllPools);

  it("is completed by code, kept at review, and says so", async () => {
    const r = await run(new OmitsClaimMatch({} as MockOptions));
    expect(r.output.draft_source).toBe("model");
    expect(r.output.route).toBe("needs_review");
    expect(r.output.flags).toContain("repaired_facts");
    expect(renderPlain(r.output.rendered)).toContain("We also see a settled payment with reference UPI-A101-5521");
    expect(r.output.verification.slice(0, 3).map((l) => l.ok)).toEqual([true, true, true]);
    expect(r.events.find((e) => e.stage === "draft_repair")).toMatchObject({ outcome: "completed" });
  });

  it("is not completed when the draft has anything else wrong", async () => {
    const r = await run(new MockProvider({ badDraft: "unknown_fact", badDraftTimes: 2 }));
    expect(r.output.draft_source).toBe("template");
    expect(r.output.route).toBe("escalate_only");
    expect(r.output.flags).not.toContain("repaired_facts");
    expect(r.events.some((e) => e.stage === "draft_repair")).toBe(false);
  });
});

describe("completeDraft", () => {
  const bundle = { facts: [{ id: "F1", kind: "balance" }, { id: "F2", kind: "payment" }, { id: "F3", kind: "claim_match" }] } as unknown as Parameters<typeof completeDraft>[1];
  const draft: Draft = { language: "English", segments: [{ type: "text", text: "Hello. " }, { type: "fact", id: "F1" }, { type: "text", text: " Bye." }] };

  it("adds the first fact of each missing kind before the closing sentence and changes nothing else", () => {
    const out = completeDraft(draft, bundle, ["balance", "payment", "claim_match"]);
    expect(out.segments.filter((s) => s.type === "fact").map((s) => s.id)).toEqual(["F1", "F2", "F3"]);
    expect(out.segments.at(-1)).toEqual({ type: "text", text: " Bye." });
    expect(out.segments.slice(0, 2)).toEqual(draft.segments.slice(0, 2));
  });

  it("returns the same segments when nothing is missing", () => {
    expect(completeDraft(draft, bundle, ["balance"]).segments).toEqual(draft.segments);
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_MODELS, effectiveModelName, effectiveModels } from "../core/models";

describe("effective model", () => {
  it("live: the draft model's ID, from the most specific setting", () => {
    expect(effectiveModelName({ PROVIDER_MODE: "live" })).toBe(DEFAULT_MODELS.strong);
    expect(effectiveModelName({ PROVIDER_MODE: "live", LLM_MODEL: "acme/general" })).toBe("acme/general");
    expect(effectiveModelName({ PROVIDER_MODE: "live", LLM_MODEL: "acme/general", LLM_MODEL_DRAFT: "acme/draft" })).toBe("acme/draft");
  });
  it("replay and mock say what really answers, whatever model is configured", () => {
    expect(effectiveModelName({ PROVIDER_MODE: "replay", LLM_MODEL_DRAFT: "acme/draft" })).toBe("Recorded responses");
    expect(effectiveModelName({ PROVIDER_MODE: "mock", LLM_MODEL_DRAFT: "acme/draft" })).toBe("Scripted test replies, not a real model");
  });
  it("each role falls back the same way for the provider and the displays", () => {
    expect(effectiveModels({})).toEqual({ triage: DEFAULT_MODELS.fast, draft: DEFAULT_MODELS.strong, check: DEFAULT_MODELS.fast });
    expect(effectiveModels({ LLM_MODEL_FAST: "f", LLM_MODEL: "g" })).toEqual({ triage: "f", draft: "g", check: "f" });
    expect(effectiveModels({ LLM_MODEL_TRIAGE: "t", LLM_MODEL_FAST: "f", LLM_MODEL_CHECK: "c" })).toEqual({ triage: "t", draft: DEFAULT_MODELS.strong, check: "c" });
  });
});

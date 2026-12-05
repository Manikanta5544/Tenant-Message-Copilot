import { describe, expect, it } from "vitest";
import { escalationKind } from "../core/reasons";

describe("escalation reason", () => {
  it("does not call a failed draft a safety rule", () => {
    expect(escalationKind([], ["verification_failed"])).toBe("Draft did not pass the checks");
  });
  it("still names a real rule first", () => {
    expect(escalationKind(["keyword floor: legal"], ["verification_failed"])).toBe("Legal threat");
    expect(escalationKind([], [])).toBe("Safety rule");
  });
});

import { describe, expect, it } from "vitest";
import { feedSnapshot, holdFeed, setFeedState } from "../app/lib/feed-state";

describe("feed state", () => {
  it("is not held on a page that holds no stream", () => {
    expect(feedSnapshot().held).toBe(false);
  });
  it("is held while a page holds the stream and released when it lets go, back to connecting", () => {
    const release = holdFeed();
    setFeedState("live");
    expect(feedSnapshot()).toEqual({ state: "live", held: true });
    release();
    expect(feedSnapshot()).toEqual({ state: "connecting", held: false });
  });
  it("stays held until the last holder lets go", () => {
    const a = holdFeed(), b = holdFeed();
    a();
    expect(feedSnapshot().held).toBe(true);
    b();
    expect(feedSnapshot().held).toBe(false);
  });
});

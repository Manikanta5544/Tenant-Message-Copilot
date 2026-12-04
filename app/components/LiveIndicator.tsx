"use client";
import { useFeedHeld, useFeedState } from "../lib/feed-state";
import type { FeedState } from "../lib/live-inbox";
import { Dot, type Status } from "./ui/Dot";

const VIEW: Record<FeedState, { status: Status; label: string; title: string }> = {
  live: { status: "ready", label: "Live", title: "Changes from other tabs and people appear within a second." },
  connecting: { status: "none", label: "Connecting", title: "Opening the live connection." },
  reconnecting: { status: "review", label: "Reconnecting", title: "The live connection dropped. The inbox updates again as soon as it is back." },
  polling: { status: "none", label: "Checking every 3 s", title: "The live connection is not available here, so the inbox checks for changes every 3 seconds." },
};

/** Connection state of the live inbox. The shape of the dot and the word carry the state, not the colour. */
export default function LiveIndicator() {
  const v = VIEW[useFeedState()];
  // A page without a stream has no connection to describe, and a state that cannot change must not look like one that is stuck.
  if (!useFeedHeld()) return null;
  return <span role="status" title={v.title} data-testid="live-state" className="inline-flex min-h-7 shrink-0 sm:ml-3 items-center whitespace-nowrap text-sm text-muted"><Dot status={v.status} label={v.label} className="!text-muted" /></span>;
}

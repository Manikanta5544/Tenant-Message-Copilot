import { describe, expect, it } from "vitest";
import { guardTimePromises } from "../core/guard";
import { templateDraft } from "../core/templates";
import type { Language } from "../core/types";

describe("time-commitment words in model-written text", () => {
  it.each([
    ["shortly", "A manager will get back to you shortly."],
    ["soon", "We will reply soon."],
    ["right away", "Someone will call right away."],
    ["tomorrow", "A manager will visit tomorrow."],
    ["by evening", "You will hear from us by evening."],
    ["within a week", "A reply will come within a week."],
    ["within two business days", "Within two business days we will confirm."],
    ["in a couple of days", "We will check in a couple of days."],
    ["asap", "We will fix it ASAP."],
    ["jaldi", "Manager jaldi sampark karenge."],
    ["kal tak", "Hum kal tak reply denge."],
    ["aaj hi", "Aaj hi team aayegi."],
    ["जल्द", "प्रॉपर्टी मैनेजर जल्द संपर्क करेंगे।"],
    ["कल तक", "हम कल तक उत्तर देंगे।"],
    ["త్వరలో", "ప్రాపర్టీ మేనేజర్ త్వరలో సంప్రదిస్తారు."],
    ["రేపు", "మేము రేపు సంప్రదిస్తాము."],
    ["వెంటనే", "వెంటనే చర్య తీసుకుంటాము."],
  ])("finds %s", (word, text) => {
    expect(guardTimePromises(text).join(" ").toLowerCase()).toContain(word.toLowerCase());
  });

  it("finds each word however it is capitalised or spaced, and lists it once", () => {
    expect(guardTimePromises("SHORTLY, and Right   Away, shortly")).toEqual(["shortly", "right away"]);
  });

  it.each([
    ["a word that only contains one", "A manager will review the reply and arrange an inspection."],
    ["soonest inside another word", "Unsoon and shortlysighted are not words that matter."],
    ["within without a time", "Within this chat we can only share your own tenancy details."],
    ["Hinglish look-alike", "Kalam aur kalpana ke baare mein property manager baat karenge."],
    ["connective text", "Your lease says the following. A property manager will review this reply before it is sent."],
    ["Hindi connective", "प्रॉपर्टी मैनेजर इसे देखकर आपको उत्तर देंगे।"],
    ["Telugu connective", "ప్రాపర్టీ మేనేజర్ దీన్ని చూసి మీకు సమాధానం ఇస్తారు."],
  ])("does not flag %s", (_n, text) => {
    expect(guardTimePromises(text)).toEqual([]);
  });

  it("every fixed reply template is free of time commitments", () => {
    const kinds = ["holding", "refusal", "escalation", "unavailable"] as const;
    const languages: Language[] = ["English", "Hinglish", "Hindi", "Telugu"];
    for (const k of kinds) for (const l of languages) {
      const d = templateDraft(k, l);
      for (const s of d.segments) if (s.type === "text") expect(guardTimePromises(s.text), `${k}/${l}`).toEqual([]);
    }
  });
});

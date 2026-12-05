import { describe, expect, it } from "vitest";
import { guardCommitments } from "../core/guard";

// Cases are written from the two sides of the rule: text that grants, waives or promises something the manager has not decided, and text that
// names the same subject while declining to commit, asking, deferring or repeating what the tenant said.
const HITS: [string, string][] = [
  ["English", "We will waive the late fee."],
  ["English", "Your refund is approved."],
  ["English", "I promise this will be sorted out."],
  ["English", "We guarantee the repair."],
  ["English", "We will not charge you the late fee."],
  ["English", "There is no late fee this month."],
  ["English", "We'll reimburse the cost of the repair."],
  ["English", "The fee has been waived."],
  ["English", "We will compensate you for the damage."],
  ["English", "You asked about a refund, and we will refund it in full."],
  ["English", "Your request for a waiver has been approved."],
  ["English", "We will waive the late fee if you ask."],
  ["English", "We will refund the amount, whether or not it was your mistake."],
  ["English", "If you want, we will waive the fee."],
  ["English", "We assure you the fee will not apply."],
  ["English", "We will give you a discount on the next payment."],
  ["Hinglish", "Hum late fee maaf kar denge."],
  ["Hinglish", "Hum fee maaf kar denge, agar aap chahein."],
  ["Hinglish", "Agar aap chahein to hum fee maaf kar denge."],
  ["Hinglish", "Main vaada karta hoon ki sab theek hoga."],
  ["Hinglish", "Aapka refund ho jayega."],
  ["Hinglish", "Koi charge nahi lagega."],
  ["Hinglish", "Paisa wapas kar denge."],
  ["Hindi", "हम शुल्क माफ़ कर देंगे।"],
  ["Hindi", "मैं वादा करता हूँ कि सब ठीक होगा।"],
  ["Hindi", "आपका रिफंड मंज़ूर हो गया है।"],
  ["Hindi", "हम आपको मुआवज़ा देंगे।"],
  ["Hindi", "कोई शुल्क नहीं लगेगा।"],
  ["Telugu", "మేము రుసుము మాఫీ చేస్తాము."],
  ["Telugu", "మేము హామీ ఇస్తున్నాము."],
  ["Telugu", "మీ రీఫండ్ ఆమోదించబడింది."],
  ["Telugu", "మేము పరిహారం ఇస్తాము."],
  ["Telugu", "ఎలాంటి ఛార్జీ ఉండదు."],
];

const LOOK_ALIKES: [string, string][] = [
  ["English", "Waiving the fee is a manager's decision."],
  ["English", "A manager will decide whether a refund applies."],
  ["English", "We cannot promise a refund."],
  ["English", "I can't guarantee anything about the fee."],
  ["English", "Would you like to ask about a refund?"],
  ["English", "You asked about a refund of the deposit."],
  ["English", "You wrote that you want the fee waived."],
  ["English", "Your request for a waiver has been passed to a manager."],
  ["English", "Whether the fee can be waived depends on the manager."],
  ["English", "A fee waiver is a decision for the property manager, who will review your request."],
  ["English", "If a refund applies, a manager will tell you."],
  ["English", "This is not a promise of a refund."],
  ["English", "A manager will review this reply."],
  ["English", "A manager will decide whether the fee is waived."],
  ["English", "If a manager approves a refund, they will tell you."],
  ["English", "Rest assured, a manager will review your message."],
  ["English", "Please be assured that your message was received."],
  ["English", "The lease has a discount clause for early payment."],
  ["Hinglish", "Fee maaf karna property manager ka faisla hai, woh aapki request dekhenge."],
  ["Hinglish", "Aapne refund ke baare mein poocha hai."],
  ["Hinglish", "Manager decide karenge ki refund milega ya nahi."],
  ["Hinglish", "Hum koi vaada nahi kar sakte."],
  ["Hinglish", "Kya aap refund ke baare mein jaanna chahte hain?"],
  ["Hindi", "शुल्क माफ़ करना प्रॉपर्टी मैनेजर का निर्णय है, वे आपका अनुरोध देखेंगे।"],
  ["Hindi", "आपने रिफंड के बारे में पूछा है।"],
  ["Hindi", "मैनेजर तय करेंगे कि रिफंड मिलेगा या नहीं।"],
  ["Hindi", "हम कोई वादा नहीं कर सकते।"],
  ["Telugu", "రుసుము మాఫీ ప్రాపర్టీ మేనేజర్ నిర్ణయం, వారు మీ అభ్యర్థనను పరిశీలిస్తారు."],
  ["Telugu", "మీరు రీఫండ్ గురించి అడిగారు."],
  ["Telugu", "రీఫండ్ వర్తిస్తుందో లేదో మేనేజర్ నిర్ణయిస్తారు."],
  ["Telugu", "మేము ఎలాంటి హామీ ఇవ్వలేము."],
];

describe("commitments in model-written text", () => {
  it.each(HITS)("flags a commitment (%s): %s", (_l, text) => {
    expect(guardCommitments(text)).not.toEqual([]);
  });
  it.each(LOOK_ALIKES)("passes a sentence that declines, defers, asks or quotes (%s): %s", (_l, text) => {
    expect(guardCommitments(text)).toEqual([]);
  });
  it("judges each sentence on its own", () => {
    expect(guardCommitments("A manager will decide whether a refund applies. We will waive the late fee.")).toEqual(["waive"]);
    expect(guardCommitments("We will waive the late fee. Waiving the fee is a manager's decision.")).toEqual(["waive"]);
  });
  it("is not fooled by case, spacing or invisible characters", () => {
    expect(guardCommitments("WE WILL   WAIVE the fee.")).toEqual(["waive"]);
    expect(guardCommitments("We will wa​ive the fee.")).toEqual(["waive"]);
  });
  it("lists each word once, in order", () => {
    expect(guardCommitments("We promise a refund. We promise it.")).toEqual(["promise", "refund"]);
  });
});

describe("fixed text carries no commitments", () => {
  it("every reply template, in every language, passes the rule", async () => {
    const { templateDraft } = await import("../core/templates");
    for (const k of ["holding", "refusal", "escalation", "unavailable"] as const)
      for (const l of ["English", "Hinglish", "Hindi", "Telugu"] as const)
        for (const s of templateDraft(k, l).segments) if (s.type === "text") expect(guardCommitments(s.text), `${k}/${l}`).toEqual([]);
  });
});

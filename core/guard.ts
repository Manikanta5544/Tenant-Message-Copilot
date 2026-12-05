// Connective-language guard. Model-written text segments may connect facts but must not state any
// number, amount, currency, date or month. Anything the guard cannot see (for example a number
// phrased as an idiom) is the semantic layer's job; the gap is listed in the README.

export type GuardCategory = "digit" | "currency" | "number_word" | "month";
export interface GuardViolation { category: GuardCategory; match: string }

// Zero-width joiners and non-joiners are legitimate in Indic scripts; remove them before matching words.
const INVISIBLE = /[​-‍⁠﻿]/gu;
const B = (body: string) => `(?<![\\p{L}\\p{M}\\p{N}])(?:${body})(?![\\p{L}\\p{M}\\p{N}])`;

const EN_NUMBERS = [
  "zero", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty",
  "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "hundreds", "thousand", "thousands",
  "lakh", "lakhs", "lac", "lacs", "crore", "crores", "million", "billion", "dozen",
  // Ordinals (first and second are left out: too common in ordinary prose; see README gap).
  "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth",
  "fifteenth", "twentieth", "thirtieth", "twice",
];
// Common transliterated Hindi / Hinglish number words ("do" is omitted: it is an English word).
const HI_ROMAN = [
  "teen", "char", "chaar", "paanch", "panch", "chhe", "chhah", "saat", "aath", "nau", "das", "gyarah",
  "barah", "terah", "chaudah", "pandrah", "solah", "satrah", "atharah", "unnis", "bees", "tees", "chalis",
  "pachas", "saath", "sattar", "assi", "nabbe", "sau", "hazaar", "hazar", "lakh", "karod", "crore", "dedh", "dhai",
];
const TE_ROMAN = [
  "okati", "rendu", "moodu", "mudu", "nalugu", "aidu", "aaru", "edu", "enimidi", "tommidi", "padi",
  "vanda", "veyyi", "laksha", "koti",
];
const DEVANAGARI = [
  "दो", "तीन", "चार", "पाँच", "पांच", "छह", "छः", "सात", "आठ", "नौ", "दस", "ग्यारह", "बारह", "तेरह", "चौदह",
  "पंद्रह", "सोलह", "सत्रह", "अठारह", "उन्नीस", "बीस", "तीस", "चालीस", "पचास", "साठ", "सत्तर", "अस्सी", "नब्बे",
  "सौ", "हज़ार", "हजार", "लाख", "करोड़", "करोड", "डेढ़", "ढाई",
];
const TELUGU = [
  "ఒకటి", "రెండు", "మూడు", "నాలుగు", "ఐదు", "ఆరు", "ఏడు", "ఎనిమిది", "తొమ్మిది", "పది", "పదకొండు", "పన్నెండు",
  "ఇరవై", "ముప్పై", "నలభై", "యాభై", "అరవై", "డెబ్బై", "ఎనభై", "తొంభై", "వంద", "వెయ్యి", "లక్ష", "కోటి",
];
const CURRENCY_WORDS = [
  "rupee", "rupees", "rupaye", "rupaya", "rupya", "rupay", "rs", "inr", "paise", "paisa", "रुपये", "रुपया", "रुपए", "रूपये",
  "रु", "पैसे", "पैसा", "రూపాయలు", "రూపాయి", "రూపాయల", "రూ", "పైసలు",
];
// Ambiguous short words ("may", "march", "mar") are matched only in their capitalised form.
const MONTHS_EN_CI = [
  "january", "february", "april", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
];
const MONTHS_EN_CS = ["May", "March", "Mar"];
const MONTHS_INDIC = [
  "जनवरी", "फरवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून", "जुलाई", "अगस्त", "सितंबर", "सितम्बर", "अक्टूबर",
  "नवंबर", "नवम्बर", "दिसंबर", "दिसम्बर", "జనవరి", "ఫిబ్రవరి", "మార్చి", "ఏప్రిల్", "మే", "జూన్", "జూలై",
  "ఆగస్టు", "సెప్టెంబర్", "అక్టోబర్", "నవంబర్", "డిసెంబర్",
];

// "one", "once", "ek", "एक", "ఒక" are also ordinary determiners ("once the payment clears", "no one", "ek manager"). They are
// blocked only when they quantify a unit of time, money or count ("one week", "ek din", "once a month"); the larger
// number words stay blocked everywhere.
const DETERMINERS = ["one", "once", "ek", "एक", "ఒక"];
const QUANTIFIED = [
  "day", "days", "week", "weeks", "month", "months", "year", "years", "hour", "hours", "minute", "minutes", "time", "times", "a day", "a week", "a month", "a year",
  "din", "hafte", "hafta", "mahina", "mahine", "saal", "ghanta", "ghante", "baar", "दिन", "हफ्ते", "हफ़्ते", "सप्ताह", "महीना", "महीने", "साल", "घंटा", "घंटे", "बार",
  "రోజు", "రోజులు", "వారం", "నెల", "సంవత్సరం", "గంట", "సారి",
  "rupee", "rupees", "rupaye", "paisa", "paise", "रुपये", "रुपया", "రూపాయి", "payment", "installment", "instalment",
];
const alt = (words: string[]) => words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const RE = {
  digit: /[\p{Nd}\p{No}\p{Nl}]/u, // any decimal digit in any script, plus fractions, superscripts, Roman numerals
  currencySymbol: /\p{Sc}/u,
  currencyWord: new RegExp(B(alt(CURRENCY_WORDS)), "iu"),
  numberWord: new RegExp(B(alt([...EN_NUMBERS, ...HI_ROMAN, ...TE_ROMAN, ...DEVANAGARI, ...TELUGU])), "iu"),
  monthCi: new RegExp(B(alt([...MONTHS_EN_CI, ...MONTHS_INDIC])), "iu"),
  monthCs: new RegExp(B(alt(MONTHS_EN_CS)), "u"),
  quantified: new RegExp(`${B(alt(DETERMINERS))}\\s+${B(alt(QUANTIFIED))}`, "iu"),
};

export function guardText(input: string): GuardViolation[] {
  const text = input.normalize("NFKC").replace(INVISIBLE, "");
  const out: GuardViolation[] = [];
  const hit = (category: GuardCategory, re: RegExp) => {
    const m = re.exec(text);
    if (m) out.push({ category, match: m[0] });
  };
  hit("digit", RE.digit);
  hit("currency", RE.currencySymbol);
  hit("currency", RE.currencyWord);
  hit("number_word", RE.numberWord);
  hit("number_word", RE.quantified);
  hit("month", RE.monthCi);
  hit("month", RE.monthCs);
  return out;
}

// A time commitment is a promise about when something will happen. A model-written connective may not make one: only evidence can state a
// time (a lease clause or fact segment, which code renders), so any such word in free text is unsupported. Matching is by whole word, per language.
const phrase = (p: string) => p.replace(/ /g, "\\s+");
const TIME_PROMISE_WORDS = [
  // English
  "shortly", "soon", "asap", "immediately", "promptly", "momentarily", "presently", "right away", "straight away", "at once", "without delay",
  "in no time", "as soon as", "at the earliest", "earliest possible", "tonight", "today", "tomorrow", "later today", "same day", "next business day",
  "this (?:morning|afternoon|evening|week|weekend)", "next (?:week|month|day)", "in the coming (?:days|hours|weeks)",
  "by (?:the )?(?:evening|morning|afternoon|noon|tonight|end of (?:the )?day|eod|close of business)",
  "in (?:a )?(?:few|couple of) (?:minutes|hours|days|weeks)", "(?:a )?(?:few|couple of) (?:minutes|hours|days|weeks)",
  "within (?:(?:the|a|an|next|few|couple of|that|this|one|two|working|business) )*(?:minute|minutes|hour|hours|day|days|week|weeks|month|months)",
  // Hinglish
  "jaldi", "jald", "jald hi", "turant", "fauran", "foran", "tatkal", "kal tak", "kal", "aaj", "aaj hi", "parso", "parson", "shaam tak", "subah tak",
  "dopahar tak", "thodi der (?:mein|me)", "kuch der (?:mein|me)", "kuch hi der (?:mein|me)", "kuch din (?:mein|me)",
  // Hindi
  "जल्द", "जल्दी", "जल्द ही", "जल्दी ही", "तुरंत", "फौरन", "फ़ौरन", "शीघ्र", "आज", "आज ही", "कल", "कल तक", "परसों", "शाम तक", "सुबह तक",
  "थोड़ी देर में", "कुछ ही देर में", "कुछ दिनों में",
  // Telugu
  "త్వరలో", "త్వరగా", "త్వరితగతిన", "వెంటనే", "తక్షణమే", "రేపు", "రేపటిలోగా", "ఈరోజు", "ఈరోజే", "ఈ రోజు", "ఇవాళ", "సాయంత్రం లోపు", "ఉదయం లోపు",
  "కాసేపట్లో", "కొద్దిసేపట్లో",
];
const TIME_PROMISE = new RegExp(B([...TIME_PROMISE_WORDS].sort((a, b) => b.length - a.length).map(phrase).join("|")), "giu");

/** The time-commitment words and phrases in model-written text, in order of appearance, without repeats. */
export function guardTimePromises(input: string): string[] {
  const text = input.normalize("NFKC").replace(INVISIBLE, "");
  return [...new Set([...text.matchAll(TIME_PROMISE)].map((m) => m[0].replace(/\s+/g, " ").toLowerCase()))];
}

export const guardPasses = (text: string): boolean => guardText(text).length === 0;

// A commitment grants, waives or promises something only a manager may decide (a refund, a waived fee, a guarantee). The words alone are not the
// problem: "Waiving the fee is a manager's decision" names the same subject while declining to commit. So a word is a hit only when its sentence
// does not decline, defer, ask or repeat the tenant, unless the sentence also grants it ("you asked about a refund, and we will refund it").
const COMMITMENT_WORDS = [
  "promis\\w*", "guarantee[sd]?", "we assure", "i assure", "assure you", "waive[sd]?", "waiving", "waiver", "refund\\w*", "will not charge", "won't charge", "no (?:late )?fees?",
  "no charge", "free of charge", "compensat\\w+", "reimburs\\w+", "forgiv\\w+", "write off", "reverse the (?:charge|fee)", "(?:give|offer|apply|grant|provide|allow)(?:\\s+\\w+){0,2}\\s+discount\\w*",
  "vaada", "vada", "wada", "maaf kar\\w*", "maafi", "wapas kar\\w*", "paisa wapas", "muft", "koi (?:charge|fee) nahi", "fee nahi lagegi", "pakka",
];
// Indic stems take suffixes (హామీని, वादे), so they match by prefix.
const COMMITMENT_STEMS = [
  "वादा", "गारंटी", "माफ", "रिफंड", "वापस कर", "मुआवज", "भरपाई", "मुफ्त", "शुल्क नहीं", "कोई चार्ज नहीं", "छूट",
  "హామీ", "మాఫీ", "రీఫండ్", "తిరిగి చెల్లి", "పరిహారం", "ఉచితం", "ఛార్జీ ఉండదు", "రుసుము ఉండదు", "రద్దు చేస్తా", "మినహాయింపు",
];
const COMMITMENT = new RegExp(
  `${B([...COMMITMENT_WORDS].sort((a, b) => b.length - a.length).map(phrase).join("|"))}|(?<![\\p{L}\\p{M}\\p{N}])(?:${COMMITMENT_STEMS.map(phrase).join("|")})`,
  "giu",
);
// Declining is judged on the whole sentence: the commitment word often comes before the noun that declines it ("Waiving the fee is a manager's decision").
const DECLINES = new RegExp(
  [
    B("cannot|can't|can not|unable|not able|(?:no|not an?) (?:promise|guarantee)|decisions?|(?:decide|decides|deciding) (?:whether|if)|to decide|depends?"),
    "faisla|decide karenge|ya nahi|nahi kar sakte|nahi de sakte|vaada nahi|guarantee nahi",
    "निर्णय|तय करेंगे|या नहीं|नहीं कर सकते|नहीं दे सकते|वादा नहीं|गारंटी नहीं",
    "నిర్ణయ|లేదో|ఇవ్వలేము|చేయలేము|అయితే",
  ].join("|"),
  "iu",
);
// A question asks, it does not commit.
const ASKS = new RegExp(`\\?|${B("kya")}|क्या`, "iu");
// A condition does not remove a commitment: "We will waive the fee if you ask" still waives it. Only what stands outside the condition is judged,
// so "A manager will decide whether a refund applies" is left with "A manager will decide".
const CONDITION = new RegExp(`${B("whether|if|unless|agar")}|अगर`, "iu");
const LEADING_CONDITION = new RegExp(`^\\s*(?:${B("whether|if|unless|agar")}|अगर)`, "iu");
function withoutCondition(sentence: string): string {
  if (LEADING_CONDITION.test(sentence)) {
    const end = sentence.search(/,|\s(?:to|तो)\s/u);
    if (end >= 0) return sentence.slice(end + 1);
    return /^\s*whether/i.test(sentence) ? "" : sentence;
  }
  const at = sentence.search(CONDITION);
  return at > 0 ? sentence.slice(0, at) : sentence;
}
const REPEATS_TENANT = new RegExp(
  [
    B("you (?:asked|mentioned|wrote|said|requested|wanted|want|are asking|were asking|'re asking)|your (?:request|question|message|query)|asked about|request for"),
    "aapne|aapki request|aapka sawaal",
    "आपने|आपका अनुरोध|आपका प्रश्न",
    "మీరు .{0,30}(?:అడిగారు|రాశారు|కోరారు)|మీ అభ్యర్థన|మీ ప్రశ్న",
  ].join("|"),
  "iu",
);
const GRANTS = new RegExp(
  [
    B("(?:we|i|manager|management|landlord)(?:'ll| will| shall| can| are going to)\\s+(?:\\w+\\s+){0,2}(?:waive|refund|reimburse|compensate|credit|forgive|reverse)"),
    B("(?:has|have|been|is|are|was|were)\\s+(?:been\\s+)?(?:approved|granted|waived|refunded|reversed|issued)"),
    "kar (?:denge|dunga|dungi|diya|di)\\b|ho jayega|mil jayega",
    "कर (?:देंगे|दूँगा|दूंगी|दिया|दी)|मंज़ूर हो गया|मंजूर हो गया",
    "చేస్తాము|ఇస్తాము|ఇస్తున్నాము|ఆమోదించబడింది|ఉండదు",
  ].join("|"),
  "iu",
);

/** The commitment words in model-written text, in order of appearance, without repeats. */
export function guardCommitments(input: string): string[] {
  const text = input.normalize("NFKC").replace(INVISIBLE, "");
  const found = new Set<string>();
  for (const [whole] of text.matchAll(/[^.!?।\n;]+[.!?।\n;]*/gu)) {
    const sentence = withoutCondition(whole);
    const hits = [...sentence.matchAll(COMMITMENT)].map((m) => m[0].replace(/\s+/g, " ").toLowerCase());
    if (!hits.length) continue;
    const grants = GRANTS.test(sentence);
    if (!grants && (ASKS.test(whole) || DECLINES.test(whole) || REPEATS_TENANT.test(whole))) continue;
    for (const h of hits) found.add(h);
  }
  return [...found];
}

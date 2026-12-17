export type ActivityType = "تسميع" | "تلاوة";

/**
 * Words that on their own state the activity, after normalizing (see
 * `normalizeWord`): the correct spelling plus the misspellings students
 * actually send. Only whole words count, so "التسميع" (talking about the
 * recitation) and verbs like "تسمع"/"هسمع" don't match.
 */
const KEYWORDS: ReadonlyMap<string, ActivityType> = new Map([
  ["تسميع", "تسميع"],
  ["تسمبع", "تسميع"],
  ["تثميع", "تسميع"],
  ["تسميغ", "تسميع"],
  ["تلاوة", "تلاوة"],
  ["تلاوه", "تلاوة"],
  ["تلاوت", "تلاوة"],
  ["طلاوة", "تلاوة"],
  ["طلاوه", "تلاوة"],
]);

/** Strips diacritics and tatweel, and collapses letters repeated for emphasis (تسميييع, تلاااوة). */
function normalizeWord(word: string): string {
  return word
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/(.)\1+/g, "$1");
}

/**
 * Detects the activity type from the message text without an LLM, when the
 * message contains exactly one of the activity keywords as a whole word.
 * Returns null when there is none, or when both types appear (ambiguous):
 * the caller then asks the LLM.
 */
export function detectActivityTypeByKeyword(text: string): ActivityType | null {
  const found = new Set<ActivityType>();
  for (const word of text.split(/[^\u0621-\u064A\u064B-\u065F\u0670\u0640]+/)) {
    if (!word) continue;
    const normalized = normalizeWord(word);
    // "وتسميع" / "وتلاوة": the conjunction و attached to the word.
    const type = KEYWORDS.get(normalized) ?? (normalized.startsWith("و") ? KEYWORDS.get(normalized.slice(1)) : undefined);
    if (type) found.add(type);
  }
  return found.size === 1 ? [...found][0]! : null;
}

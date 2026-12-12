import { COMPANY } from "@/lib/company";

/**
 * Admission offers: the scholarship admissions may award with an acceptance, and the acceptance letter emailed when an
 * application becomes "Passed interview" (2차 인터뷰 합격). Pure (no database, no environment), so the admin dialog
 * previews exactly the text the server sends. Storage and sending: src/lib/admission-offers.ts; see
 * docs/admissions-automation.md.
 *
 * The owner's rule: an applicant without a scholarship reads nothing about scholarships at all; an applicant with one
 * reads the award in the same letter.
 */

// ── scholarship ─────────────────────────────────────────────────────────────────────────────────────────────────

export const SCHOLARSHIP_CURRENCIES = ["USD", "KRW"] as const;
export type ScholarshipCurrency = (typeof SCHOLARSHIP_CURRENCIES)[number];

/**
 * AWARD: a scholarship without a figure in the letter (the details follow with the registration information).
 * AMOUNT: whole dollars or won. PERCENT: a share of the program tuition (100 = the whole tuition).
 */
export type Scholarship =
  | { kind: "AWARD" }
  | { kind: "AMOUNT"; amount: number; currency: ScholarshipCurrency }
  | { kind: "PERCENT"; percent: number };

/** Largest amounts accepted, so a slip of the finger (a pasted phone number) is refused. */
export const SCHOLARSHIP_MAX: Record<ScholarshipCurrency, number> = { USD: 100_000, KRW: 100_000_000 };

const isCurrency = (value: unknown): value is ScholarshipCurrency => (SCHOLARSHIP_CURRENCIES as readonly unknown[]).includes(value);

/** Whole numbers only: "2,000" and " 2000 " are read as 2000; "2000.5", "2e3" and "" are not numbers here. */
function wholeNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const digits = value.replace(/[,\s]/g, "");
  return /^\d{1,12}$/.test(digits) ? Number(digits) : null;
}

export type ParsedScholarship = { ok: true; scholarship: Scholarship | null } | { ok: false; error: string };

/**
 * Reads what the scholarship form sent. `null`, `undefined` or `{ kind: "NONE" }` mean no scholarship. Anything else
 * must be a complete award; a half-filled one is refused rather than read as "none", so a typo never sends a letter
 * without the scholarship admissions meant to give.
 */
export function parseScholarship(input: unknown): ParsedScholarship {
  if (input === null || input === undefined) return { ok: true, scholarship: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Choose a scholarship type." };
  const raw = input as Record<string, unknown>;
  if (raw.kind === "NONE") return { ok: true, scholarship: null };
  if (raw.kind === "AWARD") return { ok: true, scholarship: { kind: "AWARD" } };
  if (raw.kind === "AMOUNT") {
    if (!isCurrency(raw.currency)) return { ok: false, error: "Choose US dollars or Korean won for the scholarship." };
    const amount = wholeNumber(raw.amount);
    if (amount === null || amount < 1) return { ok: false, error: "Enter the scholarship amount as a whole number above zero." };
    if (amount > SCHOLARSHIP_MAX[raw.currency]) return { ok: false, error: `That is more than ${formatAmountEn(SCHOLARSHIP_MAX[raw.currency], raw.currency)}. Check the amount and the currency.` };
    return { ok: true, scholarship: { kind: "AMOUNT", amount, currency: raw.currency } };
  }
  if (raw.kind === "PERCENT") {
    const percent = wholeNumber(raw.percent);
    if (percent === null || percent < 1 || percent > 100) return { ok: false, error: "Enter the share of the tuition as a whole number from 1 to 100." };
    return { ok: true, scholarship: { kind: "PERCENT", percent } };
  }
  return { ok: false, error: "Choose a scholarship type." };
}

/**
 * A scholarship as one short string, to store what a letter said and to tell a later change: "" (none), "AWARD",
 * "AMOUNT:2000:USD", "PERCENT:20".
 */
export function scholarshipKey(scholarship: Scholarship | null | undefined): string {
  if (!scholarship) return "";
  if (scholarship.kind === "AWARD") return "AWARD";
  return scholarship.kind === "AMOUNT" ? `AMOUNT:${scholarship.amount}:${scholarship.currency}` : `PERCENT:${scholarship.percent}`;
}

/** The scholarship a stored key names; null for "", for null and for anything that is not a valid key. */
export function scholarshipFromKey(key: string | null | undefined): Scholarship | null {
  if (!key) return null;
  const [kind, value, currency, ...rest] = key.split(":");
  if (rest.length) return null;
  const parsed = kind === "AWARD" && value === undefined ? parseScholarship({ kind })
    : kind === "AMOUNT" && currency !== undefined ? parseScholarship({ kind, amount: value, currency })
    : kind === "PERCENT" && value !== undefined && currency === undefined ? parseScholarship({ kind, percent: value })
    : null;
  return parsed?.ok ? parsed.scholarship : null;
}

/** What the database row holds (src/lib/admission-offers.ts): a null kind means no scholarship. */
export function scholarshipFromRow(row: { scholarshipKind: string | null; scholarshipAmount: number | null; scholarshipCurrency: string | null; scholarshipPercent: number | null } | null | undefined): Scholarship | null {
  if (!row?.scholarshipKind) return null;
  const parsed = parseScholarship(row.scholarshipKind === "AMOUNT" ? { kind: "AMOUNT", amount: row.scholarshipAmount, currency: row.scholarshipCurrency } : { kind: row.scholarshipKind, percent: row.scholarshipPercent });
  return parsed.ok ? parsed.scholarship : null;
}

const grouped = (n: number) => n.toLocaleString("en-US");

function formatAmountEn(amount: number, currency: ScholarshipCurrency): string {
  return `${currency} ${grouped(amount)}`;
}

/** How admins read a scholarship in lists and exports: "Awarded (no figure)", "USD 2,000", "20% of tuition", "Full tuition". */
export function scholarshipLabel(scholarship: Scholarship | null | undefined): string {
  if (!scholarship) return "";
  if (scholarship.kind === "AWARD") return "Awarded (no figure)";
  if (scholarship.kind === "AMOUNT") return formatAmountEn(scholarship.amount, scholarship.currency);
  return scholarship.percent === 100 ? "Full tuition" : `${scholarship.percent}% of tuition`;
}

/** The whole tuition is covered: the letter's next step then does not ask for a tuition payment. */
export const fullTuition = (scholarship: Scholarship | null | undefined) => scholarship?.kind === "PERCENT" && scholarship.percent === 100;

/**
 * The scholarship paragraph of the letter in each language, or null when there is no scholarship: then the letter has
 * no such paragraph and no other sentence mentions scholarships. An amount or a share is a deduction from the tuition
 * and the contract governs its terms; a scholarship without a figure promises the details with the registration notice
 * (`registered`: the student is already enrolled, so the details are promised separately instead).
 */
export function scholarshipParagraph(scholarship: Scholarship | null | undefined, studentName: string, registered = false): { ko: string; en: string } | null {
  if (!scholarship) return null;
  const name = studentName.trim();
  const selectedKo = `아울러 ${name ? `${name} 학생을` : "지원하신 학생을"} CRI 장학생으로 선발하였습니다.`;
  const whoEn = name || "The student";
  const contractKo = "세부 조건은 프로그램 계약서에 따릅니다.", contractEn = "The program contract sets out the terms.";
  if (scholarship.kind === "AWARD") {
    // After registration there is no registration notice left to carry the details.
    return registered
      ? { ko: `${selectedKo} 장학금 내용은 입학팀이 따로 알려 드리겠습니다.`, en: `${whoEn} has also been selected for a CRI scholarship. Admissions will send the details separately.` }
      : { ko: `${selectedKo} 장학금 내용은 등록 안내와 함께 알려 드리겠습니다.`, en: `${whoEn} has also been selected for a CRI scholarship. We will send the details together with the registration information.` };
  }
  if (scholarship.kind === "AMOUNT") {
    const amountKo = scholarship.currency === "USD" ? `미화 ${grouped(scholarship.amount)}달러` : `${grouped(scholarship.amount)}원`;
    return {
      ko: `${selectedKo} 장학금은 ${amountKo}이며, 수업료에서 차감됩니다. ${contractKo}`,
      en: `${whoEn} has also been selected for a CRI scholarship of ${formatAmountEn(scholarship.amount, scholarship.currency)}, which is deducted from the program tuition. ${contractEn}`,
    };
  }
  if (scholarship.percent === 100) {
    return { ko: `${selectedKo} 장학금은 수업료 전액입니다. ${contractKo}`, en: `${whoEn} has also been selected for a full-tuition CRI scholarship. ${contractEn}` };
  }
  // After registration the tuition is no longer something "you will pay": the plain wording of the amount variant.
  return registered
    ? {
        ko: `${selectedKo} 장학금은 수업료의 ${scholarship.percent}%이며, 수업료에서 차감됩니다. ${contractKo}`,
        en: `${whoEn} has also been selected for a CRI scholarship of ${scholarship.percent}% of the program tuition, which is deducted from the tuition. ${contractEn}`,
      }
    : {
        ko: `${selectedKo} 장학금은 수업료의 ${scholarship.percent}%이며, 납부하실 수업료에서 차감됩니다. ${contractKo}`,
        en: `${whoEn} has also been selected for a CRI scholarship of ${scholarship.percent}% of the program tuition, which is deducted from the tuition you pay. ${contractEn}`,
      };
}

// ── names and programs as a letter prints them ──────────────────────────────────────────────────────────────────

/** One line of plain text: line breaks, tabs, control and invisible characters can never add a line or hide text. */
export function oneLine(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[\s\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

const HANGUL_WORD = /^[가-힣]+$/;
export const LETTER_NAME_MAX = 40;
/** A name has at most this many words. */
const NAME_WORDS_MAX = 4;
/** A Korean name is one word of two to four syllables (김민, 김민준, 남궁민수). */
const KOREAN_NAME = /^[가-힣]{2,4}$/;
/**
 * The letters names in Latin script are written with: English, the accented letters of the European languages and of
 * Vietnamese. Not every sign Unicode calls Latin: small capitals and other look-alikes are left out.
 */
const LATIN = "A-Za-zÀ-ÖØ-öø-ɏḀ-ỿ";
/** A word of a name in Latin letters, with a hyphen or an apostrophe inside at most: "Min-jun", "O'Neil", "José". */
const LATIN_WORD = new RegExp(`^[${LATIN}]+(?:[-'’][${LATIN}]+)*$`);
/**
 * Initials, and the three abbreviations names really carry, are the only words with a period: "J.", "A.J.", "Jr.",
 * "Sr.", "St." (so "evil.example" and "ride." are not name words).
 */
const INITIALS = new RegExp(`^(?:(?:[${LATIN}]\\.){1,3}|Jr\\.|Sr\\.|St\\.)$`);
/** One more name in brackets, as some students add their English name: "(Daniel)". */
const BRACKETED_NAME = new RegExp(`^\\([${LATIN}]+(?:[-'’][${LATIN}]+)*\\)$`);
/**
 * Names written in another script are printed only when the whole name is in that one script: Chinese characters and
 * kana (a word of Chinese characters has at most four), Cyrillic, Arabic, Devanagari, Thai.
 */
const OTHER_SCRIPT_NAMES = [
  /^(?:\p{Script=Han}{1,4}|[\p{Script=Hiragana}\p{Script=Katakana}ー]{1,12})$/u,
  /^\p{Script=Cyrillic}{1,20}$/u,
  /^[\p{Script=Arabic}\p{M}]{1,20}$/u,
  /^[\p{Script=Devanagari}\p{M}]{1,20}$/u,
  /^[\p{Script=Thai}\p{M}]{1,24}$/u,
];
/** Words of a decision, a scholarship or money: they belong to the letter's own sentences, never to a name. */
const NOT_A_NAME_KO = /장학|합격|선발|전액|면제|수업료|수강료|학비|무료|무상|할인|감면|환불|입금|등록|확정|보장|취소/;
/**
 * The same in English, matched against a folded copy of the name (`foldLatin`): accents, hyphens and apostrophes are
 * removed and "l" is read as "i", so "Schol-arship", "SCHOLARSHlP" and "Scholarshíp" are all "schoiarship" here.
 * That is why the entries are spelled with "i" where the word has an "l".
 */
const NOT_A_NAME_EN = /\b(schoiarships?|schoiars?|award(ed|s|ees?)?|tuition|fees?|free|funded|fuii|ride|waive[drs]?|waivers?|accepted|admitted|admissions?|offer(ed|s)?|refund(ed|s)?|discount(ed|s)?|payments?|paid|prize|winner|bursar(y|ies)|sponsor(ed|s|ship)?|aid|stipend|feiiowship|costs?|covered|gratis|compiimentary|exempt(ed|ion)?|guaranteed?|approved|confirmed|www|https?)\b/;
const NOT_A_NAME_HAN = /奖|獎|奬|奨|学费|學費|免费|免費|免除|全額|全额|全免|录取|錄取|合格|選拔|选拔|無料|無償|割引|減免|减免|確定|确定|保障|资助|資助|助学|助學|特待|授業料/;
/**
 * The one real kind of name the Korean list would catch: family name 장 with a given name that begins with 학
 * (장학수, 장학영). Only the syllables such given names end in, so 장학생, 장학금, 장학회, 장학반 or 장학을 stay refused.
 */
const JANG_HAK_NAME = /^장학[수영준진민성현철범규래봉근림석송순승연열윤종천태필호훈희]$/;
/** Family names of two syllables; every other Korean family name has one. */
const TWO_SYLLABLE_FAMILY = new Set(["남궁", "황보", "제갈", "선우", "독고", "사공", "서문", "동방", "어금", "망절"]);
const familyLike = (word: string) => word.length === 1 || TWO_SYLLABLE_FAMILY.has(word);

/** A Korean name part without the spaces some people type between syllables ("김 민준" → "김민준"); other text as it is. */
function tight(part: string): string {
  const joined = part.replace(/ /g, "");
  return HANGUL_WORD.test(joined) ? joined : part;
}

/**
 * The two ways a Korean first field can be read when it is the family name plus exactly one more syllable:
 * "김민" + "김" is a whole name typed into the first field (a one-syllable given name), "서연" + "서" is a given name
 * that begins with the family-name syllable (서서연). Code cannot tell them apart. Null for every other pair.
 */
export function ambiguousKoreanName(first: string, last: string): { whole: string; doubled: string } | null {
  const given = tight(first), family = tight(last);
  if (!given || !family || !HANGUL_WORD.test(given) || !HANGUL_WORD.test(family)) return null;
  return given.startsWith(family) && given.length === family.length + 1 ? { whole: given, doubled: `${family}${given}` } : null;
}

/** True when the two lists of words are the same, whatever the capitals. */
const sameWords = (a: string[], b: string[]) => a.length === b.length && a.every((word, i) => word.toLowerCase() === b[i].toLowerCase());

/**
 * A first and a last name as one name: Korean names family name first without a space (민준 + 김 → 김민준), other names
 * "first last". The form asks for the given name ("이름") first, then the family name ("성"), and pre-fills them from
 * the account's name (first word, then the rest); people also type the whole name into one field or into both, or
 * the two the other way round, so:
 * - the same text in both fields is the name once (김민준 + 김민준 → 김민준; Minjun Kim + minjun kim → Minjun Kim);
 * - a first field that starts with the family name is the whole name (김민준 + 김 → 김민준, 김민 + 김 → 김민;
 *   Kim Minjun + Kim → Kim Minjun);
 * - a family-name field that already holds the given name is the whole name (민준 + 김민준 → 김민준;
 *   Minjun + Minjun Kim → Minjun Kim);
 * - a first field that can only be a family name, with a second field that cannot be one, is the pair the other way
 *   round (김 + 민준 → 김민준, 남궁 + 민수 → 남궁민수: the pre-fill of an account named "김 민준").
 * One pair stays open (`ambiguousKoreanName`): there the whole-name reading is used, because a doubled family name
 * (김김민) is the worse mistake, unless `accountName`, the name on the applicant's account, is the doubled form itself
 * (account 서서연, fields 서연 + 서 → 서서연). Two single syllables cannot be told apart either (민 + 김 is 김민 as the
 * form asks; 김 + 민 prints 민김). Admin screens and emails join names with this one rule.
 */
export function joinName(first: string, last: string, accountName?: string | null): string {
  const given = tight(first), family = tight(last);
  if (given && family && HANGUL_WORD.test(given) && HANGUL_WORD.test(family)) {
    if (given === family) return given;
    if (family.endsWith(given) && family.length > given.length) return family;
    if (given.startsWith(family)) {
      const open = ambiguousKoreanName(given, family);
      return open && tight((accountName ?? "").trim()) === open.doubled ? open.doubled : given;
    }
    if (familyLike(given) && !familyLike(family)) return family.startsWith(given) ? family : `${given}${family}`;
    return `${family}${given}`;
  }
  if (given && family) {
    const g = given.split(" "), f = family.split(" ");
    if (sameWords(g, f)) return given;
    if (g.length > f.length && (sameWords(g.slice(0, f.length), f) || sameWords(g.slice(-f.length), f))) return given;
    if (f.length > g.length && (sameWords(f.slice(0, g.length), g) || sameWords(f.slice(-g.length), g))) return family;
  }
  return [given, family].filter(Boolean).join(" ");
}

/** The name as the English word list reads it: no accents, hyphens, apostrophes, periods or brackets, lower case, "l" as "i". */
function foldLatin(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i").replace(/[-'’.()]/g, "").toLowerCase().replace(/l/g, "i");
}

/**
 * True when the text has the shape of a name and nothing else. At most four words and 40 characters, then one of:
 * - Korean: ONE Hangul word of two to four syllables, with at most one more word beside it, an English name written
 *   plainly or in brackets ("김민준", "김민준 (Daniel)", "Daniel 김민준");
 * - Latin letters: words with a hyphen or an apostrophe inside at most, a period only as initials or Jr./Sr./St.,
 *   and at most one more name in brackets ("Min-jun O'Neil (Daniel)", "A.J. Kim");
 * - another script: every word in the same one (OTHER_SCRIPT_NAMES), at most three words.
 * No comma, colon, digit, slash, quote or other sign anywhere, no word that mixes scripts, and none of the letter's
 * own words (합격, 장학, 학비, scholarship, tuition, free, sponsored ...).
 */
function looksLikeName(name: string): boolean {
  if (!name || name.length > LETTER_NAME_MAX) return false;
  const words = name.split(" ");
  if (words.length > NAME_WORDS_MAX) return false;
  const korean = words.filter((word) => /[가-힣ㄱ-ㆎ]/.test(word));
  if (korean.length) {
    if (korean.length !== 1 || !KOREAN_NAME.test(korean[0])) return false;
    if (NOT_A_NAME_KO.test(korean[0]) && !JANG_HAK_NAME.test(korean[0])) return false;
    const beside = words.filter((word) => word !== korean[0]);
    if (beside.length > 1 || (beside.length === 1 && !LATIN_WORD.test(beside[0]) && !BRACKETED_NAME.test(beside[0]))) return false;
    return !NOT_A_NAME_EN.test(foldLatin(name));
  }
  if (words.every((word) => LATIN_WORD.test(word) || INITIALS.test(word) || BRACKETED_NAME.test(word))) {
    return words.filter((word) => BRACKETED_NAME.test(word)).length <= 1 && !NOT_A_NAME_EN.test(foldLatin(name));
  }
  return words.length <= 3 && OTHER_SCRIPT_NAMES.some((script) => words.every((word) => script.test(word))) && !NOT_A_NAME_HAN.test(name);
}

/** "민준(Daniel)" → ["민준", "(Daniel)"]: one bracketed group at the very end of a field, apart from the name before it. */
function withoutBrackets(field: string): [string, string] {
  const found = /^([^()]+?)\s*(\([^()]*\))$/.exec(field);
  return found ? [found[1].trim(), found[2]] : [field, ""];
}

/**
 * The student's name as a letter prints it, from the two name fields of the application form (joined by `joinName`).
 * - `fallback` (the account name of a student's own account) is used when the form has no name.
 * - `accountName` (the name on the applicant's account, whoever it belongs to) only settles the one open Korean
 *   reading in `joinName`.
 * - Anything that does not have the shape of a name (`looksLikeName`) is left out and the letter is worded without a
 *   name (`leftOut` says what was dropped). Text typed by an applicant goes into an email that carries CRI's name, so
 *   the rule errs towards leaving a name out; it is a filter, not a proof (a single unlisted word still passes), which
 *   is why the acceptance window and the interview-times window show the name before anything is sent.
 * - `check`: the other reading of an open Korean pair, for the acceptance window to show beside the printed name.
 * Compatibility forms are folded first (full-width letters, Hangul typed or pasted as separate jamo), and a line
 * break counts as a space.
 */
export function letterName(input: { first?: unknown; last?: unknown; fallback?: unknown; accountName?: unknown }): { name: string; leftOut: string | null; check?: string | null } {
  const fold = (value: unknown, max: number) => oneLine(typeof value === "string" ? value.normalize("NFKC") : value, max);
  // "민준(Daniel)" + "김": a second name in brackets at the end of a field is set aside while the two fields are joined
  // (김민준) and put back after them. Whether it is a name is judged with the rest.
  const [first, firstExtra] = withoutBrackets(fold(input.first, 200)), [last, lastExtra] = withoutBrackets(fold(input.last, 200));
  const account = fold(input.accountName, 200), extra = firstExtra || lastExtra;
  const joined = joinName(first, last, account);
  const name = [joined, extra].filter(Boolean).join(" ") || fold(input.fallback, 200);
  if (!name) return { name: "", leftOut: null };
  if (!looksLikeName(name)) return { name: "", leftOut: name.slice(0, 80) };
  const open = ambiguousKoreanName(first, last);
  if (!open) return { name, leftOut: null };
  return { name, leftOut: null, check: [joined === open.whole ? open.doubled : open.whole, extra].filter(Boolean).join(" ") };
}

/**
 * How a letter names the course: never by its bare title. Titles are short ("Oxford Psychology", "MIT Business"), and
 * "accepted to Oxford Psychology" would read as admission to the university. `programName` is the CRI program the
 * course belongs to (programFacts().name, e.g. "Winter Online Research Program"); without one the generic form is used.
 */
export function courseLabel(course: { title: string; programName: string | null }): { ko: string; en: string } {
  const title = oneLine(course.title, 200);
  const program = oneLine(course.programName, 120).replace(/^CRI\s+/i, "");
  if (!program || title.toLowerCase().includes(program.toLowerCase())) {
    return /\bCRI\b/.test(title) ? { ko: `${title} 과정`, en: `the ${title} course` } : { ko: `CRI 리서치 프로그램 ‘${title}’ 과정`, en: `the CRI research program “${title}”` };
  }
  return { ko: `CRI ${program}의 ${title} 과정`, en: `the ${title} course of the CRI ${program}` };
}

// ── the letter ──────────────────────────────────────────────────────────────────────────────────────────────────

export type AcceptanceLetterInput = {
  /** As `letterName` returns it ("" = worded without a name). */
  studentName: string;
  /** The course the letter names: the final course when admissions set one, else the program applied to. */
  course: { title: string; programName: string | null };
  /** The title of the program applied to, when the letter names another course (a placement by admissions). */
  appliedTitle?: string | null;
  scholarship: Scholarship | null;
  /** Where the family reads the letter again after signing in. */
  portalUrl: string;
  /** Already enrolled: the letter does not describe registration as the next step. */
  registered?: boolean;
  /** An earlier letter went out: this one says whether it replaces it (`changed`) or repeats it. */
  replaces?: { sentAt: Date | string; changed: boolean } | null;
};

const DIVIDER = ["", "──────────", ""];

/**
 * Whether a new letter says something else than the last one that was emailed (then it "replaces" it and its subject
 * says "(수정) / Updated"; otherwise it only repeats it): another scholarship, or another course than the one that
 * letter named. `last`: the stored scholarship key and text of the earlier letter.
 */
export function replacesEarlier(last: { scholarship: string; body: string }, next: { scholarship: Scholarship | null; course: { title: string; programName: string | null } }): boolean {
  return last.scholarship !== scholarshipKey(next.scholarship) || !last.body.includes(courseLabel(next.course).ko);
}

/** "12월 11일" / "11 December" in Korea time: the day an earlier letter was sent. */
function letterDay(value: Date | string): { ko: string; en: string } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", day: "numeric", month: "long" }).formatToParts(new Date(value));
  const day = parts.find((part) => part.type === "day")?.value ?? "", month = parts.find((part) => part.type === "month")?.value ?? "";
  const monthNumber = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", month: "numeric" }).format(new Date(value));
  return { ko: `${monthNumber}월 ${day}일`, en: `${day} ${month}` };
}

export function acceptanceSubject(input: Pick<AcceptanceLetterInput, "studentName" | "replaces">): string {
  const name = input.studentName.trim();
  const updated = Boolean(input.replaces?.changed);
  return `[CRI] ${updated ? "(수정) " : ""}${name ? `${name} 학생 ` : ""}최종 합격 안내 / ${updated ? "Updated acceptance letter" : "Acceptance letter"}`;
}

/**
 * The acceptance letter: plain text, Korean first and then English, like the interview emails. With a scholarship the
 * letter gains one paragraph in each language; without one it does not mention scholarships.
 */
export function acceptanceLetter(input: AcceptanceLetterInput): { subject: string; text: string } {
  const name = input.studentName.trim();
  const label = courseLabel(input.course);
  const title = oneLine(input.course.title, 200);
  const applied = oneLine(input.appliedTitle, 200);
  const placed = applied && applied !== title ? { ko: `지원하신 과정은 ${applied} 과정이며, 입학 심사 결과 ${title} 과정으로 배정되었습니다.`, en: `The application was for the ${applied} course; after review, admissions has placed the student in the ${title} course.` } : null;
  const award = scholarshipParagraph(input.scholarship, name, Boolean(input.registered));
  const full = fullTuition(input.scholarship);
  const earlier = input.replaces ? letterDay(input.replaces.sentAt) : null;
  const again = !earlier ? null : input.replaces!.changed
    ? { ko: `이 메일은 ${earlier.ko}에 보내 드린 합격 안내를 대신합니다.`, en: `This letter replaces the one we sent on ${earlier.en}.` }
    : { ko: `${earlier.ko}에 보내 드린 합격 안내를 다시 보내 드립니다.`, en: `Here again is the acceptance letter we sent on ${earlier.en}.` };
  const ko = [
    `안녕하세요, CRI 입학팀입니다.`,
    ...(again ? [``, again.ko] : []),
    ``,
    `${name ? `${name} 학생이 ` : ""}${label.ko}에 최종 합격하셨습니다. 진심으로 축하드립니다.`,
    ...(placed ? [placed.ko] : []),
    ...(award ? [``, award.ko] : []),
    ``,
    ...(input.registered ? [] : [`다음 단계는 등록입니다. 등록은 ${full ? "프로그램 계약서 작성으로" : "프로그램 계약서 작성과 수업료 납부로"} 완료되며, 등록을 마치시면 참가가 확정됩니다. 등록 절차는 입학팀이 따로 안내해 드립니다.`]),
    `이 안내는 지원하실 때 사용하신 계정으로 CRI 포털에 로그인하시면 다시 보실 수 있습니다: ${input.portalUrl}`,
    `궁금하신 점이 있으시면 이 메일에 회신해 주세요.`,
    ``,
    `문의: ${COMPANY.email} · ${COMPANY.phoneDomestic}`,
    `CRI 입학팀`,
  ];
  const en = [
    `Hello from CRI Admissions.`,
    ...(again ? [``, again.en] : []),
    ``,
    name ? `We are pleased to let you know that ${name} has been accepted to ${label.en}. Congratulations.` : `We are pleased to offer the student a place in ${label.en}. Congratulations.`,
    ...(placed ? [placed.en] : []),
    ...(award ? [``, award.en] : []),
    ``,
    ...(input.registered ? [] : [`The next step is registration: ${full ? "signing the program contract" : "signing the program contract and paying tuition"}. Your place is confirmed once registration is complete. Admissions will send the registration details separately.`]),
    `To read this letter again, sign in to the CRI portal with the account used to apply: ${input.portalUrl}`,
    `If you have any questions, just reply to this email.`,
    ``,
    `Questions: ${COMPANY.email} · ${COMPANY.phone}`,
    `CRI Admissions`,
  ];
  return { subject: acceptanceSubject(input), text: [...ko, ...DIVIDER, ...en].join("\n") };
}

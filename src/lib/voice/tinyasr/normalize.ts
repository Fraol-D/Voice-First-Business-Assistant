import {
  normalizeTinyAsrLocale,
  type TinyAsrLocale,
  type TinyAsrTranscriptState,
} from "./models";

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "billion",
  "trillion",
] as const;

const SCALE_WORDS = [
  "hundred",
  "thousand",
  "million",
  "billion",
  "trillion",
] as const;

const NUMBER_WORD_SOURCE = NUMBER_WORDS.join("|");
const SCALE_WORD_SOURCE = SCALE_WORDS.join("|");

/** Digits such as 200, 800, 1,500, 25.5, 1,250.75 */
const DIGIT_NUMBER_SOURCE = "\\d+(?:,\\d{3})*(?:\\.\\d+)?";

/** Single or hyphenated English number word such as two, hundred, twenty-five */
const NUMBER_WORD_TOKEN_SOURCE = `(?:${NUMBER_WORD_SOURCE})(?:-(?:${NUMBER_WORD_SOURCE}))*`;

/** Single number token (digits or English number word) */
const NUMBER_TOKEN_SOURCE = `(?:${DIGIT_NUMBER_SOURCE}|${NUMBER_WORD_TOKEN_SOURCE})`;

/**
 * Full spoken or numeric quantity expression used inside price phrases, e.g.:
 * - "200", "1,500", "25.5"
 * - "two hundred", "two hundred and fifty", "one thousand, five hundred"
 * - "twenty-five", "a hundred", "1.5 thousand", "twenty five point five"
 */
const NUMBER_PHRASE_SOURCE = `(?:a\\s+(?:${SCALE_WORD_SOURCE})|${NUMBER_TOKEN_SOURCE})(?:(?:,\\s+|\\s+(?:(?:and|point)\\s+)?)${NUMBER_TOKEN_SOURCE})*`;

/**
 * Price/payment cues before a number that disambiguate singular "beer" -> "birr"
 * without touching beverage quantities like "Sold 5 beers" or "Bought 2 beer".
 */
const PRICE_CUE_SOURCE = [
  "for",
  "at",
  "worth",
  "costs?(?:\\s+(?:me|us|him|her|them))?",
  "costing(?:\\s+(?:me|us|him|her|them))?",
  "costed(?:\\s+(?:me|us|him|her|them))?",
  "pays?(?:\\s+(?:me|us|him|her|them))?",
  "paid(?:\\s+(?:me|us|him|her|them))?",
  "paying(?:\\s+(?:me|us|him|her|them))?",
  "spends?",
  "spent",
  "spending",
  "charges?(?:\\s+(?:me|us|him|her|them))?",
  "charged(?:\\s+(?:me|us|him|her|them))?",
  "charging(?:\\s+(?:me|us|him|her|them))?",
  "owes?(?:\\s+(?:me|us|him|her|them))?",
  "owed(?:\\s+(?:me|us|him|her|them))?",
  "owing(?:\\s+(?:me|us|him|her|them))?",
  "totals?(?:\\s+of)?",
  "totaling",
  "totalling",
  "priced?(?:\\s+(?:at|of))?",
  "(?:amount|debt|expense|balance|profit|deposit|discount|credit)\\s+of",
].join("|");

const OPTIONAL_APPROX_MODIFIER_SOURCE =
  "(?:(?:about|around|roughly|approximately|nearly|almost|over|under|only|just)\\s+)?";

/**
 * Right boundary ensuring whole-word matching while preserving trailing
 * punctuation (".", "?", ",", "!", ";", ")", etc.) and skipping plurals,
 * derivatives, possessives ("bear's"), or hyphenated compounds ("bear-like").
 */
const WORD_END_BOUNDARY = "(?![A-Za-z0-9_]|'[A-Za-z]|-[A-Za-z0-9_])";

/**
 * Rule 1: Replace whole-word "bear" or "bare" (case-insensitive) with "birr"
 * when immediately preceded by a number (digits or English number words).
 */
const NUMBER_BEAR_OR_BARE_REGEX = new RegExp(
  `((?<![A-Za-z0-9_.,])${DIGIT_NUMBER_SOURCE}|(?<![A-Za-z0-9_-])${NUMBER_WORD_TOKEN_SOURCE})(\\s+)(?:bear|bare)${WORD_END_BOUNDARY}`,
  "gi",
);

/**
 * Rule 2: Replace singular whole-word "beer" (case-insensitive) with "birr"
 * ONLY when preceded by an explicit price phrase + number.
 */
const PRICE_PHRASE_BEER_REGEX = new RegExp(
  `((?<![A-Za-z0-9_-])(?:${PRICE_CUE_SOURCE})\\s+${OPTIONAL_APPROX_MODIFIER_SOURCE}${NUMBER_PHRASE_SOURCE})(\\s+)beer${WORD_END_BOUNDARY}`,
  "gi",
);

/**
 * Deterministically normalizes common English TinyASR misrecognitions of the
 * Ethiopian currency unit "birr" ("bear", "bare", and price-context "beer").
 */
export function normalizeEnglishTinyAsrTranscript(text: string): string {
  if (!text) {
    return text;
  }

  return text
    .replace(NUMBER_BEAR_OR_BARE_REGEX, "$1$2birr")
    .replace(PRICE_PHRASE_BEER_REGEX, "$1$2birr");
}

/**
 * Applies English post-transcription normalization only when the active
 * TinyASR locale is English. Amharic transcripts are returned untouched.
 */
export function normalizeTinyAsrTranscript(
  text: string,
  locale: TinyAsrLocale | string | undefined | null,
): string {
  if (normalizeTinyAsrLocale(locale) !== "en") {
    return text;
  }
  return normalizeEnglishTinyAsrTranscript(text);
}

/**
 * Normalizes a streaming TinyASR transcript state for display and finalization,
 * preserving cross-boundary context between committed and provisional words
 * (e.g., committed "for two hundred" + provisional "bear" -> provisional "birr").
 */
export function normalizeTinyAsrTranscriptState(
  state: TinyAsrTranscriptState,
  locale: TinyAsrLocale | string | undefined | null,
): TinyAsrTranscriptState {
  if (normalizeTinyAsrLocale(locale) !== "en") {
    return state;
  }

  const committedText = normalizeEnglishTinyAsrTranscript(state.committedText);
  const fullText = normalizeEnglishTinyAsrTranscript(state.fullText);

  let provisionalText = state.provisionalText;
  if (provisionalText) {
    if (!committedText) {
      provisionalText = fullText;
    } else if (fullText.startsWith(committedText)) {
      provisionalText = fullText.slice(committedText.length).trimStart();
    } else {
      provisionalText = normalizeEnglishTinyAsrTranscript(provisionalText);
    }
  }

  if (
    committedText === state.committedText &&
    provisionalText === state.provisionalText &&
    fullText === state.fullText
  ) {
    return state;
  }

  return {
    ...state,
    committedText,
    provisionalText,
    fullText,
  };
}

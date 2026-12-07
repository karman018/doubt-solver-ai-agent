import { Language } from '@doubtsolver/shared';

export type ResolvedLanguage = 'english' | 'gujarati' | 'hindi';

export interface LanguageResolution {
  targetLanguage: ResolvedLanguage;
  detectionSource:
    | 'explicit_request'
    | 'manual_preference'
    | 'auto_detect'
    | 'conversation_fallback'
    | 'default';
}

const GUJARATI_SCRIPT_RE = /[\u0A80-\u0AFF]/;
const DEVANAGARI_SCRIPT_RE = /[\u0900-\u097F]/;

// Explicit language requests inside a student message (Priority 1)
const EXPLICIT_GUJARATI_PATTERNS = [
  /\b(?:in|into|use|reply in|explain in|answer in|switch to|speak)\s+gujarati\b/i,
  /\bgujarati\s+(?:ma|maa|m[ae]in|language)\b/i,
  /ગુજરાતી\s*માં|ગુજરાતીમાં/,
];

const EXPLICIT_HINDI_PATTERNS = [
  /\b(?:in|into|use|reply in|explain in|answer in|switch to|speak)\s+hindi\b/i,
  /\bhindi\s+(?:mein|me|mai|ma|language)\b/i,
  /हिंदी\s*में|हिन्दी\s*में/,
];

const EXPLICIT_ENGLISH_PATTERNS = [
  /\b(?:in|into|use|reply in|explain in|answer in|switch to|speak)\s+english\b/i,
  /\benglish\s+(?:ma|maa|mein|me|language)\b/i,
];

// Strong Roman Gujarati tokens (words specific to Gujarati vs English/Hindi)
const ROMAN_GUJARATI_TOKENS = new Set([
  'samjavo',
  'samjavjo',
  'samjhao', // can also be Hindi; scored alongside other tokens
  'niyam',
  'bijo',
  'pahilo',
  'pahelo',
  'trijo',
  'chotho',
  'sathe',
  'mane',
  'tamne',
  'amne',
  'chhe',
  'kevi',
  'rite',
  'aapo',
  'lakho',
  'batavo',
  'nathi',
  'etle',
  'mate',
  'tame',
  'kem',
  'shu',
  'su',
  'udaharan',
  'bhag',
  'uttar',
  'prashna',
  'pachi',
  'no',
  'ni',
  'nu',
  'na',
  'ma',
  'thi',
  'ane',
  'pan',
  'hoy',
  'thay',
  'karo',
]);

// Words strongly unique to Roman Gujarati (rare/absent in English and Hindi)
const STRONG_GUJARATI_ONLY_TOKENS = new Set([
  'samjavo',
  'samjavjo',
  'bijo',
  'pahilo',
  'pahelo',
  'trijo',
  'chotho',
  'sathe',
  'mane',
  'tamne',
  'amne',
  'chhe',
  'kevi',
  'rite',
  'aapo',
  'lakho',
  'nathi',
  'etle',
  'tame',
  'kem',
  'shu',
  'udaharan',
  'pachi',
]);

const STRONG_HINDI_ONLY_TOKENS = new Set([
  'samjhao',
  'samajh',
  'nahi',
  'nahin',
  'aaya',
  'aayi',
  'kaise',
  'kyun',
  'kya',
  'hai',
  'hain',
  'mein',
  'batao',
  'bataiye',
  'likho',
  'kijiye',
  'karna',
  'hota',
  'hoti',
  'iska',
  'uski',
  'mujhe',
  'humko',
  'aur',
]);

export function detectExplicitLanguageRequest(text: string): ResolvedLanguage | null {
  if (!text) return null;
  if (EXPLICIT_GUJARATI_PATTERNS.some((re) => re.test(text))) return 'gujarati';
  if (EXPLICIT_HINDI_PATTERNS.some((re) => re.test(text))) return 'hindi';
  if (EXPLICIT_ENGLISH_PATTERNS.some((re) => re.test(text))) return 'english';
  return null;
}

export function detectTextLanguage(text: string): ResolvedLanguage | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Script detection is deterministic and unambiguous
  if (GUJARATI_SCRIPT_RE.test(trimmed)) return 'gujarati';
  if (DEVANAGARI_SCRIPT_RE.test(trimmed)) return 'hindi';

  const words = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return null;

  let gujStrong = 0;
  let gujGeneral = 0;
  let hinStrong = 0;

  for (const w of words) {
    if (STRONG_GUJARATI_ONLY_TOKENS.has(w)) gujStrong++;
    if (ROMAN_GUJARATI_TOKENS.has(w)) gujGeneral++;
    if (STRONG_HINDI_ONLY_TOKENS.has(w)) hinStrong++;
  }

  // Require clear signal so ordinary English words like "no" or "ma" (mass*accel) don't false-trigger
  if (gujStrong >= 1 && gujStrong >= hinStrong) {
    return 'gujarati';
  }
  if (gujGeneral >= 2 && gujGeneral > hinStrong) {
    return 'gujarati';
  }
  if (hinStrong >= 2 || (hinStrong >= 1 && words.length <= 6 && gujStrong === 0)) {
    return 'hindi';
  }

  // Neutral or English text
  return 'english';
}

function isManualLanguage(lang?: string): lang is ResolvedLanguage {
  return lang === 'english' || lang === 'gujarati' || lang === 'hindi';
}

/**
 * Resolves the response language following the exact priority order:
 * 1. Explicit language requested in the current message
 * 2. Manually selected language preference (when not 'auto')
 * 3. Auto-detected language of the current message
 * 4. Saved conversation preference fallback (for image-only / neutral prompts)
 * 5. Default ('english')
 */
export function resolveResponseLanguage(
  currentMessage: string,
  requestedLanguage?: Language | string,
  conversationLanguage?: Language | string
): LanguageResolution {
  // 1. Explicit request in message text
  const explicit = detectExplicitLanguageRequest(currentMessage);
  if (explicit) {
    return { targetLanguage: explicit, detectionSource: 'explicit_request' };
  }

  // 2. Manual preference from request or saved conversation (when not 'auto')
  if (isManualLanguage(requestedLanguage)) {
    return { targetLanguage: requestedLanguage, detectionSource: 'manual_preference' };
  }
  if (requestedLanguage !== 'auto' && isManualLanguage(conversationLanguage)) {
    return { targetLanguage: conversationLanguage, detectionSource: 'manual_preference' };
  }

  // 3. Auto-detect from current message (if it has meaningful non-trivial text)
  const hasScript =
    GUJARATI_SCRIPT_RE.test(currentMessage) || DEVANAGARI_SCRIPT_RE.test(currentMessage);
  const detected = detectTextLanguage(currentMessage);

  if (hasScript && detected) {
    return { targetLanguage: detected, detectionSource: 'auto_detect' };
  }
  if (detected === 'gujarati' || detected === 'hindi') {
    return { targetLanguage: detected, detectionSource: 'auto_detect' };
  }

  // If conversation itself was explicitly set to gujarati/hindi and current prompt is neutral/image-only
  if (isManualLanguage(conversationLanguage) && conversationLanguage !== 'english') {
    return { targetLanguage: conversationLanguage, detectionSource: 'conversation_fallback' };
  }

  if (detected === 'english') {
    return { targetLanguage: 'english', detectionSource: 'auto_detect' };
  }

  // 4. Fallback to saved conversation preference
  if (isManualLanguage(conversationLanguage)) {
    return { targetLanguage: conversationLanguage, detectionSource: 'conversation_fallback' };
  }

  // 5. Default
  return { targetLanguage: 'english', detectionSource: 'default' };
}

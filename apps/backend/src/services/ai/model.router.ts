import type { ExplanationMode } from '@doubtsolver/shared';
import { isProviderPermittedByPolicy } from './provider.adapter';
import { isProviderCircuitOpen } from './model.registry';

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';
export type LLMProviderKind = 'gemini' | 'openai' | 'custom_openai';

export interface DifficultyAssessment {
  difficulty: QuestionDifficulty;
  score: number;
  reasons: string[];
}

export interface ModelCandidate {
  provider: LLMProviderKind;
  model: string;
  tier: QuestionDifficulty;
  supportsVision: boolean;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  maxOutputTokensOverride?: number;
  escalationFrom?: QuestionDifficulty;
}

export interface RoutingPlan {
  assessment: DifficultyAssessment;
  candidates: ModelCandidate[];
  routingEnabled: boolean;
  escalationReason?: string;
}

export interface ClassifyInput {
  newMessage: string;
  explanationMode: ExplanationMode;
  subjectName: string;
  classLevel: number;
  hasImage: boolean;
  language: string;
  historyCount?: number;
}

const HARD_KEYWORD_PATTERNS: RegExp[] = [
  /\b(derive|derivation|prove\s+that|show\s+that|verify\s+that|establish)\b/i,
  /\b(integrate|integration|antiderivative|differential\s+equation|eigen|matrix\s+inverse|determinant)\b/i,
  /\b(maxwell|gauss'?s?\s+law|kirchhoff|wheatstone|biot[- ]savart|ampere'?s?\s+law|faraday|lenz|lcr|impedance|resonance)\b/i,
  /\b(carnot|entropy|gibbs|nernst|kinetics|equilibrium\s+constant|buffer|electrochemistry|hybridi[sz]ation)\b/i,
  /\b(reaction\s+mechanism|synthesis|iupac\s+name\s+of|stereochemistry|isomerism|sn1|sn2|aldol|cannizzaro)\b/i,
  /\b(krebs|calvin\s+cycle|glycolysis|transcription|translation|hardy[- ]weinberg|recombinant\s+dna|pcr)\b/i,
  /\b(jee|neet|competitive|board\s+exam\s+question|numerical\s+with\s+steps)\b/i,
  // Gujarati hard-reasoning terms: સાબિત (prove), વિકલન (differentiation), સંકલન (integration), તારવો (derive)
  /સાબિત|વિકલન|સંકલન|તારવો|સમીકરણ\s*મેળવો|ક્રિયાવિધિ/,
];

const CONFUSION_FOLLOWUP_RE =
  /\b(didn'?t\s+understand|not\s+clear|still\s+confused|wrong|re-?explain|step\s+by\s+step\s+again|samajh\s+nahi|nathi\s+samjayu|fari\s+samjavo)\b|નથી\s*સમજાયું|ફરી\s*સમજાવો/i;

const NUMERICAL_OR_FORMULA_RE =
  /(\d+\s*(m\/s|m\/s2|kg|newton|joule|watt|volt|ohm|amp|hz|mol|atm|kpa|cm|mm|nm|°c|kelvin|rad|%))|(\$\$|\\frac|\\int|\\sum|\^2|\bcalculate\b|\bfind\s+the\s+(value|magnitude|force|velocity|acceleration|current|voltage|ph|molarity|probability|area|volume|derivative)\b)/i;

const PLACEHOLDER_KEYS = new Set(['', 'PASTE_NEW_KEY_HERE', 'your-gemini-api-key', 'your-api-key']);

export function isConfiguredApiKey(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed || PLACEHOLDER_KEYS.has(trimmed)) return false;
  if (trimmed.startsWith('your-') || trimmed.includes('example.')) return false;
  return true;
}

export function classifyQuestionDifficulty(input: ClassifyInput): DifficultyAssessment {
  const msg = (input.newMessage || '').trim();
  let score = 0;
  const reasons: string[] = [];

  if (CONFUSION_FOLLOWUP_RE.test(msg)) {
    score += 3;
    reasons.push('confusion_followup');
  }

  let hardKeywordHits = 0;
  for (const re of HARD_KEYWORD_PATTERNS) {
    if (re.test(msg)) hardKeywordHits += 1;
  }
  if (hardKeywordHits >= 2) {
    score += 3;
    reasons.push('multi_hard_topics');
  } else if (hardKeywordHits === 1) {
    score += 2;
    reasons.push('hard_topic_keyword');
  }

  const questionMarks = (msg.match(/\?/g) || []).length;
  if (/\([a-d1-3i]+\)/i.test(msg) || questionMarks >= 2) {
    score += 2;
    reasons.push('multi_part_question');
  }

  const numericMatches = msg.match(/\d+(\.\d+)?/g) || [];
  if (NUMERICAL_OR_FORMULA_RE.test(msg) || numericMatches.length >= 3) {
    score += 1;
    reasons.push('numerical_or_formula');
  }

  if (input.hasImage) {
    score += 2;
    reasons.push('image_multimodal');
  }

  if (input.explanationMode === 'steps' || input.explanationMode === 'exam') {
    score += 1;
    reasons.push(`mode_${input.explanationMode}`);
  } else if (input.explanationMode === 'detailed' && msg.length >= 100) {
    score += 1;
    reasons.push('detailed_long_prompt');
  }

  if (msg.length >= 260) {
    score += 1;
    reasons.push('long_prompt');
  }

  if (input.language === 'gujarati' && msg.length >= 60 && score === 0) {
    score += 1;
    reasons.push('gujarati_quality_boost');
  }

  if (
    input.classLevel === 12 &&
    (input.subjectName === 'Mathematics' || input.subjectName === 'Physics') &&
    score === 2 &&
    (input.explanationMode === 'steps' || input.explanationMode === 'exam')
  ) {
    score += 1;
    reasons.push('class12_stem_depth');
  }

  const difficulty: QuestionDifficulty =
    score >= 3 ? 'hard' : score >= 1 ? 'medium' : 'easy';

  return { difficulty, score, reasons };
}

export interface AvailableProviders {
  gemini: boolean;
  openai: boolean;
  customOpenAI: boolean;
}

export function getAvailableProviders(): AvailableProviders {
  return {
    gemini: isConfiguredApiKey(process.env.GEMINI_API_KEY),
    openai: false,
    customOpenAI: false,
  };
}

function dedupeCandidates(list: ModelCandidate[]): ModelCandidate[] {
  const seen = new Set<string>();
  const out: ModelCandidate[] = [];
  for (const item of list) {
    const key = `${item.provider}:${item.model}`;
    if (!item.model || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const REASONING_COMPARISON_RE =
  /\b(compare|contrast|distinguish\s+between|differentiate|why\s+does|exception|order\s+of\s+stability|reaction\s+mechanism)\b/i;

function shouldPreEscalateEasyToMedium(
  input: ClassifyInput,
  assessment: DifficultyAssessment
): string | undefined {
  if (assessment.difficulty !== 'easy') return undefined;
  const msg = (input.newMessage || '').trim();
  if (REASONING_COMPARISON_RE.test(msg)) return 'conceptual_comparison_escalation';
  if (input.explanationMode === 'detailed' && msg.length >= 65) {
    return 'detailed_mode_length_escalation';
  }
  if (input.classLevel === 12 && msg.length >= 95) {
    return 'class12_complexity_escalation';
  }
  return undefined;
}

/**
 * Selects single-provider Google Gemini primary + optional bounded fallback model
 * using GEMINI_MODEL (default: gemini-3.5-flash-lite) for low-cost academic execution.
 */
export function buildRoutingPlan(
  input: ClassifyInput,
  overrideConfig?: {
    activeModel?: string;
    fallbackEnabled?: boolean;
    fallbackModel?: string | null;
    easyModel?: string;
    easyReasoningEffort?: 'none' | 'low' | 'medium';
    easyMaxOutputTokens?: number;
    blockGeminiChatFallback?: boolean;
    pilotGeminiDisabled?: boolean;
    disableHardEscalation?: boolean;
  }
): RoutingPlan {
  const assessment = classifyQuestionDifficulty(input);
  const providers = getAvailableProviders();

  if (!providers.gemini || !isProviderPermittedByPolicy('gemini', overrideConfig)) {
    return {
      assessment,
      candidates: [],
      routingEnabled: false,
    };
  }

  const preEscalationReason = shouldPreEscalateEasyToMedium(input, assessment);
  const effectiveDifficulty: QuestionDifficulty = preEscalationReason
    ? 'medium'
    : assessment.difficulty;

  const defaultModel =
    process.env.GEMINI_MODEL?.trim() ||
    overrideConfig?.activeModel ||
    'gemini-3.5-flash-lite';
  const tierModel =
    effectiveDifficulty === 'easy'
      ? process.env.GEMINI_MODEL_EASY?.trim() || defaultModel
      : effectiveDifficulty === 'medium'
        ? process.env.GEMINI_MODEL_MEDIUM?.trim() || defaultModel
        : process.env.GEMINI_MODEL_HARD?.trim() || defaultModel;

  const fallbackEnabled = overrideConfig?.fallbackEnabled !== false;
  const fallbackModel =
    overrideConfig?.fallbackModel ??
    (process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-2.5-flash-lite');

  const rawEnvThinking = (process.env.GEMINI_THINKING_LEVEL || 'low').trim().toLowerCase();
  const thinkingLevel: 'minimal' | 'low' | 'medium' | 'high' =
    rawEnvThinking === 'minimal' ||
    rawEnvThinking === 'low' ||
    rawEnvThinking === 'medium' ||
    rawEnvThinking === 'high'
      ? rawEnvThinking
      : 'low';

  const candidates: ModelCandidate[] = [
    {
      provider: 'gemini',
      model: tierModel,
      tier: effectiveDifficulty,
      supportsVision: true,
      thinkingLevel: effectiveDifficulty === 'easy' ? 'minimal' : thinkingLevel,
      maxOutputTokensOverride: effectiveDifficulty === 'easy' ? 1280 : 2048,
      ...(preEscalationReason ? { escalationFrom: 'easy' as const } : {}),
    },
  ];

  if (fallbackEnabled && fallbackModel && fallbackModel !== tierModel) {
    candidates.push({
      provider: 'gemini',
      model: fallbackModel,
      tier: effectiveDifficulty,
      supportsVision: true,
      thinkingLevel: 'low',
      maxOutputTokensOverride: 2048,
      escalationFrom: effectiveDifficulty,
    });
  }

  const filtered = dedupeCandidates(candidates).filter(
    (c) => isProviderPermittedByPolicy(c.provider, overrideConfig) && !isProviderCircuitOpen('gemini')
  );

  return {
    assessment,
    candidates: filtered,
    routingEnabled: false,
    ...(preEscalationReason ? { escalationReason: preEscalationReason } : {}),
  };
}

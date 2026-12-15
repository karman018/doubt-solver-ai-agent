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
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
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

export function isConfiguredApiKey(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== 'PASTE_NEW_KEY_HERE' &&
    !trimmed.startsWith('your-')
  );
}

/**
 * Deterministic <1ms heuristic difficulty classifier (zero extra LLM calls or cost).
 */
export function classifyQuestionDifficulty(input: ClassifyInput): DifficultyAssessment {
  const msg = (input.newMessage || '').trim();
  let score = 0;
  const reasons: string[] = [];

  // Follow-up confusion escalates immediately so a student who got stuck receives deeper reasoning
  if (CONFUSION_FOLLOWUP_RE.test(msg)) {
    score += 3;
    reasons.push('confusion_followup');
  }

  // Hard derivation / calculus / mechanism / exam terminology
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

  // Multi-part questions: "(i) ... (ii)", "(a) ... (b)", or multiple question marks
  const questionMarks = (msg.match(/\?/g) || []).length;
  if (/\([a-d1-3i]+\)/i.test(msg) || questionMarks >= 2) {
    score += 2;
    reasons.push('multi_part_question');
  }

  // Quantitative physics/chemistry/maths calculation signals
  const numericMatches = msg.match(/\d+(\.\d+)?/g) || [];
  if (NUMERICAL_OR_FORMULA_RE.test(msg) || numericMatches.length >= 3) {
    score += 1;
    reasons.push('numerical_or_formula');
  }

  // Uploaded question photo / diagram needs multimodal precision
  if (input.hasImage) {
    score += 2;
    reasons.push('image_multimodal');
  }

  // Pedagogical depth signals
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

  // Class 12 Mathematics / Physics with detailed/steps or long prompt nudges slightly harder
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
  const gemini = isConfiguredApiKey(process.env.GEMINI_API_KEY);
  const openai = isConfiguredApiKey(process.env.OPENAI_API_KEY);
  const customOpenAI =
    isConfiguredApiKey(process.env.CUSTOM_LLM_API_KEY) &&
    isConfiguredApiKey(process.env.CUSTOM_LLM_BASE_URL);
  return { gemini, openai, customOpenAI };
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

/**
 * Escalates borderline/ambiguous EASY questions to MEDIUM before calling a cheap model
 * so conceptual comparisons or subtle STEM nuances never receive a shallow answer.
 */
function shouldPreEscalateEasyToMedium(
  input: ClassifyInput,
  assessment: DifficultyAssessment
): string | undefined {
  if (assessment.difficulty !== 'easy') return undefined;
  const msg = (input.newMessage || '').trim();
  if (REASONING_COMPARISON_RE.test(msg)) {
    return 'conceptual_comparison_escalation';
  }
  if (input.explanationMode === 'detailed' && msg.length >= 65) {
    return 'detailed_mode_length_escalation';
  }
  if (input.classLevel === 12 && msg.length >= 95) {
    return 'class12_complexity_escalation';
  }
  return undefined;
}

/**
 * Selects primary + ordered fallback model candidates based on:
 * - Question difficulty tier (easy -> OpenAI GPT-6 Luna low effort, medium -> GPT, hard -> Claude/Hard)
 * - Low-confidence / ambiguity escalation guard
 * - Available configured API keys & policy allowlist (never silently routes easy answers back to Gemini)
 * - Image requirement (skips non-vision custom endpoints when hasImage is true)
 * - Explicit MODEL_ROUTING_ENABLED=false override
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
  const routingEnabled = (process.env.MODEL_ROUTING_ENABLED || 'true').toLowerCase() !== 'false';
  const preferredPrimary = (process.env.AI_PROVIDER || 'auto').toLowerCase();
  const blockGeminiFallback = true; // Gemini runtime completely removed

  const ownerFallback = null;

  const easyOpenAIModel =
    overrideConfig?.easyModel || process.env.OPENAI_MODEL_EASY || 'gpt-6-luna';
  const easyReasoningEffort =
    overrideConfig?.easyReasoningEffort ||
    (process.env.OPENAI_EASY_REASONING_EFFORT as 'none' | 'low' | 'medium' | undefined) ||
    'low';
  const easyMaxOutputTokens =
    overrideConfig?.easyMaxOutputTokens ??
    (Number(process.env.OPENAI_EASY_MAX_OUTPUT_TOKENS) || 1024);

  const openaiMedium = process.env.OPENAI_MODEL_MEDIUM || process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const openaiHard = process.env.OPENAI_MODEL_HARD || 'gpt-4o';

  const customBaseUrl = (process.env.CUSTOM_LLM_BASE_URL || '').toLowerCase();
  const inferredClaudeHardModel = customBaseUrl.includes('anthropic.com')
    ? 'claude-sonnet-4-20250514'
    : customBaseUrl.includes('openrouter.ai')
      ? 'anthropic/claude-sonnet-4'
      : '';
  const customEasy = process.env.CUSTOM_LLM_MODEL_EASY || process.env.CUSTOM_LLM_MODEL || '';
  const customMedium = process.env.CUSTOM_LLM_MODEL_MEDIUM || process.env.CUSTOM_LLM_MODEL || '';
  const customHard =
    process.env.CUSTOM_LLM_MODEL_HARD ||
    process.env.CUSTOM_LLM_MODEL ||
    inferredClaudeHardModel;
  const customSupportsVision = (process.env.CUSTOM_LLM_SUPPORTS_VISION || 'false').toLowerCase() === 'true';

  const candidates: ModelCandidate[] = [];

  const allowGeminiOnChat = false;

  if (!routingEnabled) {
    if (preferredPrimary === 'openai' && providers.openai) {
      candidates.push({
        provider: 'openai',
        model: assessment.difficulty === 'easy' ? easyOpenAIModel : openaiMedium,
        tier: assessment.difficulty,
        supportsVision: true,
        ...(assessment.difficulty === 'easy'
          ? { reasoningEffort: easyReasoningEffort, maxOutputTokensOverride: easyMaxOutputTokens }
          : {}),
      });
    } else if (preferredPrimary === 'custom_openai' && providers.customOpenAI && customMedium) {
      candidates.push({ provider: 'custom_openai', model: customMedium, tier: assessment.difficulty, supportsVision: customSupportsVision });
    } else if (assessment.difficulty === 'easy' && providers.openai) {
      candidates.push({
        provider: 'openai',
        model: easyOpenAIModel,
        tier: 'easy',
        supportsVision: true,
        reasoningEffort: easyReasoningEffort,
        maxOutputTokensOverride: easyMaxOutputTokens,
      });
    } else if (providers.openai) {
      candidates.push({ provider: 'openai', model: openaiMedium, tier: assessment.difficulty, supportsVision: true });
    } else if (providers.customOpenAI && (customMedium || customEasy || customHard)) {
      candidates.push({
        provider: 'custom_openai',
        model: customMedium || customEasy || customHard,
        tier: assessment.difficulty,
        supportsVision: customSupportsVision,
      });
    }
    return {
      assessment,
      candidates: dedupeCandidates(candidates).filter(
        (c) =>
          c.provider !== 'gemini' &&
          isProviderPermittedByPolicy(c.provider) &&
          !isProviderCircuitOpen(c.provider)
      ),
      routingEnabled: false,
    };
  }

  // Check low-confidence / borderline escalation BEFORE selecting easy model
  const preEscalationReason = shouldPreEscalateEasyToMedium(input, assessment);
  const effectiveDifficulty: QuestionDifficulty = preEscalationReason ? 'medium' : assessment.difficulty;

  // Route by effective difficulty across configured providers
  if (effectiveDifficulty === 'easy') {
    // EASY tier: Gemini replaced with OpenAI GPT-6 Luna (low reasoning effort + controlled outputs),
    // escalating upward to OpenAI Medium / Hard on retry without silent Gemini chat fallback.
    if (providers.openai) {
      candidates.push({
        provider: 'openai',
        model: easyOpenAIModel,
        tier: 'easy',
        supportsVision: true,
        reasoningEffort: easyReasoningEffort,
        maxOutputTokensOverride: easyMaxOutputTokens,
      });
      candidates.push({
        provider: 'openai',
        model: openaiMedium,
        tier: 'medium',
        supportsVision: true,
        escalationFrom: 'easy',
      });
    }
    if (providers.customOpenAI && (customEasy || customMedium || customHard)) {
      const targetCustom = customEasy || customMedium || customHard;
      candidates.push({
        provider: 'custom_openai',
        model: targetCustom,
        tier: customEasy ? 'easy' : 'medium',
        supportsVision: customSupportsVision,
        escalationFrom: 'easy',
      });
    }
    if (providers.openai && openaiHard !== openaiMedium) {
      candidates.push({
        provider: 'openai',
        model: openaiHard,
        tier: 'hard',
        supportsVision: true,
        escalationFrom: 'easy',
      });
    }
  } else if (effectiveDifficulty === 'medium') {
    if (providers.openai) {
      candidates.push({ provider: 'openai', model: openaiMedium, tier: 'medium', supportsVision: true });
    }
    if (providers.customOpenAI && customMedium) {
      candidates.push({ provider: 'custom_openai', model: customMedium, tier: 'medium', supportsVision: customSupportsVision });
    }
    if (providers.customOpenAI && customHard) {
      candidates.push({ provider: 'custom_openai', model: customHard, tier: 'hard', supportsVision: customSupportsVision, escalationFrom: 'medium' });
    }
    if (providers.openai && openaiHard !== openaiMedium) {
      candidates.push({ provider: 'openai', model: openaiHard, tier: 'hard', supportsVision: true, escalationFrom: 'medium' });
    }
  } else {
    // Hard doubts: preserve Claude (via custom_openai) & OpenAI hard tier selection first
    if (providers.customOpenAI && customHard && (!input.hasImage || customSupportsVision)) {
      candidates.push({ provider: 'custom_openai', model: customHard, tier: 'hard', supportsVision: customSupportsVision });
    }
    if (providers.openai) {
      candidates.push({ provider: 'openai', model: openaiHard, tier: 'hard', supportsVision: true });
    }
    if (providers.openai && openaiMedium !== openaiHard) {
      candidates.push({ provider: 'openai', model: openaiMedium, tier: 'medium', supportsVision: true });
    }
  }

  // Respect explicit AI_PROVIDER='openai' when only OpenAI should lead (except keep non-Gemini fallback intact)
  if (preferredPrimary === 'openai' && providers.openai && candidates[0]?.provider !== 'openai') {
    const firstOpenAI = candidates.findIndex((c) => c.provider === 'openai');
    if (firstOpenAI > 0) {
      const [picked] = candidates.splice(firstOpenAI, 1);
      candidates.unshift(picked);
    }
  }

  if (ownerFallback && allowGeminiOnChat) {
    // Gemini fallback permanently disabled in Gemini-free pilot runtime
  }

  const visionFiltered = input.hasImage
    ? candidates.filter((c) => c.supportsVision)
    : candidates;

  const baseCandidates = dedupeCandidates(visionFiltered.length > 0 ? visionFiltered : candidates);
  let policyFiltered = baseCandidates.filter(
    (c) =>
      c.provider !== 'gemini' &&
      isProviderPermittedByPolicy(c.provider) &&
      !isProviderCircuitOpen(c.provider)
  );

  let effectiveEscalation = preEscalationReason;
  if (overrideConfig?.disableHardEscalation) {
    const budgetCapped = policyFiltered.filter((c) => c.tier !== 'hard');
    if (budgetCapped.length > 0) {
      policyFiltered = budgetCapped;
      if (effectiveDifficulty === 'hard') {
        effectiveEscalation = 'hard_tier_disabled_by_owner';
      }
    } else if (providers.openai && isProviderPermittedByPolicy('openai', { pilotGeminiDisabled: overrideConfig?.pilotGeminiDisabled })) {
      policyFiltered = [
        {
          provider: 'openai',
          model: openaiMedium,
          tier: 'medium',
          supportsVision: true,
          escalationFrom: 'hard',
        },
      ];
      effectiveEscalation = 'hard_tier_disabled_by_owner';
    }
  }

  return {
    assessment,
    candidates: policyFiltered,
    routingEnabled: true,
    escalationReason: effectiveEscalation,
  };
}

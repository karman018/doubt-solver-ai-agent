export interface PilotSchoolTelemetry {
  schoolId: string;
  day: string;
  aiCallsAttempted: number;
  aiCallsSucceeded: number;
  aiCallsFailed: number;
  providerFailures: number;
  imageQuestionsCount: number;
  strictBlocksCount: number;
  approxPromptTokens: number;
  approxCompletionTokens: number;
  easyCount: number;
  mediumCount: number;
  hardCount: number;
  ocrAttemptsCount: number;
  ocrFailuresCount: number;
  totalLatencyMs: number;
  estimatedCostUsd: number;
}

const schoolTelemetryByDay = new Map<string, PilotSchoolTelemetry>();

function getUtcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function getOrCreateTodayRecord(schoolId: string): PilotSchoolTelemetry {
  const day = getUtcDay();
  const key = `${schoolId}:${day}`;
  const existing = schoolTelemetryByDay.get(key);
  if (existing) return existing;
  const fresh: PilotSchoolTelemetry = {
    schoolId,
    day,
    aiCallsAttempted: 0,
    aiCallsSucceeded: 0,
    aiCallsFailed: 0,
    providerFailures: 0,
    imageQuestionsCount: 0,
    strictBlocksCount: 0,
    approxPromptTokens: 0,
    approxCompletionTokens: 0,
    easyCount: 0,
    mediumCount: 0,
    hardCount: 0,
    ocrAttemptsCount: 0,
    ocrFailuresCount: 0,
    totalLatencyMs: 0,
    estimatedCostUsd: 0,
  };
  schoolTelemetryByDay.set(key, fresh);
  return fresh;
}

export function recordOcrAttemptTelemetry(params: {
  schoolId: string;
  succeeded: boolean;
}): void {
  const rec = getOrCreateTodayRecord(params.schoolId);
  rec.ocrAttemptsCount += 1;
  if (!params.succeeded) {
    rec.ocrFailuresCount += 1;
  }
}

export function recordAiCallTelemetry(params: {
  schoolId: string;
  succeeded: boolean;
  hasImage?: boolean;
  providerFailed?: boolean;
  strictBlocked?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  difficulty?: string;
  latencyMs?: number;
  estimatedCostUsd?: number;
}): void {
  const rec = getOrCreateTodayRecord(params.schoolId);
  rec.aiCallsAttempted += 1;
  if (params.hasImage) rec.imageQuestionsCount += 1;
  if (params.strictBlocked) rec.strictBlocksCount += 1;
  if (params.difficulty === 'easy') rec.easyCount += 1;
  else if (params.difficulty === 'medium') rec.mediumCount += 1;
  else if (params.difficulty === 'hard') rec.hardCount += 1;
  if (typeof params.latencyMs === 'number' && params.latencyMs > 0) {
    rec.totalLatencyMs += Math.round(params.latencyMs);
  }
  if (typeof params.estimatedCostUsd === 'number' && params.estimatedCostUsd > 0) {
    rec.estimatedCostUsd = Number((rec.estimatedCostUsd + params.estimatedCostUsd).toFixed(6));
  }

  if (params.succeeded) {
    rec.aiCallsSucceeded += 1;
    rec.approxPromptTokens += Math.max(0, params.promptTokens || 0);
    rec.approxCompletionTokens += Math.max(0, params.completionTokens || 0);
  } else {
    rec.aiCallsFailed += 1;
    if (params.providerFailed) rec.providerFailures += 1;
  }

  if (process.env.NODE_ENV !== 'test') {
    console.info(
      `[AI_CALL] school=${params.schoolId} ok=${params.succeeded} diff=${params.difficulty || 'unknown'} img=${Boolean(params.hasImage)} strictBlock=${Boolean(params.strictBlocked)} tokens=${(params.promptTokens || 0) + (params.completionTokens || 0)} estUsd=${params.estimatedCostUsd ?? 0}`
    );
  }
}

export function getPilotSchoolTelemetry(schoolId: string): PilotSchoolTelemetry & {
  averageLatencyMs: number;
  aiFailureRatePct: number;
  ocrFailureRatePct: number;
} {
  const rec = getOrCreateTodayRecord(schoolId);
  const completedCount = rec.aiCallsSucceeded + rec.aiCallsFailed;
  const averageLatencyMs =
    completedCount > 0 ? Math.round(rec.totalLatencyMs / completedCount) : 0;
  const aiFailureRatePct =
    rec.aiCallsAttempted > 0
      ? Number(((rec.aiCallsFailed / rec.aiCallsAttempted) * 100).toFixed(1))
      : 0;
  const ocrFailureRatePct =
    rec.ocrAttemptsCount > 0
      ? Number(((rec.ocrFailuresCount / rec.ocrAttemptsCount) * 100).toFixed(1))
      : 0;
  return {
    ...rec,
    averageLatencyMs,
    aiFailureRatePct,
    ocrFailureRatePct,
  };
}

export interface PerStudentTelemetryRow {
  studentId: string;
  fullName: string;
  questions: number;
  tokens: number;
  estimatedCostUsd: number;
}

export interface PilotTelemetryUsageSample {
  studentId?: string | null;
  studentName?: string | null;
  promptTokens: number;
  completionTokens: number;
  createdAt: string;
  difficulty?: string | null;
  estimatedCostUsd?: number | null;
  latencyMs?: number | null;
  usedOcr?: boolean | null;
  status?: string | null;
}

export interface AdminPilotTelemetryOverview {
  todayQuestionsCount: number;
  todayImagesCount: number;
  aiCallsAttempted: number;
  aiCallsSucceeded: number;
  aiCallsFailed: number;
  providerFailures: number;
  strictBlocksCount: number;
  dailyQuestionQuotaPerStudent: number;
  dailyImageQuotaPerStudent: number;
  dailyTokenQuotaPerStudent: number;
  activeStudentsToday: number;
  easyCount: number;
  mediumCount: number;
  hardCount: number;
  todayEstimatedCostUsd: number;
  totalEstimatedCostUsd: number;
  remainingSchoolTokens: number;
  remainingPlatformUsdBudget: number;
  aiFailureRatePct: number;
  ocrAttemptsCount: number;
  ocrFailuresCount: number;
  ocrFailureRatePct: number;
  averageLatencyMs: number;
  perStudentUsage: PerStudentTelemetryRow[];
}

export function buildAdminPilotTelemetry(params: {
  schoolId: string;
  todayQuestionsCount: number;
  todayImagesCount: number;
  usageRows: PilotTelemetryUsageSample[];
  globalDailyUsdBudget?: number;
  dailyQuestionQuotaPerStudent?: number;
  dailyImageQuotaPerStudent?: number;
  dailyTokenQuotaPerStudent?: number;
}): AdminPilotTelemetryOverview {
  const schoolTelemetry = getPilotSchoolTelemetry(params.schoolId);
  const todayDay = getUtcDay();
  const dailySchoolQuota = Number(process.env.DAILY_SCHOOL_TOKEN_QUOTA) || 500_000;
  const globalUsdCap =
    typeof params.globalDailyUsdBudget === 'number' && params.globalDailyUsdBudget > 0
      ? params.globalDailyUsdBudget
      : 5.0;

  let todayTokens = 0;
  let todayCost = 0;
  let totalCost = 0;
  let dbEasy = 0;
  let dbMedium = 0;
  let dbHard = 0;
  let dbLatencySum = 0;
  let dbLatencyCount = 0;
  let dbErrors = 0;
  let dbTotal = 0;
  const activeStudents = new Set<string>();
  const byStudent = new Map<string, PerStudentTelemetryRow>();

  for (const row of params.usageRows) {
    const tokens = Math.max(0, Number(row.promptTokens || 0) + Number(row.completionTokens || 0));
    const cost = Math.max(0, Number(row.estimatedCostUsd || 0));
    const isToday = String(row.createdAt || '').slice(0, 10) >= todayDay;

    totalCost += cost;
    dbTotal += 1;
    if (row.status === 'error' || row.status === 'failed') dbErrors += 1;
    if (row.difficulty === 'easy') dbEasy += 1;
    else if (row.difficulty === 'medium') dbMedium += 1;
    else if (row.difficulty === 'hard') dbHard += 1;

    if (typeof row.latencyMs === 'number' && row.latencyMs > 0) {
      dbLatencySum += row.latencyMs;
      dbLatencyCount += 1;
    }

    if (isToday) {
      todayTokens += tokens;
      todayCost += cost;
      if (row.studentId) activeStudents.add(row.studentId);
    }

    if (row.studentId) {
      const existing = byStudent.get(row.studentId) || {
        studentId: row.studentId,
        fullName: row.studentName || 'Student',
        questions: 0,
        tokens: 0,
        estimatedCostUsd: 0,
      };
      existing.questions += 1;
      existing.tokens += tokens;
      existing.estimatedCostUsd = Number((existing.estimatedCostUsd + cost).toFixed(6));
      if (row.studentName && existing.fullName === 'Student') {
        existing.fullName = row.studentName;
      }
      byStudent.set(row.studentId, existing);
    }
  }

  const easyCount = Math.max(dbEasy, schoolTelemetry.easyCount);
  const mediumCount = Math.max(dbMedium, schoolTelemetry.mediumCount);
  const hardCount = Math.max(dbHard, schoolTelemetry.hardCount);
  const effectiveTodayCost = Math.max(todayCost, schoolTelemetry.estimatedCostUsd);
  const totalEstimatedCostUsd = Number(Math.max(totalCost, schoolTelemetry.estimatedCostUsd).toFixed(6));
  const aiFailureRatePct =
    schoolTelemetry.aiCallsAttempted > 0
      ? schoolTelemetry.aiFailureRatePct
      : dbTotal > 0
        ? Number(((dbErrors / dbTotal) * 100).toFixed(1))
        : 0;
  const averageLatencyMs =
    schoolTelemetry.averageLatencyMs > 0
      ? schoolTelemetry.averageLatencyMs
      : dbLatencyCount > 0
        ? Math.round(dbLatencySum / dbLatencyCount)
        : 0;

  const perStudentUsage = Array.from(byStudent.values())
    .sort((a, b) => b.tokens - a.tokens || b.questions - a.questions)
    .slice(0, 25);

  return {
    todayQuestionsCount: params.todayQuestionsCount,
    todayImagesCount: params.todayImagesCount,
    aiCallsAttempted: schoolTelemetry.aiCallsAttempted,
    aiCallsSucceeded: schoolTelemetry.aiCallsSucceeded,
    aiCallsFailed: schoolTelemetry.aiCallsFailed,
    providerFailures: schoolTelemetry.providerFailures,
    strictBlocksCount: schoolTelemetry.strictBlocksCount,
    dailyQuestionQuotaPerStudent:
      params.dailyQuestionQuotaPerStudent ?? (Number(process.env.MAX_STUDENT_DAILY_QUESTIONS) || 60),
    dailyImageQuotaPerStudent:
      params.dailyImageQuotaPerStudent ?? (Number(process.env.MAX_STUDENT_DAILY_IMAGES) || 25),
    dailyTokenQuotaPerStudent:
      params.dailyTokenQuotaPerStudent ?? (Number(process.env.DAILY_STUDENT_TOKEN_QUOTA) || 50_000),
    activeStudentsToday: activeStudents.size,
    easyCount,
    mediumCount,
    hardCount,
    todayEstimatedCostUsd: Number(effectiveTodayCost.toFixed(6)),
    totalEstimatedCostUsd,
    remainingSchoolTokens: Math.max(0, dailySchoolQuota - todayTokens),
    remainingPlatformUsdBudget: Number(Math.max(0, globalUsdCap - effectiveTodayCost).toFixed(6)),
    aiFailureRatePct,
    ocrAttemptsCount: schoolTelemetry.ocrAttemptsCount,
    ocrFailuresCount: schoolTelemetry.ocrFailuresCount,
    ocrFailureRatePct: schoolTelemetry.ocrFailureRatePct,
    averageLatencyMs,
    perStudentUsage,
  };
}

export function resetPilotTelemetryForTests(): void {
  schoolTelemetryByDay.clear();
}

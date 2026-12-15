import { v4 as uuidv4 } from 'uuid';
import { isDemoMode, supabase } from '../db/client';
import { demoStore } from '../demo/data';
import { getPlatformAiSettings } from './platform-config.service';
import { getSchoolOperationalState } from './role-permissions.util';

export interface BudgetReservationHandle {
  allowed: boolean;
  requestId: string;
  scope?:
    | 'school'
    | 'student'
    | 'student_monthly'
    | 'student_questions'
    | 'student_images'
    | 'student_budget'
    | 'student_monthly_budget'
    | 'student_concurrency'
    | 'platform_budget'
    | 'budget_unavailable';
  reservedTokens: number;
  reservedUsd: number;
  used: number;
  quota: number;
  error?: string;
}

const DEFAULT_RESERVE_TOKENS = 1200;
const DEFAULT_WORST_CASE_RESERVE_USD = 0.01;
const STALE_RESERVATION_MS = 10 * 60 * 1000;

export function estimateWorstCaseTurnCostUsd(disableHardEscalation = false): number {
  const rawEnv = Number(process.env.AI_TURN_RESERVE_USD);
  if (Number.isFinite(rawEnv) && rawEnv > 0) return Number(rawEnv.toFixed(6));
  return disableHardEscalation ? 0.004 : DEFAULT_WORST_CASE_RESERVE_USD;
}

function getUtcDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function getUtcMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

function expireStaleDemoReservations(): void {
  const cutoff = Date.now() - STALE_RESERVATION_MS;
  for (const r of demoStore.budgetReservations) {
    if (r.status === 'reserved' && Date.parse(r.createdAt) < cutoff) {
      r.status = 'released';
      r.updatedAt = new Date().toISOString();
    }
  }
}

export async function identifyAndReserveBudget(params: {
  schoolId: string;
  studentId: string;
  hasImageUpload: boolean;
  requestId?: string;
  reserveTokens?: number;
}): Promise<BudgetReservationHandle> {
  const requestId = params.requestId || uuidv4();
  const [platformSettings, schoolState] = await Promise.all([
    getPlatformAiSettings(),
    getSchoolOperationalState(params.schoolId),
  ]);

  const reserveTokens = params.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
  const reserveUsd = estimateWorstCaseTurnCostUsd(
    Boolean(platformSettings.disableHardEscalation)
  );

  const envSchoolQuota = Number(process.env.DAILY_SCHOOL_TOKEN_QUOTA) || 500_000;
  const studentDailyQuota = Math.min(
    Number(process.env.DAILY_STUDENT_TOKEN_QUOTA) || 50_000,
    platformSettings.globalDailyStudentTokenCeiling
  );
  const studentMonthlyQuota =
    Number(process.env.MONTHLY_STUDENT_TOKEN_QUOTA) || studentDailyQuota * 20;
  const studentDailyUsdCap = Number(process.env.DAILY_STUDENT_USD_BUDGET) || 0.5;
  const studentMonthlyUsdCap = Number(process.env.MONTHLY_STUDENT_USD_BUDGET) || 5.0;
  const globalDailyUsdCap = platformSettings.globalDailyUsdBudget ?? 5.0;
  const maxStudentConcurrent = Number(process.env.MAX_STUDENT_CONCURRENT_AI) || 2;

  const maxDailyStudentQuestions = process.env.MAX_STUDENT_DAILY_QUESTIONS
    ? Number(process.env.MAX_STUDENT_DAILY_QUESTIONS) || 60
    : Math.min(
        schoolState?.maxStudentDailyQuestions ?? 60,
        platformSettings.globalDailyStudentQuestionCeiling
      );
  const maxDailyStudentImages = process.env.MAX_STUDENT_DAILY_IMAGES
    ? Number(process.env.MAX_STUDENT_DAILY_IMAGES) || 25
    : Math.min(
        schoolState?.maxStudentDailyImages ?? 25,
        platformSettings.globalDailyStudentImageCeiling
      );

  const startOfUtcDay = new Date();
  startOfUtcDay.setUTCHours(0, 0, 0, 0);
  const startDayIso = startOfUtcDay.toISOString();
  const startOfMonth = new Date(Date.UTC(startOfUtcDay.getUTCFullYear(), startOfUtcDay.getUTCMonth(), 1));
  const startMonthIso = startOfMonth.toISOString();
  const todayKey = getUtcDayKey();
  const monthKey = getUtcMonthKey();

  if (isDemoMode) {
    expireStaleDemoReservations();
    const schoolObj =
      demoStore.schools.find((s) => s.id === params.schoolId) || demoStore.schoolSettings;
    const rawSchoolQuota = schoolObj.dailyQuotaTokens || envSchoolQuota;
    const schoolOwnerCap =
      schoolObj.maxDailyQuotaTokens ?? platformSettings.globalDailySchoolTokenCeiling;
    const schoolQuota = Math.min(
      rawSchoolQuota,
      schoolOwnerCap,
      platformSettings.globalDailySchoolTokenCeiling
    );

    const activeStudentConcurrent = demoStore.budgetReservations.filter(
      (r) => r.studentId === params.studentId && r.status === 'reserved'
    ).length;
    if (activeStudentConcurrent >= maxStudentConcurrent) {
      return {
        allowed: false,
        requestId,
        scope: 'student_concurrency',
        reservedTokens: 0,
        reservedUsd: 0,
        used: activeStudentConcurrent,
        quota: maxStudentConcurrent,
        error:
          'Too many simultaneous AI requests for this account. Please wait for your current answer to finish.',
      };
    }

    const schoolUsedTokens = demoStore.tokenUsage
      .filter((t) => t.schoolId === params.schoolId && t.createdAt >= startDayIso)
      .reduce((acc, t) => acc + t.promptTokens + t.completionTokens, 0);
    const schoolReservedTokens = demoStore.budgetReservations
      .filter(
        (r) =>
          r.schoolId === params.schoolId &&
          r.dayKey === todayKey &&
          r.status === 'reserved'
      )
      .reduce((acc, r) => acc + r.reservedTokens, 0);

    if (schoolUsedTokens + schoolReservedTokens >= schoolQuota) {
      return {
        allowed: false,
        requestId,
        scope: 'school',
        reservedTokens: 0,
        reservedUsd: 0,
        used: schoolUsedTokens,
        quota: schoolQuota,
        error: 'Daily school AI token quota reached. Please ask your school administrator.',
      };
    }

    const studentMonthUsage = demoStore.tokenUsage.filter(
      (t) => t.studentId === params.studentId && t.createdAt >= startMonthIso
    );
    const studentDayUsage = studentMonthUsage.filter((t) => t.createdAt >= startDayIso);
    const studentDayTokens = studentDayUsage.reduce(
      (acc, t) => acc + t.promptTokens + t.completionTokens,
      0
    );
    const studentMonthTokens = studentMonthUsage.reduce(
      (acc, t) => acc + t.promptTokens + t.completionTokens,
      0
    );
    const studentReservedTokens = demoStore.budgetReservations
      .filter(
        (r) =>
          r.studentId === params.studentId &&
          r.dayKey === todayKey &&
          r.status === 'reserved'
      )
      .reduce((acc, r) => acc + r.reservedTokens, 0);

    if (studentDayTokens + studentReservedTokens >= studentDailyQuota) {
      return {
        allowed: false,
        requestId,
        scope: 'student',
        reservedTokens: 0,
        reservedUsd: 0,
        used: studentDayTokens,
        quota: studentDailyQuota,
        error: 'Daily student AI fair-use limit reached for today. Please resume tomorrow.',
      };
    }

    if (studentMonthlyQuota > 0 && studentMonthTokens + studentReservedTokens >= studentMonthlyQuota) {
      return {
        allowed: false,
        requestId,
        scope: 'student_monthly',
        reservedTokens: 0,
        reservedUsd: 0,
        used: studentMonthTokens,
        quota: studentMonthlyQuota,
        error: 'Monthly student AI token quota reached. Please contact your school administrator.',
      };
    }

    if (studentDayUsage.length + activeStudentConcurrent >= maxDailyStudentQuestions) {
      return {
        allowed: false,
        requestId,
        scope: 'student_questions',
        reservedTokens: 0,
        reservedUsd: 0,
        used: studentDayUsage.length,
        quota: maxDailyStudentQuestions,
        error: `Daily student question fair-use limit (${maxDailyStudentQuestions}) reached for today. Please resume tomorrow.`,
      };
    }

    if (params.hasImageUpload) {
      let todayImages = 0;
      for (const att of demoStore.attachments.values()) {
        if (att.studentId === params.studentId && att.createdAt >= startDayIso) todayImages += 1;
      }
      if (todayImages >= maxDailyStudentImages) {
        return {
          allowed: false,
          requestId,
          scope: 'student_images',
          reservedTokens: 0,
          reservedUsd: 0,
          used: todayImages,
          quota: maxDailyStudentImages,
          error: `Daily student image upload limit (${maxDailyStudentImages}) reached.`,
        };
      }
    }

    const studentDayUsd = studentDayUsage.reduce((acc, t) => acc + (t.estimatedCostUsd || 0), 0);
    const studentMonthUsd = studentMonthUsage.reduce((acc, t) => acc + (t.estimatedCostUsd || 0), 0);
    const studentReservedUsd = demoStore.budgetReservations
      .filter(
        (r) =>
          r.studentId === params.studentId &&
          r.dayKey === todayKey &&
          r.status === 'reserved'
      )
      .reduce((acc, r) => acc + r.reservedUsd, 0);

    if (studentDailyUsdCap > 0 && studentDayUsd + studentReservedUsd >= studentDailyUsdCap) {
      return {
        allowed: false,
        requestId,
        scope: 'student_budget',
        reservedTokens: 0,
        reservedUsd: 0,
        used: studentDayUsd,
        quota: studentDailyUsdCap,
        error: 'Daily student AI cost guardrail reached.',
      };
    }

    if (studentMonthlyUsdCap > 0 && studentMonthUsd + studentReservedUsd >= studentMonthlyUsdCap) {
      return {
        allowed: false,
        requestId,
        scope: 'student_monthly_budget',
        reservedTokens: 0,
        reservedUsd: 0,
        used: studentMonthUsd,
        quota: studentMonthlyUsdCap,
        error: 'Monthly student AI cost guardrail reached.',
      };
    }

    if (globalDailyUsdCap > 0) {
      const globalDayUsd = demoStore.tokenUsage
        .filter((t) => t.createdAt >= startDayIso)
        .reduce((acc, t) => acc + (t.estimatedCostUsd || 0), 0);
      const globalReservedUsd = demoStore.budgetReservations
        .filter((r) => r.dayKey === todayKey && r.status === 'reserved')
        .reduce((acc, r) => acc + r.reservedUsd, 0);
      if (globalDayUsd + globalReservedUsd >= globalDailyUsdCap) {
        return {
          allowed: false,
          requestId,
          scope: 'platform_budget',
          reservedTokens: 0,
          reservedUsd: 0,
          used: globalDayUsd,
          quota: globalDailyUsdCap,
          error:
            'Daily platform AI spending budget ceiling reached. Please ask the platform owner before continuing.',
        };
      }
    }

    const nowIso = new Date().toISOString();
    demoStore.budgetReservations.push({
      id: uuidv4(),
      schoolId: params.schoolId,
      studentId: params.studentId,
      requestId,
      dayKey: todayKey,
      monthKey,
      reservedTokens: reserveTokens,
      reservedUsd: reserveUsd,
      status: 'reserved',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    return {
      allowed: true,
      requestId,
      reservedTokens: reserveTokens,
      reservedUsd: reserveUsd,
      used: schoolUsedTokens,
      quota: schoolQuota,
    };
  }

  // Live Supabase PostgreSQL atomic budget enforcement
  try {
    if (params.hasImageUpload) {
      const { count: imgCount, error: imgErr } = await supabase!
        .from('message_attachments')
        .select('id', { count: 'exact', head: true })
        .eq('student_id', params.studentId)
        .gte('created_at', startDayIso);
      if (imgErr) throw imgErr;
      if ((imgCount || 0) >= maxDailyStudentImages) {
        return {
          allowed: false,
          requestId,
          scope: 'student_images',
          reservedTokens: 0,
          reservedUsd: 0,
          used: imgCount || 0,
          quota: maxDailyStudentImages,
          error: `Daily student image upload limit (${maxDailyStudentImages}) reached.`,
        };
      }
    }

    const { data: schoolRow, error: schoolErr } = await supabase!
      .from('schools')
      .select('daily_quota_tokens')
      .eq('id', params.schoolId)
      .maybeSingle();
    if (schoolErr) throw schoolErr;

    const configuredSchoolQuota = Math.min(
      typeof (schoolRow as { daily_quota_tokens?: number } | null)?.daily_quota_tokens === 'number'
        ? (schoolRow as { daily_quota_tokens: number }).daily_quota_tokens
        : envSchoolQuota,
      schoolState?.maxDailyQuotaTokens ?? platformSettings.globalDailySchoolTokenCeiling,
      platformSettings.globalDailySchoolTokenCeiling
    );

    const { data: rpcData, error: rpcErr } = await supabase!.rpc('reserve_ai_budget', {
      p_school_id: params.schoolId,
      p_student_id: params.studentId,
      p_request_id: requestId,
      p_reserve_tokens: reserveTokens,
      p_reserve_usd: reserveUsd,
      p_school_daily_token_quota: configuredSchoolQuota,
      p_student_daily_token_quota: studentDailyQuota,
      p_student_monthly_token_quota: studentMonthlyQuota,
      p_student_daily_question_quota: maxDailyStudentQuestions,
      p_student_daily_usd_cap: studentDailyUsdCap,
      p_student_monthly_usd_cap: studentMonthlyUsdCap,
      p_global_daily_usd_cap: globalDailyUsdCap,
      p_max_student_concurrent: maxStudentConcurrent,
    });

    if (rpcErr) {
      const strictLedger = (process.env.STRICT_COMMERCIAL_BUDGET_LEDGER || '').toLowerCase() === 'true';
      if (!strictLedger) {
        // Simplified academic quota check when commercial reservation RPC (Migration 014) is not applied
        const { count: qToday } = await supabase!
          .from('token_usage')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', params.studentId)
          .gte('created_at', startDayIso);
        if ((qToday || 0) >= maxDailyStudentQuestions) {
          return {
            allowed: false,
            requestId,
            scope: 'student_questions',
            reservedTokens: 0,
            reservedUsd: 0,
            used: qToday || 0,
            quota: maxDailyStudentQuestions,
            error: `Daily question limit reached (${maxDailyStudentQuestions}/day). Please resume tomorrow.`,
          };
        }
        return {
          allowed: true,
          requestId,
          reservedTokens: reserveTokens,
          reservedUsd: reserveUsd,
          used: qToday || 0,
          quota: maxDailyStudentQuestions,
        };
      }
      // Fail closed only when strict commercial ledger mode is explicitly enabled
      return {
        allowed: false,
        requestId,
        scope: 'budget_unavailable',
        reservedTokens: 0,
        reservedUsd: 0,
        used: 0,
        quota: 0,
        error:
          'Budget enforcement is temporarily unavailable (apply Migration 014 or verify database health). Request blocked cleanly to prevent untracked AI spending.',
      };
    }

    const parsed = (rpcData || {}) as {
      allowed?: boolean;
      scope?: BudgetReservationHandle['scope'];
      error?: string;
    };
    if (!parsed.allowed) {
      return {
        allowed: false,
        requestId,
        scope: parsed.scope || 'school',
        reservedTokens: 0,
        reservedUsd: 0,
        used: 0,
        quota: configuredSchoolQuota,
        error: parsed.error || 'AI usage or spending limit reached.',
      };
    }

    return {
      allowed: true,
      requestId,
      reservedTokens: reserveTokens,
      reservedUsd: reserveUsd,
      used: 0,
      quota: configuredSchoolQuota,
    };
  } catch (err) {
    console.error('[Budget ledger fail-closed]', err instanceof Error ? err.message : 'DB failure');
    return {
      allowed: false,
      requestId,
      scope: 'budget_unavailable',
      reservedTokens: 0,
      reservedUsd: 0,
      used: 0,
      quota: 0,
      error: 'Budget enforcement service is temporarily unavailable. Please try again shortly.',
    };
  }
}

export async function reconcileBudgetReservation(params: {
  requestId: string;
  status: 'reconciled' | 'released' | 'failed';
  actualTokens?: number;
  actualUsd?: number;
}): Promise<void> {
  if (!params.requestId) return;

  if (isDemoMode) {
    const rec = demoStore.budgetReservations.find((r) => r.requestId === params.requestId);
    if (rec && rec.status === 'reserved') {
      rec.status = params.status;
      if (typeof params.actualTokens === 'number') rec.actualTokens = params.actualTokens;
      if (typeof params.actualUsd === 'number') rec.actualUsd = params.actualUsd;
      rec.updatedAt = new Date().toISOString();
    }
    return;
  }

  try {
    await supabase!.rpc('reconcile_ai_budget', {
      p_request_id: params.requestId,
      p_status: params.status,
      p_actual_tokens: params.actualTokens ?? null,
      p_actual_usd: params.actualUsd ?? null,
    });
  } catch (err) {
    console.warn(
      '[Budget reconcile warning]',
      err instanceof Error ? err.message : 'Reconciliation deferred'
    );
  }
}

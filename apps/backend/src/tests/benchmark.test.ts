import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { getChaptersForSubject } from '@doubtsolver/shared';
import { BENCHMARK_QUESTIONS } from '../benchmarks/questions';
import { getDiagramFixtureForQuestion } from '../benchmarks/fixtures';
import {
  evaluateFormulaAndNumerical,
  evaluateGujaratiQuality,
  runBenchmarkSuite,
} from '../benchmarks/runner';

describe('Phase 14 Educational Quality Benchmark Dataset, Fixtures & Evaluators', () => {
  it('contains 200 structured questions: 50 per subject (25 Class 11 + 25 Class 12) mapped to valid GSEB chapters and all pending teacher review', () => {
    expect(BENCHMARK_QUESTIONS).toHaveLength(200);

    const uniqueIds = new Set(BENCHMARK_QUESTIONS.map((q) => q.id));
    expect(uniqueIds.size).toBe(200);

    for (const subject of ['Physics', 'Chemistry', 'Mathematics', 'Biology'] as const) {
      const subQuestions = BENCHMARK_QUESTIONS.filter((q) => q.subjectName === subject);
      expect(subQuestions).toHaveLength(50);
      expect(subQuestions.filter((q) => q.classLevel === 11)).toHaveLength(25);
      expect(subQuestions.filter((q) => q.classLevel === 12)).toHaveLength(25);
    }

    for (const q of BENCHMARK_QUESTIONS) {
      expect(q.reviewStatus).toBe('pending_teacher_review');
      expect(q.expectedConcepts.length).toBeGreaterThanOrEqual(2);
      const validChapters = getChaptersForSubject(q.subjectName, q.classLevel);
      expect(validChapters).toContain(q.chapterName);
      if (q.hasDiagramPrompt) {
        const pngDataUrl = getDiagramFixtureForQuestion(q.id);
        expect(pngDataUrl).toMatch(/^data:image\/png;base64,/);
      }
    }
  });

  it('scores numerical/formula correctness and Gujarati explanation quality separately from offline pipeline routing', async () => {
    const outPath = path.join(os.tmpdir(), `doubtsolver-benchmark-${Date.now()}.json`);
    const report = await runBenchmarkSuite({ outputPath: outPath });

    expect(report.mode).toBe('offline_pipeline');
    expect(report.totalQuestions).toBe(200);
    expect(report.evaluatedCount).toBe(200);
    expect(report.pipelinePassedCount).toBe(200);
    expect(report.pipelinePassRate).toBe(100);
    // Must NEVER claim 200/200 scientific answer accuracy in offline pipeline mode
    expect(report.answerQualityEvaluatedCount).toBe(0);
    expect(report.answerQualityPassRate).toBeNull();
    expect(report.evaluationDisclaimer).toContain('NOT scientific correctness');
    expect(report.diagramFixturesCount).toBeGreaterThanOrEqual(20);
    expect(report.teacherApprovalSummary.pendingTeacherReview).toBe(200);
    expect(report.teacherApprovalSummary.teacherApproved).toBe(0);
    expect(fs.existsSync(outPath)).toBe(true);
    fs.unlinkSync(outPath);

    // Formula/unit evaluator check
    const phyQ = BENCHMARK_QUESTIONS.find((q) => q.id === 'PHY-11-04')!;
    const goodFormula = evaluateFormulaAndNumerical(
      'Maximum height reached is 20 m and total time of flight is 4 s with initial speed 20 m/s.',
      phyQ
    );
    expect(goodFormula.score).toBe(1);

    const wrongFormula = evaluateFormulaAndNumerical('The ball stops.', phyQ);
    expect(wrongFormula.score).toBe(0);

    // Gujarati quality evaluator check
    const goodGuj = evaluateGujaratiQuality(
      'ન્યુટનનો ગતિનો બીજો નિયમ જણાવે છે કે પદાર્થના વેગમાનમાં થતા ફેરફારનો દર તેના પર લાગતા બળના સમપ્રમાણમાં હોય છે અને તે બળની દિશામાં હોય છે.',
      'gujarati'
    );
    expect(goodGuj.score).toBe(1);
    expect(goodGuj.hasNaturalConnectors).toBe(true);

    // Candidate answers mode scores real content accuracy separately
    const candidateReport = await runBenchmarkSuite({
      sampleLimit: 2,
      candidateAnswers: {
        'PHY-11-01': {
          content:
            'Accuracy refers to closeness to the true value, whereas precision indicates repeatability and instrument resolution across multiple measurements.',
        },
      },
    });
    expect(candidateReport.mode).toBe('candidate_answers');
    expect(candidateReport.answerQualityEvaluatedCount).toBe(1);
    expect(candidateReport.answerQualityPassedCount).toBe(1);
    expect(candidateReport.answerQualityPassRate).toBe(100);
  });
});

import baremData from "../../JLPT-barem.json";
import type {
  ExamSectionId,
  MondaiType,
  TestQuestion,
} from "@/lib/test-center-store";

/**
 * Pure server+client helper to classify a JLPT question into one of the 3 official exam sections.
 * Lives outside `"use client"` modules so API route handlers can call it safely on the server.
 */
export function inferQuestionSection(
  q: Pick<TestQuestion, "section" | "type" | "mondaiLabel" | "grammarPoint">
): ExamSectionId {
  if (q.section === "goi" || q.section === "bunpou_dokkai" || q.section === "choukai") {
    return q.section;
  }
  if (q.type === "choukai") return "choukai";
  if (q.type === "dokkai" || q.type === "star") return "bunpou_dokkai";
  const text = `${q.mondaiLabel || ""} ${q.grammarPoint || ""}`.toLowerCase();
  if (/(聴解|choukai|chokai|nghe hiểu|listening)/i.test(text)) return "choukai";
  if (/(文法|読解|bunpou|dokkai|ngữ pháp|đọc hiểu|grammar|reading|dấu sao|並べ替え)/i.test(text)) {
    return "bunpou_dokkai";
  }
  return "goi";
}

export type JLPTSkill = "vocabulary" | "grammar" | "reading" | "listening";
export type JLPTLevelKey = "N5" | "N4" | "N3" | "N2" | "N1";

export type MondaiScoreBreakdown = {
  mondaiLabel: string;
  correctCount: number;
  totalCount: number;
  earnedRaw: number;
  totalRaw: number;
};

export type SectionScoreResult = {
  sectionId: ExamSectionId;
  scaledScore: number; // 0..60
  maxScaled: number; // 60
  sectionalPassMark: number; // 19
  passedSection: boolean;
  earnedRaw: number;
  totalRaw: number;
  correctCount: number;
  totalQuestions: number;
  durationSeconds: number;
  submittedAt: string;
  mondaiBreakdown: MondaiScoreBreakdown[];
};

type MondaiConfig = {
  mondai: number;
  type: string;
  typical_questions: number;
  points_per_question: number;
};

type ScoringSection = {
  section_id: string;
  name: string;
  max_score: number;
  sectional_pass_mark: number;
  skills: Partial<Record<JLPTSkill, MondaiConfig[]>>;
};

type LevelConfig = {
  total_max: number;
  pass_mark: number;
  scoring_sections: ScoringSection[];
};

const LEVELS = baremData.levels as Record<JLPTLevelKey, LevelConfig>;

/**
 * Formats a compact, accurate JLPT barem reference table for Gemini's System Prompt.
 * If `levelHint` is a valid N5–N1 key, prioritizes that level's table to keep the prompt crisp.
 */
export function formatBaremForPrompt(levelHint?: string): string {
  const normalized = (levelHint || "").toUpperCase() as JLPTLevelKey;
  const targetLevels: JLPTLevelKey[] =
    normalized in LEVELS ? [normalized] : ["N5", "N4", "N3", "N2", "N1"];

  const lines: string[] = [];
  for (const lvl of targetLevels) {
    const cfg = LEVELS[lvl];
    lines.push(`Level ${lvl} (total_max=${cfg.total_max}, pass_mark=${cfg.pass_mark}):`);
    for (const sec of cfg.scoring_sections) {
      for (const [skill, mondais] of Object.entries(sec.skills) as [JLPTSkill, MondaiConfig[]][]) {
        const items = mondais
          .map((m) => `Mondai ${m.mondai} (${m.type}) = ${m.points_per_question}pt`)
          .join("; ");
        lines.push(`  - ${skill}: ${items}`);
      }
    }
  }
  return lines.join("\n");
}

/**
 * Deterministically resolves raw points for a question using JLPT-barem.json.
 * Falls back to mini-test defaults if not matching a standard JLPT Mondai:
 *   - Vocabulary / Grammar = 1
 *   - Short Reading = 2, Medium/Long Reading = 3
 *   - Listening = 2
 */
export function resolveQuestionPoints(params: {
  level?: string;
  skill?: string;
  mondaiNumber?: number;
  qType: MondaiType;
  passageText?: string;
  aiPoints?: number;
}): number {
  const lvl = (params.level || "").toUpperCase() as JLPTLevelKey;
  const skill = (params.skill || "").toLowerCase() as JLPTSkill;
  const mondaiNum = typeof params.mondaiNumber === "number" ? Math.floor(params.mondaiNumber) : NaN;

  // 1. Exact lookup from JLPT-barem.json when (level, skill, mondaiNumber) match
  if (lvl in LEVELS && !Number.isNaN(mondaiNum) && mondaiNum > 0) {
    const cfg = LEVELS[lvl];
    for (const sec of cfg.scoring_sections) {
      const skillList = sec.skills[skill];
      if (skillList) {
        const matched = skillList.find((m) => m.mondai === mondaiNum);
        if (matched) return matched.points_per_question;
      }
    }
  }

  // 2. Trust valid positive integer from AI if within reasonable raw-weight range (1..10)
  if (typeof params.aiPoints === "number" && Number.isInteger(params.aiPoints) && params.aiPoints >= 1 && params.aiPoints <= 10) {
    return params.aiPoints;
  }

  // 3. Mini-test / non-standard fallback rules
  if (skill === "listening" || params.qType === "choukai") return 2;
  if (skill === "reading" || params.qType === "dokkai") {
    const passageLen = (params.passageText || "").trim().length;
    return passageLen > 280 ? 3 : 2;
  }
  return 1;
}

/** Official JLPT overall pass mark (out of 180) by level. */
export function getJLPTPassMark(level?: string): number {
  const lvl = (level || "N3").toUpperCase() as JLPTLevelKey;
  if (lvl in LEVELS) {
    return LEVELS[lvl].pass_mark;
  }
  return 95;
}

/**
 * Computes an authentic JLPT estimated scaled score (0..60) for a single exam section
 * (`goi`, `bunpou_dokkai`, or `choukai`) by aggregating raw Mondai weights and
 * scaling to 60: `Math.round((earnedRaw / totalRaw) * 60)`.
 */
export function computeSectionJLPTScore(params: {
  questions: TestQuestion[];
  answers: Record<string, number>;
  answerKeyMap: Record<string, { correctIndex: number }>;
  sectionId: ExamSectionId;
  durationSeconds: number;
  submittedAt?: string;
}): SectionScoreResult {
  const { questions, answers, answerKeyMap, sectionId, durationSeconds } = params;
  const sectionQuestions = questions.filter((q) => inferQuestionSection(q) === sectionId);

  const mondaiOrder: string[] = [];
  const mondaiMap = new Map<string, MondaiScoreBreakdown>();

  let earnedRaw = 0;
  let totalRaw = 0;
  let correctCount = 0;

  for (const q of sectionQuestions) {
    const pts = Math.max(1, Number(q.points) || 1);
    const label = (q.mondaiLabel || "問題").trim() || "問題";

    if (!mondaiMap.has(label)) {
      mondaiOrder.push(label);
      mondaiMap.set(label, {
        mondaiLabel: label,
        correctCount: 0,
        totalCount: 0,
        earnedRaw: 0,
        totalRaw: 0,
      });
    }
    const bucket = mondaiMap.get(label)!;
    bucket.totalCount += 1;
    bucket.totalRaw += pts;
    totalRaw += pts;

    const chosen = answers[q.id];
    const key = answerKeyMap[q.id];
    if (
      typeof chosen === "number" &&
      Number.isInteger(chosen) &&
      key &&
      chosen === key.correctIndex
    ) {
      earnedRaw += pts;
      correctCount += 1;
      bucket.earnedRaw += pts;
      bucket.correctCount += 1;
    }
  }

  const maxScaled = 60;
  const sectionalPassMark = 19;
  const scaledScore =
    totalRaw > 0 ? Math.min(maxScaled, Math.round((earnedRaw / totalRaw) * maxScaled)) : 0;

  return {
    sectionId,
    scaledScore,
    maxScaled,
    sectionalPassMark,
    passedSection: scaledScore >= sectionalPassMark,
    earnedRaw,
    totalRaw,
    correctCount,
    totalQuestions: sectionQuestions.length,
    durationSeconds: Math.max(0, Math.floor(durationSeconds || 0)),
    submittedAt: params.submittedAt || new Date().toISOString(),
    mondaiBreakdown: mondaiOrder.map((k) => mondaiMap.get(k)!),
  };
}

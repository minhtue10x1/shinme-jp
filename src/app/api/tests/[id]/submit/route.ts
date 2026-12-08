import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb, getAdminInitError, isFirebaseAdminConfigured } from "@/lib/firebase-admin";
import type { JLPTTestDoc, TestAnswerKeyDoc, TestAnswerKeyEntry, TestSubmissionDoc } from "@/lib/db/schema";
import type { ExamSectionId } from "@/lib/test-center-store";
import {
  computeOfficialJLPTScores,
  computeSectionJLPTScore,
  inferQuestionSection,
  type SectionScoreResult,
} from "@/lib/jlpt-barem";

export const runtime = "nodejs";

type SubmitPayload = {
  answers?: Record<string, number>;
  durationSeconds?: number;
  studentCode?: string;
  studentName?: string;
  /** Optional: submit only a single JLPT section (independent section grading /60) */
  sectionId?: ExamSectionId;
  /** Optional: start a brand-new attempt instead of merging into an in-progress attempt */
  newAttempt?: boolean;
};

const ALL_SECTION_ORDER: ExamSectionId[] = ["goi", "bunpou_dokkai", "choukai"];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    if (!isFirebaseAdminConfigured()) {
      return NextResponse.json(
        {
          error: getAdminInitError() || "Server-side grading is not configured yet (missing Firebase Admin env vars).",
          code: "ADMIN_NOT_CONFIGURED",
        },
        { status: 503 }
      );
    }

    const adminAuth = getAdminAuth();
    const adminDb = getAdminDb();
    if (!adminAuth || !adminDb) {
      return NextResponse.json(
        {
          error: getAdminInitError() || "Firebase Admin initialization failed (check FIREBASE_PRIVATE_KEY format).",
          code: "ADMIN_INIT_FAILED",
        },
        { status: 503 }
      );
    }

    // 1. Verify Bearer ID token
    const authHeader = request.headers.get("authorization") || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return NextResponse.json({ error: "Missing Authorization token." }, { status: 401 });
    }

    let uid: string;
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: "Invalid or expired authentication token." }, { status: 401 });
    }

    // 2. Verify user role & class access
    const userSnap = await adminDb.collection("users").doc(uid).get();
    if (!userSnap.exists) {
      return NextResponse.json({ error: "User profile not found." }, { status: 403 });
    }
    const userData = userSnap.data() as {
      role?: string;
      classId?: string;
      code?: string;
      fullName?: string;
    };
    const role = userData.role || "guest";
    if (!["student", "sensei", "admin"].includes(role)) {
      return NextResponse.json({ error: "Guest accounts cannot submit exams." }, { status: 403 });
    }

    const { id: testId } = await context.params;
    if (!testId) {
      return NextResponse.json({ error: "Missing testId." }, { status: 400 });
    }

    let body: SubmitPayload;
    try {
      body = (await request.json()) as SubmitPayload;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const answers = body.answers && typeof body.answers === "object" ? body.answers : {};
    const durationSeconds = Math.max(0, Math.min(24 * 3600, Math.floor(Number(body.durationSeconds) || 0)));
    const targetSection: ExamSectionId | null =
      body.sectionId === "goi" || body.sectionId === "bunpou_dokkai" || body.sectionId === "choukai"
        ? body.sectionId
        : null;

    // 3. Load test & answer key from Firestore (Admin SDK bypasses client rules)
    const [testSnap, keySnap, existingSubsSnap] = await Promise.all([
      adminDb.collection("tests").doc(testId).get(),
      adminDb.collection("test_answer_keys").doc(testId).get(),
      adminDb
        .collection("test_submissions")
        .where("testId", "==", testId)
        .where("studentId", "==", uid)
        .get(),
    ]);

    if (!testSnap.exists) {
      return NextResponse.json({ error: "Test not found." }, { status: 404 });
    }

    const testDoc = testSnap.data() as JLPTTestDoc;

    // Enforce class-level access for students
    if (
      role === "student" &&
      testDoc.classId !== "ALL" &&
      testDoc.classId !== userData.classId
    ) {
      return NextResponse.json({ error: "You do not have access to this class exam." }, { status: 403 });
    }

    // Resolve answer key: prefer `test_answer_keys/{testId}`, fallback to legacy inline questions
    const answerKeyMap: Record<string, TestAnswerKeyEntry> = {};
    if (keySnap.exists) {
      const keyDoc = keySnap.data() as TestAnswerKeyDoc;
      Object.assign(answerKeyMap, keyDoc.answers || {});
    } else {
      for (const q of testDoc.questions || []) {
        answerKeyMap[q.id] = {
          correctIndex: q.correctIndex,
          explanation: q.explanation || "",
          ...(q.starCorrectOrder ? { starCorrectOrder: q.starCorrectOrder } : {}),
          ...(q.audioScript ? { audioScript: q.audioScript } : {}),
        };
      }
    }

    const questions = testDoc.questions || [];
    const availableSections = ALL_SECTION_ORDER.filter((sec) =>
      questions.some((q) => inferQuestionSection(q) === sec)
    );
    const nowIso = new Date().toISOString();

    // Find latest incomplete submission to merge into when submitting section-by-section
    const existingSubs = existingSubsSnap.docs
      .map((d) => d.data() as TestSubmissionDoc)
      .sort((a, b) => (b.submittedAt || "").localeCompare(a.submittedAt || ""));
    const latestIncomplete =
      !body.newAttempt ? existingSubs.find((s) => s.isComplete === false) || null : null;

    // 4. Grade strictly on the server (independent section /60 OR full exam /180)
    const mergedAnswers: Record<string, number> = { ...(latestIncomplete?.answers || {}) };
    const mergedSectionResults: Partial<Record<ExamSectionId, SectionScoreResult>> = {
      ...(latestIncomplete?.sectionResults || {}),
    };

    const sectionsToGrade: ExamSectionId[] = targetSection
      ? [targetSection]
      : availableSections;

    for (const sec of sectionsToGrade) {
      const secQuestions = questions.filter((q) => inferQuestionSection(q) === sec);
      for (const q of secQuestions) {
        const chosen = answers[q.id];
        if (typeof chosen === "number" && Number.isInteger(chosen) && chosen >= 0 && chosen <= 3) {
          mergedAnswers[q.id] = chosen;
        }
      }
      mergedSectionResults[sec] = computeSectionJLPTScore({
        questions,
        answers: mergedAnswers,
        answerKeyMap,
        sectionId: sec,
        durationSeconds: targetSection ? durationSeconds : Math.round(durationSeconds / Math.max(1, sectionsToGrade.length)),
        submittedAt: nowIso,
      });
    }

    const completedSections = availableSections.filter((sec) => Boolean(mergedSectionResults[sec]));
    const isComplete =
      availableSections.length > 0 &&
      availableSections.every((sec) => Boolean(mergedSectionResults[sec]));

    // Official JLPT 3-bucket scoring:
    // - 言語知識 (Goi + Bunpou): /60 (unlocked when BOTH goi & bunpou_dokkai are submitted)
    // - 読解 (Dokkai): /60 (unlocked when bunpou_dokkai is submitted)
    // - 聴解 (Choukai): /60 (unlocked when choukai is submitted)
    // - Total: /180 (unlocked only when all sections are submitted)
    const jlptScores = computeOfficialJLPTScores({
      questions,
      answers: mergedAnswers,
      answerKeyMap,
      completedSections,
      level: testDoc.level,
    });

    const scaledMax = jlptScores.totalMax; // 180 for full JLPT
    const partialUnlockedSum =
      (jlptScores.langKnowledge?.scaledScore ?? 0) +
      (jlptScores.reading?.scaledScore ?? 0) +
      (jlptScores.listening?.scaledScore ?? 0);
    const scaledTotal = isComplete ? (jlptScores.totalScaled ?? partialUnlockedSum) : partialUnlockedSum;
    const passed = isComplete ? jlptScores.passed : false;

    const totalDurationSeconds = completedSections.reduce(
      (sum, sec) => sum + (mergedSectionResults[sec]?.durationSeconds ?? 0),
      0
    );
    const totalCorrectCount = completedSections.reduce(
      (sum, sec) => sum + (mergedSectionResults[sec]?.correctCount ?? 0),
      0
    );

    const subId = latestIncomplete?.id || `sub-${testId}-${uid}-${Date.now()}`;

    const submission: TestSubmissionDoc = {
      id: subId,
      testId,
      studentId: uid,
      studentCode: userData.code || body.studentCode || "HV",
      studentName: userData.fullName || body.studentName || "Học viên",
      score: scaledTotal,
      totalPoints: scaledMax,
      passed,
      durationSeconds: totalDurationSeconds || durationSeconds,
      answers: mergedAnswers,
      submittedAt: nowIso,
      sectionResults: mergedSectionResults,
      jlptScores,
      completedSections,
      isComplete,
      ...(jlptScores.totalScaled !== null ? { scaledTotal: jlptScores.totalScaled } : {}),
      scaledMax,
    };

    await adminDb.collection("test_submissions").doc(subId).set(submission);

    // Filter returned answerKey strictly to completed sections so unsubmitted sections stay hidden!
    const visibleAnswerKey: Record<string, TestAnswerKeyEntry> = {};
    const completedSet = new Set(completedSections);
    for (const q of questions) {
      const sec = inferQuestionSection(q);
      if (role !== "student" || completedSet.has(sec)) {
        if (answerKeyMap[q.id]) {
          visibleAnswerKey[q.id] = answerKeyMap[q.id];
        }
      }
    }

    return NextResponse.json({
      submission,
      sectionResult: targetSection ? mergedSectionResults[targetSection] || null : null,
      correctCount: totalCorrectCount,
      answerKey: visibleAnswerKey,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected server error";
    console.error("[api/tests/submit] Unhandled error:", err);
    return NextResponse.json({ error: message, code: "SERVER_ERROR" }, { status: 500 });
  }
}

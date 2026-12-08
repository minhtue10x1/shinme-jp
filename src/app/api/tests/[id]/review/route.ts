import { NextResponse } from "next/server";
import { getAdminAuth, getAdminDb, isFirebaseAdminConfigured } from "@/lib/firebase-admin";
import type { JLPTTestDoc, TestAnswerKeyDoc, TestAnswerKeyEntry, TestSubmissionDoc } from "@/lib/db/schema";
import { computeOfficialJLPTScores, inferQuestionSection } from "@/lib/jlpt-barem";
import type { ExamSectionId } from "@/lib/test-center-store";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    if (!isFirebaseAdminConfigured()) {
      return NextResponse.json(
        { error: "Firebase Admin is not configured.", code: "ADMIN_NOT_CONFIGURED" },
        { status: 503 }
      );
    }

    const adminAuth = getAdminAuth();
    const adminDb = getAdminDb();
    if (!adminAuth || !adminDb) {
      return NextResponse.json({ error: "Firebase Admin unavailable." }, { status: 503 });
    }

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
      return NextResponse.json({ error: "Invalid or expired token." }, { status: 401 });
    }

    const { id: testId } = await context.params;
    if (!testId) {
      return NextResponse.json({ error: "Missing testId." }, { status: 400 });
    }

    const reqUrl = new URL(request.url);
    const requestedStudentId = reqUrl.searchParams.get("studentId")?.trim() || "";

    const [userSnap, testSnap, keySnap] = await Promise.all([
      adminDb.collection("users").doc(uid).get(),
      adminDb.collection("tests").doc(testId).get(),
      adminDb.collection("test_answer_keys").doc(testId).get(),
    ]);

    if (!testSnap.exists) {
      return NextResponse.json({ error: "Test not found." }, { status: 404 });
    }

    const role = userSnap.exists ? (userSnap.data()?.role as string | undefined) : "guest";
    const isTeacher = role === "sensei" || role === "admin";
    const targetStudentId = isTeacher && requestedStudentId ? requestedStudentId : uid;

    const subsSnap = await adminDb
      .collection("test_submissions")
      .where("testId", "==", testId)
      .where("studentId", "==", targetStudentId)
      .get();

    const submissions = subsSnap.docs
      .map((d) => d.data() as TestSubmissionDoc)
      .sort((a, b) => (b.submittedAt || "").localeCompare(a.submittedAt || ""));

    const latestSubmission = submissions[0] || null;

    // Students can ONLY view the answer key AFTER they have submitted at least one attempt
    if (!isTeacher && !latestSubmission) {
      return NextResponse.json(
        { error: "Bạn cần hoàn thành và nộp bài thi trước khi xem lại đáp án." },
        { status: 403 }
      );
    }

    const testDoc = testSnap.data() as JLPTTestDoc;
    const keyDoc = keySnap.exists ? (keySnap.data() as TestAnswerKeyDoc) : null;
    const answerKeyMap: Record<string, TestAnswerKeyEntry> = {};
    if (keyDoc) {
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

    const visibleAnswerKey: Record<string, TestAnswerKeyEntry> = {};
    const completedSections = latestSubmission?.completedSections;
    const completedSet = completedSections ? new Set(completedSections) : null;
    for (const q of testDoc.questions || []) {
      const sec = inferQuestionSection(q);
      if (isTeacher || !completedSet || completedSet.has(sec)) {
        if (answerKeyMap[q.id]) {
          visibleAnswerKey[q.id] = answerKeyMap[q.id];
        }
      }
    }

    const canSeeChoukaiScript =
      isTeacher ||
      Boolean(latestSubmission && (!completedSet || completedSet.has("choukai")));

    let correctCount = 0;
    if (latestSubmission) {
      for (const q of testDoc.questions || []) {
        if (
          visibleAnswerKey[q.id] &&
          latestSubmission.answers?.[q.id] === visibleAnswerKey[q.id].correctIndex
        ) {
          correctCount += 1;
        }
      }
    }

    let enrichedSubmission = latestSubmission;
    if (latestSubmission && !latestSubmission.jlptScores) {
      const presentSecs: ExamSectionId[] = (["goi", "bunpou_dokkai", "choukai"] as ExamSectionId[]).filter(
        (sec) => (testDoc.questions || []).some((q) => inferQuestionSection(q) === sec)
      );
      const completedSecs =
        latestSubmission.completedSections && latestSubmission.completedSections.length > 0
          ? latestSubmission.completedSections
          : presentSecs;
      const computedJlpt = computeOfficialJLPTScores({
        questions: testDoc.questions || [],
        answers: latestSubmission.answers || {},
        answerKeyMap,
        completedSections: completedSecs,
        level: testDoc.level,
      });
      enrichedSubmission = {
        ...latestSubmission,
        jlptScores: computedJlpt,
      };
    }

    return NextResponse.json({
      submission: enrichedSubmission,
      correctCount,
      answerKey: visibleAnswerKey,
      ...(canSeeChoukaiScript && keyDoc?.choukaiMarkers
        ? { choukaiMarkers: keyDoc.choukaiMarkers }
        : {}),
      ...(canSeeChoukaiScript && keyDoc?.choukaiTranscript
        ? { choukaiTranscript: keyDoc.choukaiTranscript }
        : {}),
    });
  } catch (err) {
    console.error("[api/tests/review] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unexpected server error." },
      { status: 500 }
    );
  }
}

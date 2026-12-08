"use client";

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useSyncExternalStore,
} from "react";
import Image from "next/image";
import Link from "next/link";
import {
  Clock,
  Flag,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Play,
  Pause,
  Volume2,
  RotateCcw,
  Send,
  Sparkles,
  BookOpen,
  Star,
  FileText,
  Headphones,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Award,
  BarChart3,
  ZoomIn,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { FuriganaText } from "@/components/furigana-text";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useRole } from "@/lib/role-context";
import { useTranslation } from "@/lib/i18n/context";
import { getTestById, saveTestSubmission } from "@/lib/db/services";
import type { JLPTTestDoc, TestSubmissionDoc } from "@/lib/db/schema";
import {
  readTests,
  getTestsServerSnapshot,
  subscribeTests,
  saveAttempt,
  EXAM_SECTION_META,
  getOfficialTimersForLevel,
  buildQuestionNumberMap,
  inferQuestionSection,
  type ExamSectionId,
  type ExamSectionTimers,
  type JLPTTest,
  type TestQuestion,
  type ChoukaiAudioMarker,
  type ChoukaiScriptCue,
} from "@/lib/test-center-store";
import {
  computeOfficialJLPTScores,
  computeSectionJLPTScore,
  getJLPTPassMark,
  type JLPTOfficialScores,
  type SectionScoreResult,
} from "@/lib/jlpt-barem";

type SavedExamSession = {
  answers: Record<string, number>;
  flagged: Record<string, boolean>;
  audioPlays: Record<string, number>;
  starSlots: Record<string, (number | null)[]>;
  remainingSeconds: number;
  sectionRemainingSeconds?: Record<ExamSectionId, number>;
  startedSections?: Partial<Record<ExamSectionId, boolean>>;
  completedSections?: Partial<Record<ExamSectionId, boolean>>;
  choukaiAudioCurrentSec?: number;
  questionOrder?: string[];
  updatedAt: number;
};

function formatMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function TestTakeClient({
  testId,
  initialMode = "take",
  reviewStudentId,
}: {
  testId: string;
  initialMode?: "take" | "review" | "live";
  reviewStudentId?: string;
}) {
  const { user: currentUser, firebaseUser, role } = useRole();
  const { lang, tr } = useTranslation();
  const isReviewMode = initialMode === "review";
  // Sensei & Admin automatically open exams in Live View / Teaching Mode (never student take mode)
  const isLiveTeachingMode = !isReviewMode && (role === "sensei" || role === "admin");
  const [isLoadingReview, setIsLoadingReview] = useState(isReviewMode);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const tests = useSyncExternalStore(
    subscribeTests,
    readTests,
    getTestsServerSnapshot
  );

  const [firestoreTest, setFirestoreTest] = useState<JLPTTestDoc | null>(null);

  useEffect(() => {
    getTestById(testId)
      .then((res) => {
        if (res) {
          setFirestoreTest(res);
          setOrderedQuestions(res.questions);
          setRemainingSeconds(res.durationMinutes * 60);
        }
      })
      .catch(console.error);
  }, [testId]);

  // Hydrate existing submission (for `?mode=review` OR resuming partial section-by-section progress across days)
  // AND load secure Choukai markers/transcript for Sensei Live Teaching Mode (`?mode=live`)
  useEffect(() => {
    if (!firebaseUser || !firestoreTest) return;
    let cancelled = false;

    async function loadExistingProgress() {
      try {
        if (isReviewMode) {
          setIsLoadingReview(true);
          setReviewError(null);
        }
        const idToken = await firebaseUser!.getIdToken();
        const reviewUrl =
          isReviewMode && reviewStudentId
            ? `/api/tests/${encodeURIComponent(testId)}/review?studentId=${encodeURIComponent(reviewStudentId)}`
            : `/api/tests/${encodeURIComponent(testId)}/review`;
        const res = await fetch(reviewUrl, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          if (isReviewMode) {
            setReviewError(
              data?.error ||
                tr(
                  "Không thể tải bài làm để xem lại.",
                  "Could not load exam review.",
                  "解答レビューを読み込めませんでした。"
                )
            );
          }
          return;
        }

        if (Array.isArray(data.choukaiMarkers)) {
          setChoukaiMarkers(data.choukaiMarkers as ChoukaiAudioMarker[]);
        }
        if (Array.isArray(data.choukaiTranscript)) {
          setChoukaiTranscript(data.choukaiTranscript as ChoukaiScriptCue[]);
        }

        // In Live Teaching Mode, do NOT reveal answer keys or hydrate student submissions
        if (isLiveTeachingMode) return;

        const sub = data.submission as TestSubmissionDoc | null;
        const keyMap = (data.answerKey || {}) as Record<
          string,
          {
            correctIndex: number;
            explanation: string;
            starCorrectOrder?: [number, number, number, number];
            audioScript?: { speaker: string; textJa: string; textVi: string }[];
          }
        >;

        if (Object.keys(keyMap).length > 0) {
          setOrderedQuestions((prev) =>
            prev.map((q) => {
              const key = keyMap[q.id];
              if (!key) return q;
              return {
                ...q,
                correctIndex: key.correctIndex,
                explanation: key.explanation || q.explanation,
                ...(key.starCorrectOrder ? { starCorrectOrder: key.starCorrectOrder } : {}),
                ...(key.audioScript ? { audioScript: key.audioScript } : {}),
              };
            })
          );
        }

        if (sub) {
          if (sub.sectionResults) {
            setSectionResults(sub.sectionResults);
          }
          if (sub.jlptScores) {
            setJlptScores(sub.jlptScores);
          }
          if (sub.completedSections && sub.completedSections.length > 0) {
            const doneMap: Partial<Record<ExamSectionId, boolean>> = {};
            for (const sec of sub.completedSections) doneMap[sec] = true;
            setCompletedSections((prev) => ({ ...prev, ...doneMap }));
          }
          if (sub.answers && Object.keys(sub.answers).length > 0) {
            setAnswers((prev) => ({ ...prev, ...sub.answers }));
          }

          if (isReviewMode || sub.isComplete === true) {
            if (isReviewMode && reviewStudentId) {
              setReviewedStudentInfo({
                name: sub.studentName || "Học viên",
                code: sub.studentCode || "",
              });
            }
            setSubmittedResult({
              score: sub.score,
              totalPoints: sub.totalPoints,
              passed: sub.passed,
              durationSeconds: sub.durationSeconds,
              correctCount: Number(data.correctCount) || 0,
              sectionResults: sub.sectionResults,
              jlptScores: sub.jlptScores,
              scaledTotal: sub.scaledTotal,
              scaledMax: sub.scaledMax,
              isComplete: sub.isComplete ?? true,
            });
          }
        }
      } catch (err) {
        if (!cancelled && isReviewMode) {
          setReviewError(err instanceof Error ? err.message : "Network error");
        }
      } finally {
        if (!cancelled && isReviewMode) setIsLoadingReview(false);
      }
    }

    loadExistingProgress();
    return () => {
      cancelled = true;
    };
  }, [isReviewMode, isLiveTeachingMode, firebaseUser, firestoreTest, testId, reviewStudentId, lang]);

  const test: JLPTTest =
    (firestoreTest as any) ?? tests.find((t) => t.id === testId) ?? tests[0];

  const storageKey = `shinme:exam-session:${test.id}`;

  // Exam state
  const [orderedQuestions, setOrderedQuestions] = useState<TestQuestion[]>(
    () => test.questions
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  const [audioPlays, setAudioPlays] = useState<Record<string, number>>({});
  const [starSlots, setStarSlots] = useState<
    Record<string, (number | null)[]>
  >({});
  const officialTimers: ExamSectionTimers =
    test.sectionTimers || getOfficialTimersForLevel(test.level);
  const initialSectionSeconds: Record<ExamSectionId, number> = {
    goi: (officialTimers.goi || 20) * 60,
    bunpou_dokkai: (officialTimers.bunpou_dokkai || 40) * 60,
    choukai:
      test.choukaiAudioDurationSec && test.choukaiAudioDurationSec > 0
        ? test.choukaiAudioDurationSec
        : (officialTimers.choukai || 30) * 60,
  };

  const [sectionRemainingSeconds, setSectionRemainingSeconds] = useState<
    Record<ExamSectionId, number>
  >(initialSectionSeconds);
  const [startedSections, setStartedSections] = useState<
    Partial<Record<ExamSectionId, boolean>>
  >({});
  const [completedSections, setCompletedSections] = useState<
    Partial<Record<ExamSectionId, boolean>>
  >({});
  const [remainingSeconds, setRemainingSeconds] = useState<number>(
    test.durationMinutes * 60
  );

  // Full-length JLPT Choukai HTML5 audio state
  const choukaiFullAudioRef = useRef<HTMLAudioElement | null>(null);
  const [choukaiAudioStarted, setChoukaiAudioStarted] = useState(false);
  const [choukaiAudioPlaying, setChoukaiAudioPlaying] = useState(false);
  const [choukaiAudioCurrentSec, setChoukaiAudioCurrentSec] = useState(0);
  const [choukaiAudioTotalSec, setChoukaiAudioTotalSec] = useState<number>(
    test.choukaiAudioDurationSec || (officialTimers.choukai || 30) * 60
  );
  const [choukaiMarkers, setChoukaiMarkers] = useState<ChoukaiAudioMarker[]>(
    () => test.choukaiMarkers || []
  );
  const [choukaiTranscript, setChoukaiTranscript] = useState<ChoukaiScriptCue[]>(
    () => test.choukaiTranscript || []
  );
  const [showSyncedScript, setShowSyncedScript] = useState(true);
  const [showScriptVi, setShowScriptVi] = useState(true);
  const [scriptOffsetSec, setScriptOffsetSec] = useState(0);
  const activeCueRef = useRef<HTMLButtonElement | null>(null);
  const [restoredFromStorage, setRestoredFromStorage] = useState(false);
  const [reviewedStudentInfo, setReviewedStudentInfo] = useState<{
    name: string;
    code: string;
  } | null>(null);
  const [sectionResults, setSectionResults] = useState<
    Partial<Record<ExamSectionId, SectionScoreResult>>
  >({});
  const [jlptScores, setJlptScores] = useState<JLPTOfficialScores | null>(null);
  const [isSubmittingSection, setIsSubmittingSection] = useState(false);
  const [startNewAttemptFlag, setStartNewAttemptFlag] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<{
    score: number;
    totalPoints: number;
    passed: boolean;
    durationSeconds: number;
    correctCount: number;
    sectionResults?: Partial<Record<ExamSectionId, SectionScoreResult>>;
    jlptScores?: JLPTOfficialScores;
    scaledTotal?: number;
    scaledMax?: number;
    isComplete?: boolean;
  } | null>(null);

  // Audio simulator state for Choukai questions
  const [playingQuestionId, setPlayingQuestionId] = useState<string | null>(
    null
  );
  // Poster image lightbox state for 情報検索 Dokkai questions
  const [zoomedPosterUrl, setZoomedPosterUrl] = useState<string | null>(null);
  const isSubmittingRef = useRef(false);
  const [audioProgress, setAudioProgress] = useState<number>(0);
  const audioTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Restore saved session from localStorage on mount
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedExamSession;
        if (parsed && typeof parsed === "object") {
          setAnswers(parsed.answers || {});
          setFlagged(parsed.flagged || {});
          setAudioPlays(parsed.audioPlays || {});
          setStarSlots(parsed.starSlots || {});
          if (
            typeof parsed.remainingSeconds === "number" &&
            parsed.remainingSeconds > 0
          ) {
            setRemainingSeconds(parsed.remainingSeconds);
          }
          if (parsed.sectionRemainingSeconds) {
            setSectionRemainingSeconds(parsed.sectionRemainingSeconds);
          }
          if (parsed.startedSections) {
            setStartedSections(parsed.startedSections);
            if (parsed.startedSections.choukai) {
              setChoukaiAudioStarted(true);
            }
          }
          if (parsed.completedSections) {
            setCompletedSections(parsed.completedSections);
          }
          if (
            typeof parsed.choukaiAudioCurrentSec === "number" &&
            parsed.choukaiAudioCurrentSec > 0
          ) {
            setChoukaiAudioCurrentSec(parsed.choukaiAudioCurrentSec);
          }
          if (parsed.questionOrder && parsed.questionOrder.length > 0) {
            const map = new Map(test.questions.map((q) => [q.id, q]));
            const restored = parsed.questionOrder
              .map((qid) => map.get(qid))
              .filter((q): q is TestQuestion => Boolean(q));
            if (restored.length === test.questions.length) {
              setOrderedQuestions(restored);
            }
          }
          setRestoredFromStorage(true);
          return;
        }
      }
    } catch {
      // ignore corrupted storage
    }

    // Fresh start: apply shuffle if enabled (preserving Dokkai passage groups together)
    if (test.shuffleQuestions) {
      const shuffled = [...test.questions];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      setOrderedQuestions(shuffled);
    } else {
      setOrderedQuestions(test.questions);
    }
    setRemainingSeconds(test.durationMinutes * 60);
    setSectionRemainingSeconds({
      goi: ((test.sectionTimers || getOfficialTimersForLevel(test.level)).goi || 20) * 60,
      bunpou_dokkai:
        ((test.sectionTimers || getOfficialTimersForLevel(test.level)).bunpou_dokkai || 40) * 60,
      choukai:
        test.choukaiAudioDurationSec && test.choukaiAudioDurationSec > 0
          ? test.choukaiAudioDurationSec
          : ((test.sectionTimers || getOfficialTimersForLevel(test.level)).choukai || 30) * 60,
    });
    setStartedSections({});
    setCompletedSections({});
  }, [storageKey, test.durationMinutes, test.questions, test.shuffleQuestions, test.level, test.sectionTimers, test.choukaiAudioDurationSec]);

  // Auto-save to localStorage on every state update while exam is active
  useEffect(() => {
    if (submittedResult) return;
    try {
      const payload: SavedExamSession = {
        answers,
        flagged,
        audioPlays,
        starSlots,
        remainingSeconds,
        sectionRemainingSeconds,
        startedSections,
        completedSections,
        choukaiAudioCurrentSec: Math.floor(choukaiAudioCurrentSec),
        questionOrder: orderedQuestions.map((q) => q.id),
        updatedAt: Date.now(),
      };
      window.localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [
    answers,
    flagged,
    audioPlays,
    starSlots,
    remainingSeconds,
    sectionRemainingSeconds,
    startedSections,
    completedSections,
    choukaiAudioCurrentSec,
    orderedQuestions,
    storageKey,
    submittedResult,
  ]);

  const handleSubmitExam = useCallback(
    async (isAutoSubmit = false) => {
      if (submittedResult || isSubmittingRef.current) return;
      isSubmittingRef.current = true;

      // Stop audio if playing
      if (audioTimerRef.current) {
        clearInterval(audioTimerRef.current);
        audioTimerRef.current = null;
      }
      setPlayingQuestionId(null);

      const elapsedSeconds = Math.max(
        15,
        test.durationMinutes * 60 - remainingSeconds
      );

      let earned = 0;
      let total = test.totalPoints;
      let passed = false;
      let correctCount = 0;
      let gradedOnServer = false;
      let finalSubmission: TestSubmissionDoc | null = null;

      // Prefer server-side grading API (`/api/tests/[id]/submit`) for anti-cheat integrity
      if (firebaseUser) {
        try {
          const idToken = await firebaseUser.getIdToken();
          const res = await fetch(`/api/tests/${encodeURIComponent(test.id)}/submit`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              answers,
              durationSeconds: elapsedSeconds,
              studentCode: currentUser.code,
              studentName: currentUser.name,
            }),
          });

          if (res.ok) {
            const data = (await res.json()) as {
              submission: TestSubmissionDoc;
              correctCount: number;
              answerKey?: Record<
                string,
                {
                  correctIndex: number;
                  explanation: string;
                  starCorrectOrder?: [number, number, number, number];
                  audioScript?: { speaker: string; textJa: string; textVi: string }[];
                }
              >;
            };
            finalSubmission = data.submission;
            earned = data.submission.score;
            total = data.submission.totalPoints;
            passed = data.submission.passed;
            correctCount = data.correctCount;
            gradedOnServer = true;

            // Hydrate answer key & explanations only after server confirms submission
            if (data.answerKey) {
              setOrderedQuestions((prev) =>
                prev.map((q) => {
                  const key = data.answerKey?.[q.id];
                  if (!key) return q;
                  return {
                    ...q,
                    correctIndex: key.correctIndex,
                    explanation: key.explanation || q.explanation,
                    ...(key.starCorrectOrder ? { starCorrectOrder: key.starCorrectOrder } : {}),
                    ...(key.audioScript ? { audioScript: key.audioScript } : {}),
                  };
                })
              );
            }
          } else {
            const errBody = await res.json().catch(() => ({}));
            console.error("[exam] Server submit failed:", res.status, errBody);
            if (errBody?.code !== "ADMIN_NOT_CONFIGURED") {
              toast.error(
                tr(
                  "Không thể chấm bài trên máy chủ. Vui lòng thử lại.",
                  "Could not grade exam on server. Please try again.",
                  "サーバーでの採点に失敗しました。もう一度お試しください。"
                ),
                {
                  description: errBody?.error ? `HTTP ${res.status}: ${errBody.error}` : `HTTP ${res.status}`,
                }
              );
              isSubmittingRef.current = false;
              return;
            }
          }
        } catch (err) {
          console.warn("[exam] Server grading unavailable, falling back if legacy keys exist:", err);
        }
      }

      // Fallback for local dev before FIREBASE_SERVICE_ACCOUNT_KEY is configured
      if (!gradedOnServer) {
        for (const q of orderedQuestions) {
          if (q.correctIndex >= 0 && answers[q.id] === q.correctIndex) {
            earned += q.points;
            correctCount += 1;
          }
        }
        passed = earned >= test.passScore;

        finalSubmission = {
          id: `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          testId: test.id,
          studentId: firebaseUser?.uid || currentUser.id || "std-01",
          studentCode: currentUser.code || "HV-202601",
          studentName: currentUser.name || "Học viên Shinme",
          score: earned,
          totalPoints: total,
          passed,
          durationSeconds: elapsedSeconds,
          answers,
          submittedAt: new Date().toISOString(),
        };

        try {
          await saveTestSubmission(finalSubmission);
        } catch (err) {
          console.error("Failed to save submission to Firestore:", err);
        }
      }

      if (finalSubmission) {
        saveAttempt(finalSubmission as unknown as Parameters<typeof saveAttempt>[0]);
      }

      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // ignore
      }

      setSubmittedResult({
        score: earned,
        totalPoints: total,
        passed,
        durationSeconds: elapsedSeconds,
        correctCount,
      });

      if (isAutoSubmit) {
        toast.warning(tr("Hết giờ làm bài! Hệ thống đã tự động thu bài và chấm điểm.", "Time is up! Exam auto-submitted and scored.", "制限時間終了！自動的に提出・採点されました。"));
      } else {
        toast.success(
          tr(
            `Đã nộp bài thành công! Điểm của bạn: ${earned}/${total} điểm.`,
            `Submitted successfully! Your score: ${earned}/${total} points.`,
            `提出完了！得点：${earned}/${total} 点。`
          )
        );
      }
    },
    [
      submittedResult,
      orderedQuestions,
      answers,
      test.totalPoints,
      test.passScore,
      test.durationMinutes,
      test.id,
      remainingSeconds,
      currentUser.code,
      currentUser.name,
      storageKey,
      lang,
    ]
  );

  // Active section & present sections (computed before timer effect)
  const currentQuestionForTimer = orderedQuestions[activeIndex] ?? orderedQuestions[0];
  const currentSectionForTimer: ExamSectionId = currentQuestionForTimer
    ? inferQuestionSection(currentQuestionForTimer)
    : "goi";
  const presentSectionsForTimer: ExamSectionId[] = (
    ["goi", "bunpou_dokkai", "choukai"] as ExamSectionId[]
  ).filter((sec) => orderedQuestions.some((q) => inferQuestionSection(q) === sec));

  const hasFullChoukaiAudio = Boolean(test.choukaiAudioUrl?.trim());
  const isCurrentSectionStarted = Boolean(startedSections[currentSectionForTimer]);
  const isCurrentSectionCompleted = Boolean(completedSections[currentSectionForTimer]);
  const activeSectionRemaining =
    sectionRemainingSeconds[currentSectionForTimer] ?? remainingSeconds;

  const handleSubmitSection = useCallback(
    async (sec: ExamSectionId, reason: "timeout" | "audio_end" | "manual" = "manual") => {
      if (submittedResult || isSubmittingRef.current || sectionResults[sec]) return;
      isSubmittingRef.current = true;
      setIsSubmittingSection(true);

      // Stop audio if playing
      if (audioTimerRef.current) {
        clearInterval(audioTimerRef.current);
        audioTimerRef.current = null;
      }
      if (sec === "choukai" && choukaiFullAudioRef.current) {
        choukaiFullAudioRef.current.pause();
        setChoukaiAudioPlaying(false);
      }
      setPlayingQuestionId(null);

      const initialSecDur =
        sec === "choukai" && test.choukaiAudioDurationSec && test.choukaiAudioDurationSec > 0
          ? test.choukaiAudioDurationSec
          : (officialTimers[sec] || 30) * 60;
      const leftSec = sectionRemainingSeconds[sec] ?? initialSecDur;
      const secElapsed = Math.max(5, initialSecDur - leftSec);

      const secQuestions = orderedQuestions.filter((q) => inferQuestionSection(q) === sec);
      const secAnswers: Record<string, number> = {};
      for (const q of secQuestions) {
        if (answers[q.id] !== undefined) {
          secAnswers[q.id] = answers[q.id];
        }
      }

      let gradedOnServer = false;
      let finalSubmission: TestSubmissionDoc | null = null;
      let newSecResult: SectionScoreResult | null = null;
      let totalCorrectCount = 0;

      if (firebaseUser) {
        try {
          const idToken = await firebaseUser.getIdToken();
          const res = await fetch(`/api/tests/${encodeURIComponent(test.id)}/submit`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              sectionId: sec,
              answers: secAnswers,
              durationSeconds: secElapsed,
              studentCode: currentUser.code,
              studentName: currentUser.name,
              newAttempt: startNewAttemptFlag,
            }),
          });

          if (res.ok) {
            const data = (await res.json()) as {
              submission: TestSubmissionDoc;
              sectionResult?: SectionScoreResult | null;
              correctCount: number;
              answerKey?: Record<
                string,
                {
                  correctIndex: number;
                  explanation: string;
                  starCorrectOrder?: [number, number, number, number];
                  audioScript?: { speaker: string; textJa: string; textVi: string }[];
                }
              >;
            };
            finalSubmission = data.submission;
            newSecResult = data.sectionResult || data.submission.sectionResults?.[sec] || null;
            totalCorrectCount = data.correctCount;
            gradedOnServer = true;

            if (data.answerKey) {
              setOrderedQuestions((prev) =>
                prev.map((q) => {
                  const key = data.answerKey?.[q.id];
                  if (!key) return q;
                  return {
                    ...q,
                    correctIndex: key.correctIndex,
                    explanation: key.explanation || q.explanation,
                    ...(key.starCorrectOrder ? { starCorrectOrder: key.starCorrectOrder } : {}),
                    ...(key.audioScript ? { audioScript: key.audioScript } : {}),
                  };
                })
              );
            }
          } else {
            const errBody = await res.json().catch(() => ({}));
            if (errBody?.code !== "ADMIN_NOT_CONFIGURED") {
              toast.error(
                tr(
                  "Không thể chấm phần thi này trên máy chủ. Vui lòng thử lại.",
                  "Could not grade this section on server. Please try again.",
                  "このパートの採点に失敗しました。もう一度お試しください。"
                ),
                {
                  description: errBody?.error ? `HTTP ${res.status}: ${errBody.error}` : `HTTP ${res.status}`,
                }
              );
              isSubmittingRef.current = false;
              setIsSubmittingSection(false);
              return;
            }
          }
        } catch (err) {
          console.warn("[exam] Server section grading unavailable, using local fallback:", err);
        }
      }

      // Local fallback when Firebase Admin is not configured
      if (!gradedOnServer) {
        const localKeyMap: Record<string, { correctIndex: number }> = {};
        for (const q of orderedQuestions) {
          localKeyMap[q.id] = { correctIndex: q.correctIndex };
        }
        newSecResult = computeSectionJLPTScore({
          questions: orderedQuestions,
          answers,
          answerKeyMap: localKeyMap,
          sectionId: sec,
          durationSeconds: secElapsed,
        });
        const mergedResults: Partial<Record<ExamSectionId, SectionScoreResult>> = {
          ...sectionResults,
          [sec]: newSecResult,
        };
        const doneSecs = presentSectionsForTimer.filter((s) => Boolean(mergedResults[s]));
        const allDone =
          presentSectionsForTimer.length > 0 &&
          presentSectionsForTimer.every((s) => Boolean(mergedResults[s]));
        const localJlpt = computeOfficialJLPTScores({
          questions: orderedQuestions,
          answers,
          answerKeyMap: localKeyMap,
          completedSections: doneSecs,
          level: test.level,
        });
        const scaledMax = localJlpt.totalMax;
        const partialSum =
          (localJlpt.langKnowledge?.scaledScore ?? 0) +
          (localJlpt.reading?.scaledScore ?? 0) +
          (localJlpt.listening?.scaledScore ?? 0);
        const scaledTotal = allDone ? (localJlpt.totalScaled ?? partialSum) : partialSum;
        totalCorrectCount = doneSecs.reduce(
          (sum, s) => sum + (mergedResults[s]?.correctCount ?? 0),
          0
        );

        finalSubmission = {
          id: `sub-${test.id}-${firebaseUser?.uid || currentUser.id || "std-01"}-${Date.now()}`,
          testId: test.id,
          studentId: firebaseUser?.uid || currentUser.id || "std-01",
          studentCode: currentUser.code || "HV-202601",
          studentName: currentUser.name || "Học viên Shinme",
          score: scaledTotal,
          totalPoints: scaledMax,
          passed: allDone ? localJlpt.passed : false,
          durationSeconds: doneSecs.reduce(
            (sum, s) => sum + (mergedResults[s]?.durationSeconds ?? 0),
            0
          ),
          answers,
          submittedAt: new Date().toISOString(),
          sectionResults: mergedResults,
          jlptScores: localJlpt,
          completedSections: doneSecs,
          isComplete: allDone,
          ...(localJlpt.totalScaled !== null ? { scaledTotal: localJlpt.totalScaled } : {}),
          scaledMax,
        };
        try {
          await saveTestSubmission(finalSubmission);
        } catch (err) {
          console.error("Failed to save local section submission:", err);
        }
      }

      if (finalSubmission) {
        saveAttempt(finalSubmission as unknown as Parameters<typeof saveAttempt>[0]);
        if (finalSubmission.sectionResults) {
          setSectionResults(finalSubmission.sectionResults);
        } else if (newSecResult) {
          setSectionResults((prev) => ({ ...prev, [sec]: newSecResult! }));
        }
        if (finalSubmission.jlptScores) {
          setJlptScores(finalSubmission.jlptScores);
        }
      } else if (newSecResult) {
        setSectionResults((prev) => ({ ...prev, [sec]: newSecResult! }));
      }

      setCompletedSections((prev) => ({ ...prev, [sec]: true }));
      setStartNewAttemptFlag(false);

      const isNowComplete = Boolean(finalSubmission?.isComplete);
      const secCorrectText = newSecResult
        ? sec === "choukai"
          ? `${newSecResult.correctCount}/${newSecResult.totalQuestions} câu (${newSecResult.scaledScore}/60đ)`
          : `${newSecResult.correctCount}/${newSecResult.totalQuestions} câu đúng`
        : "";

      if (isNowComplete && finalSubmission) {
        try {
          window.localStorage.removeItem(storageKey);
        } catch {
          // ignore
        }
        setSubmittedResult({
          score: finalSubmission.score,
          totalPoints: finalSubmission.totalPoints,
          passed: finalSubmission.passed,
          durationSeconds: finalSubmission.durationSeconds,
          correctCount: totalCorrectCount,
          sectionResults: finalSubmission.sectionResults,
          jlptScores: finalSubmission.jlptScores,
          scaledTotal: finalSubmission.scaledTotal,
          scaledMax: finalSubmission.scaledMax,
          isComplete: true,
        });
        toast.success(
          tr(
            `🎉 Đã hoàn thành cả ${presentSectionsForTimer.length} phần thi! Tổng điểm JLPT ước tính: ${finalSubmission.score}/${finalSubmission.totalPoints}.`,
            `🎉 Completed all ${presentSectionsForTimer.length} sections! Estimated JLPT total: ${finalSubmission.score}/${finalSubmission.totalPoints}.`,
            `🎉 全${presentSectionsForTimer.length}パート完了！JLPT推定総合得点：${finalSubmission.score}/${finalSubmission.totalPoints}点。`
          )
        );
      } else if (reason === "audio_end") {
        toast.warning(
          tr(
            `File nghe đã kết thúc! Phần 聴解 đã tự động nộp — Kết quả: ${secCorrectText}. Bạn có thể làm tiếp các phần còn lại ngay hoặc để hôm sau.`,
            `Audio ended! Listening auto-submitted (${secCorrectText}). You can take remaining sections now or another day.`,
            `音声終了！聴解を自動提出しました（${secCorrectText}）。残りのパートはいつでも受験できます。`
          )
        );
      } else if (reason === "timeout") {
        toast.warning(
          tr(
            `Hết giờ phần ${EXAM_SECTION_META[sec].labelJa}! Đã tự động nộp — Kết quả: ${secCorrectText}.`,
            `Time is up for ${EXAM_SECTION_META[sec].labelJa}! Auto-submitted (${secCorrectText}).`,
            `${EXAM_SECTION_META[sec].labelJa}の制限時間終了！自動提出されました（${secCorrectText}）。`
          )
        );
      } else {
        toast.success(
          tr(
            `Đã nộp phần ${EXAM_SECTION_META[sec].labelJa}! Kết quả: ${secCorrectText} (đã lưu — làm tiếp phần khác hôm nay hoặc hôm sau đều được).`,
            `Submitted ${EXAM_SECTION_META[sec].labelJa}! Result: ${secCorrectText} (saved — finish other sections anytime).`,
            `${EXAM_SECTION_META[sec].labelJa}を提出しました！結果：${secCorrectText}（保存済み）。`
          )
        );
      }

      isSubmittingRef.current = false;
      setIsSubmittingSection(false);
    },
    [
      submittedResult,
      sectionResults,
      test.choukaiAudioDurationSec,
      test.id,
      test.level,
      test.passScore,
      officialTimers,
      sectionRemainingSeconds,
      orderedQuestions,
      answers,
      firebaseUser,
      currentUser.code,
      currentUser.name,
      currentUser.id,
      startNewAttemptFlag,
      presentSectionsForTimer,
      storageKey,
      tr,
    ]
  );

  const finalizeSection = useCallback(
    (sec: ExamSectionId, reason: "timeout" | "audio_end" | "manual") => {
      void handleSubmitSection(sec, reason);
    },
    [handleSubmitSection]
  );

  // Per-section independent countdown timer (only runs for active, started, uncompleted section;
  // for Choukai with full audio track, the HTML5 <audio> playback drives the countdown)
  useEffect(() => {
    if (submittedResult || isLiveTeachingMode || isReviewMode) return;
    if (!isCurrentSectionStarted || isCurrentSectionCompleted) return;
    if (currentSectionForTimer === "choukai" && hasFullChoukaiAudio) return;

    const currentLeft = sectionRemainingSeconds[currentSectionForTimer] ?? 0;
    if (currentLeft <= 0) {
      finalizeSection(currentSectionForTimer, "timeout");
      return;
    }

    const timer = setInterval(() => {
      setSectionRemainingSeconds((prev) => {
        const val = prev[currentSectionForTimer] ?? 0;
        if (val <= 1) {
          clearInterval(timer);
          return { ...prev, [currentSectionForTimer]: 0 };
        }
        return { ...prev, [currentSectionForTimer]: val - 1 };
      });
      setRemainingSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [
    submittedResult,
    isLiveTeachingMode,
    isReviewMode,
    isCurrentSectionStarted,
    isCurrentSectionCompleted,
    currentSectionForTimer,
    hasFullChoukaiAudio,
    sectionRemainingSeconds,
    finalizeSection,
  ]);

  const handleResumeChoukaiAudio = useCallback(() => {
    const audioEl = choukaiFullAudioRef.current;
    if (!audioEl) {
      toast.error(
        tr(
          "Không tìm thấy trình phát âm thanh. Hãy tải lại trang hoặc kiểm tra file nghe.",
          "Audio player not ready. Please reload or check the audio file.",
          "音声プレーヤーが見つかりません。再読み込みしてください。"
        )
      );
      return;
    }
    setChoukaiAudioStarted(true);
    setStartedSections((prev) => ({ ...prev, choukai: true }));

    // Seek to saved position if returning after back/refresh (prevents resetting to 0)
    if (
      choukaiAudioCurrentSec > 1 &&
      audioEl.currentTime < choukaiAudioCurrentSec - 1 &&
      (!Number.isFinite(audioEl.duration) || choukaiAudioCurrentSec < audioEl.duration)
    ) {
      try {
        audioEl.currentTime = choukaiAudioCurrentSec;
      } catch {
        // will seek on loadedmetadata
      }
    }

    audioEl
      .play()
      .then(() => setChoukaiAudioPlaying(true))
      .catch(() => {
        toast.error(
          tr(
            "Không thể phát file nghe. Hãy kiểm tra kết nối mạng hoặc bấm lại nút Tiếp tục phát.",
            "Could not play audio. Check your connection or click Resume Audio again.",
            "音声を再生できませんでした。接続を確認してもう一度再生ボタンを押してください。"
          )
        );
      });
  }, [choukaiAudioCurrentSec, tr]);

  const handleStartSection = (sec: ExamSectionId) => {
    if (submittedResult || isLiveTeachingMode || isReviewMode) return;
    if (completedSections[sec]) return;
    setStartedSections((prev) => ({ ...prev, [sec]: true }));

    if (sec === "choukai" && hasFullChoukaiAudio) {
      setChoukaiAudioStarted(true);
      const audioEl = choukaiFullAudioRef.current;
      if (audioEl) {
        if (
          choukaiAudioCurrentSec > 1 &&
          audioEl.currentTime < choukaiAudioCurrentSec - 1
        ) {
          try {
            audioEl.currentTime = choukaiAudioCurrentSec;
          } catch {
            // ignore
          }
        }
        audioEl
          .play()
          .then(() => setChoukaiAudioPlaying(true))
          .catch(() => {
            toast.info(
              tr(
                "Trình duyệt chặn tự động phát. Hãy bấm nút «Tiếp tục phát» màu tím ngay bên dưới.",
                "Autoplay blocked by browser. Click the purple «Resume Audio» button below.",
                "自動再生がブロックされました。下の「再生を再開」ボタンを押してください。"
              )
            );
          });
      }
    }
  };

  const handleSwitchSection = (sec: ExamSectionId) => {
    if (
      !isLiveTeachingMode &&
      currentSectionForTimer === "choukai" &&
      sec !== "choukai" &&
      choukaiAudioPlaying
    ) {
      toast.warning(
        tr(
          "Băng nghe JLPT đang phát liên tục — vui lòng nghe hết phần 聴解 trước khi chuyển phần!",
          "JLPT listening audio is currently playing — please finish Listening before switching sections!",
          "聴解音声を再生中です。終了してから他のパートへ移動してください！"
        )
      );
      return;
    }
    const firstIdxInSec = orderedQuestions.findIndex(
      (q) => inferQuestionSection(q) === sec
    );
    if (firstIdxInSec >= 0) setActiveIndex(firstIdxInSec);
  };

  // Select standard answer (locked if section is completed or not started)
  const handleSelectOption = (questionId: string, optionIdx: number) => {
    if (submittedResult) return;
    const q = orderedQuestions.find((item) => item.id === questionId);
    if (!isLiveTeachingMode && q) {
      const sec = inferQuestionSection(q);
      if (completedSections[sec]) {
        toast.info(
          tr(
            "Phần thi này đã hết giờ và được chốt đáp án.",
            "This section is completed and locked.",
            "このパートは終了しているため変更できません。"
          )
        );
        return;
      }
      if (!startedSections[sec]) {
        setStartedSections((prev) => ({ ...prev, [sec]: true }));
      }
    }
    setAnswers((prev) => ({ ...prev, [questionId]: optionIdx }));
  };

  // Toggle flag for review
  const handleToggleFlag = (questionId: string) => {
    if (submittedResult) return;
    setFlagged((prev) => ({ ...prev, [questionId]: !prev[questionId] }));
  };

  // Interactive Star (★) slot filler
  const handleStarWordClick = (q: TestQuestion, optIdx: number) => {
    if (submittedResult) return;
    if (!isLiveTeachingMode) {
      const sec = inferQuestionSection(q);
      if (completedSections[sec]) {
        toast.info(
          tr(
            "Phần thi này đã hết giờ và được chốt đáp án.",
            "This section is completed and locked.",
            "このパートは終了しているため変更できません。"
          )
        );
        return;
      }
      if (!startedSections[sec]) {
        setStartedSections((prev) => ({ ...prev, [sec]: true }));
      }
    }
    const starIdx = q.starSlotIndex ?? 2;
    const currentSlots = starSlots[q.id] ?? [null, null, null, null];

    // If already placed in a slot, remove it from that slot
    const existingPos = currentSlots.indexOf(optIdx);
    const nextSlots = [...currentSlots];
    if (existingPos !== -1) {
      nextSlots[existingPos] = null;
    } else {
      // Place in first empty slot, or overwrite the ★ slot if all 4 are filled
      const firstEmpty = nextSlots.findIndex((s) => s === null);
      if (firstEmpty !== -1) {
        nextSlots[firstEmpty] = optIdx;
      } else {
        nextSlots[starIdx] = optIdx;
      }
    }

    setStarSlots((prev) => ({ ...prev, [q.id]: nextSlots }));

    // Whatever word is inside the ★ slot becomes the selected answer for this question
    const starAnswer = nextSlots[starIdx];
    if (starAnswer !== null && starAnswer !== undefined) {
      setAnswers((prev) => ({ ...prev, [q.id]: starAnswer }));
    } else {
      // Also allow direct selection if user clicked a word block
      setAnswers((prev) => ({ ...prev, [q.id]: optIdx }));
    }
  };

  const handleResetStarSlots = (q: TestQuestion) => {
    if (submittedResult) return;
    setStarSlots((prev) => ({ ...prev, [q.id]: [null, null, null, null] }));
  };

  // Choukai Audio Playback with Play-Limit Enforcement
  const handlePlayChoukaiAudio = (q: TestQuestion) => {
    if (submittedResult) return;
    const limit = q.audioPlayLimit ?? 0; // 0 = unlimited
    const usedPlays = audioPlays[q.id] ?? 0;

    if (playingQuestionId === q.id) {
      // Pause current playback without consuming another play
      if (audioTimerRef.current) {
        clearInterval(audioTimerRef.current);
        audioTimerRef.current = null;
      }
      setPlayingQuestionId(null);
      return;
    }

    if (limit > 0 && usedPlays >= limit) {
      toast.error(
        tr(
          `Bạn đã sử dụng hết ${limit}/${limit} lượt nghe cho phép của câu hỏi này.`,
          `You have reached the maximum ${limit}/${limit} audio plays allowed for this item.`,
          `この問題の再生回数上限（${limit}/${limit}回）に達しました。`
        )
      );
      return;
    }

    // Increment play count when starting a new playback
    setAudioPlays((prev) => ({ ...prev, [q.id]: usedPlays + 1 }));
    setPlayingQuestionId(q.id);
    setAudioProgress(0);

    const durationSec = q.audioDurationSec || 20;
    let step = 0;
    if (audioTimerRef.current) clearInterval(audioTimerRef.current);
    audioTimerRef.current = setInterval(() => {
      step += 1;
      const pct = Math.min(100, Math.round((step / durationSec) * 100));
      setAudioProgress(pct);
      if (pct >= 100) {
        if (audioTimerRef.current) clearInterval(audioTimerRef.current);
        audioTimerRef.current = null;
        setPlayingQuestionId(null);
      }
    }, 450);
  };

  const effectiveAudioSec = choukaiAudioCurrentSec - scriptOffsetSec;
  const activeCueId =
    choukaiTranscript.find(
      (c) => effectiveAudioSec >= c.startSec && effectiveAudioSec < c.endSec
    )?.id ?? null;

  useEffect(() => {
    if (activeCueId && showSyncedScript && activeCueRef.current) {
      activeCueRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [activeCueId, showSyncedScript]);

  const handleSeekChoukaiTo = useCallback((targetSec: number, linkedQuestionId?: string) => {
    const audioEl = choukaiFullAudioRef.current;
    setChoukaiAudioStarted(true);
    setChoukaiAudioCurrentSec(targetSec);
    if (audioEl) {
      try {
        audioEl.currentTime = targetSec;
      } catch {
        // ignore
      }
      audioEl
        .play()
        .then(() => setChoukaiAudioPlaying(true))
        .catch(() => {});
    }
    if (linkedQuestionId) {
      const targetIdx = orderedQuestions.findIndex((q) => q.id === linkedQuestionId);
      if (targetIdx >= 0) setActiveIndex(targetIdx);
    }
  }, [orderedQuestions]);

  const canUseInteractiveChoukaiControls =
    isLiveTeachingMode || Boolean(sectionResults.choukai) || isReviewMode;

  const activeQuestion = orderedQuestions[activeIndex] ?? orderedQuestions[0];
  const questionNumberMap = buildQuestionNumberMap(orderedQuestions);
  const sectionOrder: ExamSectionId[] = ["goi", "bunpou_dokkai", "choukai"];
  const presentSections = sectionOrder.filter((sec) =>
    orderedQuestions.some((q) => inferQuestionSection(q) === sec)
  );
  const activeSection: ExamSectionId = activeQuestion
    ? inferQuestionSection(activeQuestion)
    : presentSections[0] || "goi";
  const activeSectionItems = orderedQuestions
    .map((q, idx) => ({ q, idx, meta: questionNumberMap[q.id] }))
    .filter((item) => item.meta?.section === activeSection);
  const activeNumMeta = activeQuestion ? questionNumberMap[activeQuestion.id] : undefined;

  const answeredCount = orderedQuestions.filter(
    (q) => answers[q.id] !== undefined
  ).length;
  const flaggedCount = orderedQuestions.filter((q) => flagged[q.id]).length;
  const progressPercent = Math.round(
    (answeredCount / Math.max(1, orderedQuestions.length)) * 100
  );

  // Helper to determine a unified Dokkai passage key so all questions sharing the same passage
  // (by explicit passageGroupId, shared poster image URL, or identical passage text) render in one box.
  const getDokkaiPassageKey = (q: TestQuestion | undefined): string | null => {
    if (!q || q.type !== "dokkai") return null;
    if (q.passageGroupId?.trim()) return `gid:${q.passageGroupId.trim()}`;
    if (q.passageImageUrl?.trim()) return `img:${q.passageImageUrl.trim()}`;
    const normText = (q.passageText || "").replace(/\s+/g, "").slice(0, 120);
    if (normText.length >= 24) return `txt:${normText}`;
    return `solo:${q.id}`;
  };

  // Group child questions if active question is Dokkai
  const activeDokkaiKey = getDokkaiPassageKey(activeQuestion);
  const dokkaiGroupQuestions =
    activeQuestion?.type === "dokkai" && activeDokkaiKey
      ? orderedQuestions.filter((q) => getDokkaiPassageKey(q) === activeDokkaiKey)
      : [activeQuestion];
  const dokkaiGroupIndices = dokkaiGroupQuestions
    .map((dq) => orderedQuestions.findIndex((item) => item.id === dq.id))
    .filter((i) => i >= 0);
  const groupFirstIndex =
    activeQuestion?.type === "dokkai" && dokkaiGroupIndices.length > 0
      ? Math.min(...dokkaiGroupIndices)
      : activeIndex;
  const groupLastIndex =
    activeQuestion?.type === "dokkai" && dokkaiGroupIndices.length > 0
      ? Math.max(...dokkaiGroupIndices)
      : activeIndex;

  /* ==================================================================
   * LOADING / ERROR STATE FOR STUDENT REVIEW MODE
   * ================================================================== */
  if (isReviewMode && isLoadingReview && !submittedResult) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm font-semibold text-slate-600">
        {tr("Đang tải lại bài làm và đáp án của bạn...", "Loading your graded exam review...", "採点結果と解答を読み込み中...")}
      </div>
    );
  }

  if (isReviewMode && reviewError && !submittedResult) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center space-y-3">
        <p className="text-sm font-bold text-rose-800">{reviewError}</p>
        <Link
          href="/portal/tests"
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#135E36] px-4 py-2 text-xs font-bold text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {tr("Quay lại danh sách đề thi", "Back to Tests", "試験一覧へ戻る")}
        </Link>
      </div>
    );
  }

  /* ==================================================================
   * VIEW 1: POST-SUBMISSION RESULT & DETAILED REVIEW SCREEN
   * ================================================================== */
  if (submittedResult) {
    return (
      <div className="space-y-6 pb-16">
        {reviewedStudentInfo && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-5 py-3.5 text-xs font-extrabold text-[#135E36]">
            <span className="inline-flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              {tr(
                `Đang xem chi tiết bài làm của học viên: ${reviewedStudentInfo.name} (${reviewedStudentInfo.code})`,
                `Reviewing student attempt: ${reviewedStudentInfo.name} (${reviewedStudentInfo.code})`,
                `受講生の解答詳細を表示中：${reviewedStudentInfo.name}（${reviewedStudentInfo.code}）`
              )}
            </span>
            <Link
              href={`/portal/gradebook?testId=${test.id}`}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-[#135E36] hover:bg-emerald-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {tr("Quay lại Sổ điểm", "Back to Gradebook", "成績表へ戻る")}
            </Link>
          </div>
        )}
        {/* Top Result Banner with Shinme Mascot ("Cố lên! ♡") */}
        <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm">
          <div
            className={`px-6 py-3 text-xs font-extrabold text-white ${
              submittedResult.passed ? "bg-[#135E36]" : "bg-amber-700"
            }`}
          >
            {submittedResult.passed
              ? tr("🎉 CHÚC MỪNG! BẠN ĐÃ VƯỢT QUA BÀI KIỂM TRA TIẾNG NHẬT JLPT", "🎉 CONGRATULATIONS! YOU PASSED THE JLPT JAPANESE EXAM", "🎉 おめでとうございます！JLPT模擬試験に合格しました")
              : tr("🌱 CHƯA ĐẠT ĐIỂM CHUẨN — HÃY XEM KỸ LỜI GIẢI CỦA SENSEI ĐỂ PHỤC THÙ NHÉ!", "🌱 PASS MARK NOT MET — REVIEW SENSEI'S EXPLANATIONS BELOW!", "🌱 合格点まであと一歩 — 下の解説をしっかり復習しましょう！")}
          </div>

          <div className="grid items-center gap-6 p-6 lg:grid-cols-12">
            {/* Score Summary */}
            <div className="space-y-4 lg:col-span-8">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-lg bg-[#135E36] px-2.5 py-1 font-mono text-xs font-bold text-white">
                  {test.code}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-extrabold ${
                    submittedResult.passed
                      ? "bg-[#6CC24A]/20 text-[#135E36]"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {submittedResult.passed ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-[#135E36]" />
                      {tr("KẾT QUẢ: ĐẠT (GOUKAKU 合格)", "RESULT: PASSED (GOUKAKU 合格)", "判定：合格")}
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-4 w-4 text-rose-700" />
                      {tr(`KẾT QUẢ: CHƯA ĐẠT (Cần ${test.passScore} điểm)`, `RESULT: NOT PASSED (Needs ${test.passScore} pts)`, `判定：不合格（合格ライン ${test.passScore}点）`)}
                    </>
                  )}
                </span>
              </div>

              <div>
                <h1 className="text-2xl font-extrabold text-slate-900">
                  {test.title}
                </h1>
                <p className="mt-1 font-jp text-sm font-bold text-[#135E36]">
                  <FuriganaText text={test.titleJa} />
                </p>
              </div>

              {/* 4 Score KPI Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
                  <p className="text-xs font-bold text-slate-500">{tr("Tổng điểm", "Total Score", "合計得点")}</p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-[#135E36]">
                    {submittedResult.score}
                    <span className="text-sm font-semibold text-slate-500">
                      /{submittedResult.totalPoints}
                    </span>
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-[#FAF8F2] p-3.5">
                  <p className="text-xs font-bold text-slate-500">{tr("Số câu đúng", "Correct Answers", "正答数")}</p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {submittedResult.correctCount}
                    <span className="text-sm font-semibold text-slate-500">
                      /{orderedQuestions.length} {tr("câu", "items", "問")}
                    </span>
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-[#FAF8F2] p-3.5">
                  <p className="text-xs font-bold text-slate-500">
                    {tr("Thời gian hoàn thành", "Completion Time", "所要時間")}
                  </p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {formatMMSS(submittedResult.durationSeconds)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-[#FAF8F2] p-3.5">
                  <p className="text-xs font-bold text-slate-500">{tr("Điểm chuẩn", "Pass Mark", "合格基準")}</p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-[#135E36]">
                    {presentSections.length === 3 ? getJLPTPassMark(test.level) : test.passScore}
                    {tr("đ", "pts", "点")}
                  </p>
                </div>
              </div>

              {/* 3-BUCKET OFFICIAL JLPT BREAKDOWN (Goi+Bunpou /60 · Dokkai /60 · Choukai /60 -> Total 180) */}
              {(submittedResult.jlptScores || submittedResult.sectionResults) && (
                <div className="space-y-3 rounded-2xl border border-emerald-200/80 bg-[#FAF8F2] p-4">
                  <p className="text-xs font-extrabold text-[#135E36]">
                    {tr(
                      "Bảng điểm ước tính chuẩn JLPT (言語知識 Goi+Ngữ pháp 60đ · 読解 60đ · 聴解 60đ · Tổng 180đ · Điểm liệt 19/60)",
                      "Official JLPT Scaled Breakdown (Language Knowledge 60 · Reading 60 · Listening 60 · Total 180 · Min 19/60)",
                      "JLPT公式配点 推定得点内訳（言語知識 60点・読解 60点・聴解 60点・合計180点・基準点19点）"
                    )}
                  </p>
                  {submittedResult.jlptScores && (
                    <div className="grid gap-3 md:grid-cols-3">
                      {(
                        [
                          {
                            key: "lang",
                            label: tr("言語知識 (Từ vựng + Ngữ pháp)", "Language Knowledge (Goi + Bunpou)", "言語知識（文字・語彙・文法）"),
                            data: submittedResult.jlptScores.langKnowledge,
                          },
                          {
                            key: "read",
                            label: tr("読解 (Đọc hiểu)", "Reading (Dokkai)", "読解"),
                            data: submittedResult.jlptScores.reading,
                          },
                          {
                            key: "listen",
                            label: tr("聴解 (Nghe hiểu)", "Listening (Choukai)", "聴解"),
                            data: submittedResult.jlptScores.listening,
                          },
                        ] as const
                      ).map((bucket) => (
                        <div
                          key={bucket.key}
                          className={`rounded-xl border bg-white p-3.5 ${
                            bucket.data
                              ? bucket.data.passedSection
                                ? "border-emerald-200"
                                : "border-rose-200"
                              : "border-slate-200"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-jp text-xs font-extrabold text-slate-800">
                              {bucket.label}
                            </span>
                            {bucket.data ? (
                              <span
                                className={`rounded-full px-2 py-0.5 font-mono text-xs font-extrabold ${
                                  bucket.data.passedSection
                                    ? "bg-emerald-50 text-[#135E36]"
                                    : "bg-rose-50 text-rose-700"
                                }`}
                              >
                                {bucket.data.scaledScore}/60
                              </span>
                            ) : (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-500">
                                --/60
                              </span>
                            )}
                          </div>
                          {bucket.data && (
                            <p className="mt-1 text-xs text-slate-500">
                              {tr(
                                `Đúng ${bucket.data.correctCount}/${bucket.data.totalQuestions} câu · ${
                                  bucket.data.passedSection ? "Qua điểm liệt (≥19)" : "Dưới điểm liệt (<19)"
                                }`,
                                `${bucket.data.correctCount}/${bucket.data.totalQuestions} correct · ${
                                  bucket.data.passedSection ? "Passed min (≥19)" : "Below min (<19)"
                                }`,
                                `正答 ${bucket.data.correctCount}/${bucket.data.totalQuestions}問・${
                                  bucket.data.passedSection ? "基準点達成" : "基準点未満"
                                }`
                              )}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedResult(null);
                    setSectionResults({});
                    setJlptScores(null);
                    setCompletedSections({});
                    setStartedSections({});
                    setStartNewAttemptFlag(true);
                    setAnswers({});
                    setFlagged({});
                    setAudioPlays({});
                    setStarSlots({});
                    setRemainingSeconds(test.durationMinutes * 60);
                    setSectionRemainingSeconds(initialSectionSeconds);
                    setChoukaiAudioStarted(false);
                    setChoukaiAudioPlaying(false);
                    setChoukaiAudioCurrentSec(0);
                    setActiveIndex(0);
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#135E36] px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#0f4a2a]"
                >
                  <RotateCcw className="h-4 w-4 text-[#6CC24A]" />
                  {tr("Làm lượt thi mới", "Start New Attempt", "新しく受験する")}
                </button>

                <Link
                  href="/portal/gradebook"
                  className="inline-flex items-center gap-2 rounded-xl border border-[#135E36]/20 bg-[#FAF8F2] px-4 py-2.5 text-xs font-bold text-[#135E36] hover:bg-emerald-50"
                >
                  <BarChart3 className="h-4 w-4" />
                  {tr("Xem Bảng điểm lớp & Phân tích câu sai", "View Gradebook & Error Analysis", "成績表・誤答分析を見る")}
                </Link>

                <Link
                  href="/portal/tests"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-4 w-4" />
                  {tr("Về danh sách bài thi", "Back to Exam List", "試験一覧へ戻る")}
                </Link>
              </div>
            </div>

            {/* Encouraging Shinme Mascot Illustration ("Cố lên! ♡") */}
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#6CC24A]/40 bg-[#FAF8F2] p-5 text-center lg:col-span-4">
              <div className="relative mb-3">
                <div className="overflow-hidden rounded-2xl border-2 border-[#6CC24A] bg-white p-1.5 shadow-sm">
                  <Image
                    src="/brand/shinme-mascot.jpg"
                    alt="Shinme Mascot cheering Cố lên!"
                    width={140}
                    height={140}
                    className="h-32 w-32 rounded-xl object-cover"
                  />
                </div>
                <span className="absolute -top-2.5 -right-3 rounded-full bg-[#135E36] px-3 py-1 text-xs font-extrabold text-white shadow">
                  {tr("Cố lên! ♡", "Ganbatte! ♡", "がんばって！♡")}
                </span>
              </div>
              <p className="font-jp text-xs font-bold text-[#135E36]">
                <FuriganaText text="一歩[いっぽ]ずつ、着実[ちゃくじつ]に！" />
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                {submittedResult.passed
                  ? tr(
                      "Tuyệt vời lắm! Hãy đọc lại giải thích chi tiết bên dưới để nhớ sâu hơn các cấu trúc ngữ pháp N3 nhé!",
                      "Fantastic job! Review Sensei's detailed explanations below to cement your knowledge!",
                      "素晴らしいです！下の解説を見直して、さらに知識を定着させましょう！"
                    )
                  : tr(
                      "Đừng nản lòng nhé! Mỗi câu sai hôm nay là một điểm ngữ pháp bạn sẽ không bao giờ quên trong kỳ thi JLPT thật!",
                      "Don't be discouraged! Every mistake today turns into solid mastery for the real JLPT test!",
                      "落ち込まないで！今日のミスは本番のJLPTで確実に得点できる力になります！"
                    )}
              </p>
            </div>
          </div>
        </div>

        {/* Question-by-Question Review Section */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-extrabold text-slate-900">
              {tr(
                `Chi tiết đáp án & Lời giải từ Sensei (${orderedQuestions.length} câu)`,
                `Detailed Answers & Sensei Explanations (${orderedQuestions.length} items)`,
                `解答詳細・講師解説（全${orderedQuestions.length}問）`
              )}
            </h2>
            <span className="text-xs font-semibold text-slate-500">
              {tr("So sánh lựa chọn của bạn với đáp án chuẩn", "Compare your choices against standard solutions", "あなたの解答と正解を比較")}
            </span>
          </div>

          {orderedQuestions.map((q, idx) => {
            const studentChoice = answers[q.id];
            const isCorrect = studentChoice === q.correctIndex;
            const optionLetters = ["1", "2", "3", "4"];
            const qMeta = questionNumberMap[q.id];
            const displayNum = qMeta?.localNumber ?? idx + 1;
            const secMeta = qMeta ? EXAM_SECTION_META[qMeta.section] : null;
            const prevQ = idx > 0 ? orderedQuestions[idx - 1] : undefined;
            const sameDokkaiAsPrev =
              q.type === "dokkai" &&
              prevQ?.type === "dokkai" &&
              getDokkaiPassageKey(q) === getDokkaiPassageKey(prevQ);

            return (
              <div
                key={q.id}
                className={`rounded-2xl border bg-white p-6 shadow-sm ${
                  isCorrect ? "border-emerald-200" : "border-rose-200"
                }`}
              >
                {/* Header */}
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-extrabold text-white ${
                        isCorrect ? "bg-[#135E36]" : "bg-rose-600"
                      }`}
                    >
                      {isCorrect ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#6CC24A]" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                      {tr(`Câu ${displayNum}`, `Question ${displayNum}`, `問${displayNum}`)} • {isCorrect ? `+${q.points}${tr("đ", "pts", "点")}` : `0/${q.points}${tr("đ", "pts", "点")}`}
                    </span>
                    {secMeta && (
                      <span className="rounded-full bg-[#135E36]/10 px-2.5 py-0.5 font-jp text-xs font-bold text-[#135E36]">
                        {secMeta.labelJa}
                      </span>
                    )}
                    <span className="rounded-full bg-slate-100 px-3 py-0.5 text-xs font-bold text-slate-700">
                      {q.mondaiLabel}
                    </span>
                    <span className="text-xs font-bold text-[#135E36]">
                      • {q.grammarPoint}
                    </span>
                  </div>

                  <span
                    className={`text-xs font-extrabold ${
                      isCorrect ? "text-[#135E36]" : "text-rose-700"
                    }`}
                  >
                    {studentChoice === undefined
                      ? tr("Bỏ trống (Chưa chọn)", "Skipped (Unanswered)", "未回答")
                      : isCorrect
                        ? tr("Trả lời chính xác", "Correct answer", "正解")
                        : tr(
                            `Bạn chọn ${optionLetters[studentChoice]} • Đáp án đúng: ${optionLetters[q.correctIndex]}`,
                            `You chose ${optionLetters[studentChoice]} • Correct: ${optionLetters[q.correctIndex]}`,
                            `あなたの解答: ${optionLetters[studentChoice]} • 正解: ${optionLetters[q.correctIndex]}`
                          )}
                  </span>
                </div>

                {/* Dokkai Passage snippet if applicable (deduplicated when consecutive questions share the same passage) */}
                {q.type === "dokkai" && (q.passageImageUrl || q.passageText) && (
                  sameDokkaiAsPrev ? (
                    <div className="mb-3 inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-1 text-xs font-bold text-sky-900">
                      <FileText className="h-3.5 w-3.5 text-sky-700" />
                      {tr(
                        "Chung bài đọc hiểu / áp phích phía trên",
                        "Same reading passage / poster as above",
                        "上の読解本文・ポスターと共通"
                      )}
                    </div>
                  ) : (
                    <div className="mb-4 rounded-xl border border-sky-200/80 bg-[#FAF8F2] p-4">
                      {q.passageTitle && (
                        <p className="mb-1.5 font-jp text-xs font-bold text-[#135E36]">
                          <FuriganaText text={q.passageTitle} />
                        </p>
                      )}
                      {q.passageImageUrl && (
                        <div className="mb-3">
                          <button
                            type="button"
                            onClick={() => setZoomedPosterUrl(q.passageImageUrl || null)}
                            className="group relative block w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-2 text-left"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={q.passageImageUrl}
                              alt={q.passageTitle || "JLPT Information Retrieval Poster"}
                              className="max-h-96 w-full rounded-lg object-contain"
                            />
                            <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-full bg-slate-900/80 px-3 py-1 text-xs font-bold text-white shadow-sm">
                              <ZoomIn className="h-3.5 w-3.5" />
                              {lang === "vi" ? "Phóng to ảnh" : lang === "ja" ? "画像を拡大" : "Zoom Image"}
                            </span>
                          </button>
                        </div>
                      )}
                      {q.passageText && (
                        <div className="whitespace-pre-line font-jp text-xs leading-relaxed text-slate-700">
                          <FuriganaText text={q.passageText} />
                        </div>
                      )}
                    </div>
                  )
                )}

                {/* Question Prompt */}
                <div className="mb-3 font-jp text-base font-bold text-slate-900">
                  <FuriganaText text={q.prompt} />
                </div>

                {/* Star sentence full solution */}
                {q.type === "star" && (
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 font-jp text-sm text-amber-950">
                    <span className="mr-2 text-xs font-extrabold text-amber-800">
                      {tr("Câu sắp xếp hoàn chỉnh:", "Complete sentence:", "完成した文：")}
                    </span>
                    <FuriganaText text={q.starPrefix || ""} />{" "}
                    {(q.starCorrectOrder ?? [0, 1, 2, 3]).map((optIndex, slotIdx) => {
                      const isStarSlot = (q.starSlotIndex ?? 2) === slotIdx;
                      return (
                        <span
                          key={slotIdx}
                          className={`mx-1 inline-flex items-center gap-1 rounded-lg px-2.5 py-0.5 text-xs font-bold ${
                            isStarSlot
                              ? "border border-amber-500 bg-amber-200 text-amber-950"
                              : "bg-white text-slate-800"
                          }`}
                        >
                          {isStarSlot && <Star className="h-3 w-3 fill-amber-600 text-amber-600" />}
                          <FuriganaText text={q.options[optIndex]} />
                        </span>
                      );
                    })}{" "}
                    <FuriganaText text={q.starSuffix || ""} />
                  </div>
                )}

                {/* 4 Options Comparison */}
                <div className="mb-4 grid gap-2.5 sm:grid-cols-2">
                  {q.options.map((opt, optIdx) => {
                    const isCorrectOpt = q.correctIndex === optIdx;
                    const isStudentOpt = studentChoice === optIdx;

                    let cardStyle =
                      "border-slate-200 bg-slate-50/60 text-slate-700";
                    if (isCorrectOpt) {
                      cardStyle =
                        "border-[#135E36] bg-emerald-50 font-bold text-[#135E36]";
                    } else if (isStudentOpt && !isCorrectOpt) {
                      cardStyle =
                        "border-rose-400 bg-rose-50 font-bold text-rose-800";
                    }

                    return (
                      <div
                        key={optIdx}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-jp text-sm ${cardStyle}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/90 font-mono text-xs font-extrabold shadow-2xs">
                            {optionLetters[optIdx]}
                          </span>
                          <FuriganaText text={opt} />
                        </div>

                        <div className="flex shrink-0 items-center gap-1 text-xs font-sans font-bold">
                          {isCorrectOpt && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#135E36] px-2 py-0.5 text-xs text-white">
                              <CheckCircle2 className="h-3 w-3 text-[#6CC24A]" />
                              {tr("Đáp án đúng", "Correct", "正解")}
                            </span>
                          )}
                          {isStudentOpt && !isCorrectOpt && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-2 py-0.5 text-xs text-white">
                              <XCircle className="h-3 w-3" />
                              {tr("Bạn đã chọn", "Your choice", "あなたの解答")}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Choukai Transcript Reveal (if audioScript exists) */}
                {q.type === "choukai" && q.audioScript && q.audioScript.length > 0 && (
                  <div className="mb-3 rounded-xl border border-purple-200 bg-purple-50/40 p-3.5">
                    <p className="mb-2 text-xs font-extrabold text-purple-900">
                      {tr("🎧 Script Hội thoại Nghe hiểu (Choukai Transcript):", "🎧 Listening Audio Transcript (Choukai):", "🎧 聴解スクリプト：")}
                    </p>
                    <div className="space-y-2">
                      {q.audioScript.map((line, lIdx) => (
                        <div
                          key={lIdx}
                          className="rounded-lg bg-white px-3 py-2 text-xs"
                        >
                          <p className="font-jp font-bold text-[#135E36]">
                            <FuriganaText text={line.speaker} />:{" "}
                            <span className="font-normal text-slate-900">
                              <FuriganaText text={line.textJa} />
                            </span>
                          </p>
                          <p className="mt-0.5 text-slate-500">→ {line.textVi}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Sensei's Detailed Explanation */}
                <div className="rounded-xl border border-[#135E36]/20 bg-[#FAF8F2] p-4">
                  <p className="mb-1 flex items-center gap-1.5 text-xs font-extrabold text-[#135E36]">
                    <Sparkles className="h-3.5 w-3.5" />
                    {tr("Giải thích đáp án từ Sensei:", "Explanation from Sensei:", "講師による解説：")}
                  </p>
                  <p className="font-jp text-sm leading-relaxed text-slate-800">
                    <FuriganaText text={q.explanation} />
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {zoomedPosterUrl && (
          <Dialog open={true} onOpenChange={(open) => !open && setZoomedPosterUrl(null)}>
            <DialogContent className="max-w-5xl p-3 sm:p-5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <DialogTitle className="text-sm font-extrabold text-shinme-ink">
                  {lang === "vi" ? "Xem phóng to áp phích (情報検索)" : lang === "ja" ? "ポスター拡大表示（情報検索）" : "Poster Zoom View (Information Retrieval)"}
                </DialogTitle>
                <button
                  type="button"
                  onClick={() => setZoomedPosterUrl(null)}
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-[82vh] overflow-auto rounded-xl border border-slate-200 bg-white p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={zoomedPosterUrl}
                  alt="JLPT Information Retrieval Poster Zoomed"
                  className="mx-auto w-full rounded-lg object-contain"
                />
              </div>
            </DialogContent>
          </Dialog>
        )}
      </div>
    );
  }

  /* ==================================================================
   * VIEW 2: ACTIVE EXAM ROOM (STICKY HEADER, NAVIGATOR & MONDAI ENGINE)
   * ================================================================== */
  const isLowTime = isCurrentSectionStarted && !isCurrentSectionCompleted && activeSectionRemaining <= 180;

  return (
    <div className="space-y-5 pb-16">
      {/* STICKY EXAM HEADER */}
      <div className="sticky top-0 z-30 rounded-2xl border border-slate-200/90 bg-white/95 p-4 shadow-md backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-4">
          {/* Exam Title & Auto-save indicator */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-[#135E36] px-2 py-0.5 font-mono text-xs font-bold text-white">
                {test.code}
              </span>
              <h1 className="text-sm font-extrabold text-slate-900 sm:text-base">
                {test.title}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-[#135E36]">
                <ShieldCheck className="h-3.5 w-3.5" />
                {tr("Đã tự động lưu (localStorage)", "Auto-saved (localStorage)", "自動保存済み (localStorage)")}
              </span>
            </div>
            {restoredFromStorage && (
              <p className="text-xs font-semibold text-amber-700">
                {tr(
                  "⚡ Đã khôi phục tiến độ bài làm trước đó của bạn (F5 không mất bài).",
                  "⚡ Restored your previous exam progress (safe against page refresh).",
                  "⚡ 前回の解答状況を復元しました（再読み込みしても消えません）。"
                )}
              </p>
            )}
          </div>

          {/* Countdown Timer & Submit CTA (or Sensei Live Teaching Mode controls) */}
          <div className="flex flex-wrap items-center gap-2.5">
            {isLiveTeachingMode ? (
              <>
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-extrabold text-[#135E36]">
                  <ShieldCheck className="h-4 w-4" />
                  {lang === "vi"
                    ? "Chế độ Chữa bài Live (Đã ẩn đáp án)"
                    : lang === "ja"
                      ? "解説ライブ表示（正解非表示）"
                      : "Live Teaching View (Answers Hidden)"}
                </span>
                <Link
                  href={`/portal/tests/create?editId=${test.id}`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
                >
                  {tr("Sửa đề thi", "Edit Exam", "テスト編集")}
                </Link>
                <Link
                  href="/portal/tests"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  {tr("Thoát", "Exit", "終了")}
                </Link>
              </>
            ) : (
              <>
                <div
                  className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 font-mono text-base font-extrabold ${
                    isLowTime
                      ? "animate-pulse border-rose-300 bg-rose-50 text-rose-700"
                      : "border-[#135E36]/20 bg-[#FAF8F2] text-[#135E36]"
                  }`}
                >
                  <Clock className="h-4 w-4" />
                  <span className="font-jp text-xs font-bold opacity-80">
                    {EXAM_SECTION_META[activeSection].labelJa}
                  </span>
                  <span>{formatMMSS(activeSectionRemaining)}</span>
                </div>

                {sectionResults[activeSection] ? (
                  <span className="inline-flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-extrabold text-[#135E36]">
                    <CheckCircle2 className="h-4 w-4" />
                    {activeSection === "choukai"
                      ? tr(
                          `Đã nộp 聴解: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions} câu (${sectionResults[activeSection]!.scaledScore}/60đ)`,
                          `Submitted 聴解: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions} (${sectionResults[activeSection]!.scaledScore}/60)`,
                          `提出済み 聴解: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions}問 (${sectionResults[activeSection]!.scaledScore}/60点)`
                        )
                      : tr(
                          `Đã nộp ${EXAM_SECTION_META[activeSection].labelJa}: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions} câu đúng`,
                          `Submitted ${EXAM_SECTION_META[activeSection].labelJa}: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions} correct`,
                          `提出済み ${EXAM_SECTION_META[activeSection].labelJa}: ${sectionResults[activeSection]!.correctCount}/${sectionResults[activeSection]!.totalQuestions}問正解`
                        )}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={isSubmittingSection}
                    onClick={() => handleSubmitSection(activeSection, "manual")}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#135E36] px-4 py-2.5 text-xs font-extrabold text-white shadow-sm transition hover:bg-[#0f4a2a] disabled:opacity-60"
                  >
                    <Send className="h-3.5 w-3.5 text-[#6CC24A]" />
                    {isSubmittingSection
                      ? tr("Đang chấm điểm...", "Grading...", "採点中...")
                      : tr(
                          `Nộp phần ${EXAM_SECTION_META[activeSection].labelJa} (${
                            activeSectionItems.filter((i) => answers[i.q.id] !== undefined).length
                          }/${activeSectionItems.length})`,
                          `Submit ${EXAM_SECTION_META[activeSection].labelJa} (${
                            activeSectionItems.filter((i) => answers[i.q.id] !== undefined).length
                          }/${activeSectionItems.length})`,
                          `${EXAM_SECTION_META[activeSection].labelJa}を提出 (${
                            activeSectionItems.filter((i) => answers[i.q.id] !== undefined).length
                          }/${activeSectionItems.length})`
                        )}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Progress Bar in #6CC24A */}
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-xs font-semibold text-slate-600">
            <span>
              {tr("Tiến độ hoàn thành:", "Exam Progress:", "解答進捗:")}{" "}
              <strong className="text-[#135E36]">
                {answeredCount}/{orderedQuestions.length} {tr("câu", "items", "問")} ({progressPercent}%)
              </strong>
            </span>
            <span>
              {tr("Đánh dấu xem lại:", "Flagged:", "見直しフラグ:")} <strong className="text-amber-700">{flaggedCount}</strong>
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-[#6CC24A] transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>

        {/* JLPT Section Switcher Tabs (1. 文字・語彙 / 2. 文法・読解 / 3. 聴解 — Free Order) */}
        {presentSections.length > 0 && (
          <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500">
                {tr(
                  "Chọn làm & nộp riêng từng phần (nay làm 1 phần, hôm sau làm tiếp phần khác vẫn lưu điểm — đủ 3 phần mới tính tổng /180):",
                  "Take & submit each section independently (each scored /60 — total /180 unlocks once all 3 are done):",
                  "パート別に独立受験・提出可能（各60点満点・全3パート完了で180点満点の総合得点を算出）："
                )}
              </span>
              {!isLiveTeachingMode && (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-0.5 font-mono text-xs font-extrabold text-[#135E36]">
                  {tr(
                    `Đã nộp ${presentSections.filter((s) => Boolean(sectionResults[s])).length}/${presentSections.length} phần`,
                    `Submitted ${presentSections.filter((s) => Boolean(sectionResults[s])).length}/${presentSections.length} sections`,
                    `提出済み ${presentSections.filter((s) => Boolean(sectionResults[s])).length}/${presentSections.length}パート`
                  )}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {presentSections.map((sec) => {
                const secMeta = EXAM_SECTION_META[sec];
                const secQs = orderedQuestions.filter((q) => inferQuestionSection(q) === sec);
                const secDone = secQs.filter((q) => answers[q.id] !== undefined).length;
                const isCurrentSec = sec === activeSection;
                const secRes = sectionResults[sec];
                const isSecCompleted = Boolean(completedSections[sec] || secRes);
                const secTimerVal = sectionRemainingSeconds[sec] ?? 0;

                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => handleSwitchSection(sec)}
                    className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-extrabold transition ${
                      isCurrentSec
                        ? "border-[#135E36] bg-[#135E36] text-white shadow-xs"
                        : isSecCompleted
                          ? "border-emerald-200 bg-emerald-50/70 text-[#135E36]"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:border-[#135E36]/40 hover:bg-emerald-50/50"
                    }`}
                  >
                    {isSecCompleted && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                    <span className="font-jp">{secMeta.shortLabel}</span>
                    {secRes ? (
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-xs font-extrabold ${
                          isCurrentSec
                            ? "bg-[#6CC24A]/30 text-white"
                            : sec === "choukai" && !secRes.passedSection
                              ? "bg-rose-100 text-rose-700"
                              : "bg-white text-[#135E36]"
                        }`}
                      >
                        {sec === "choukai"
                          ? `${secRes.scaledScore}/60`
                          : `${secRes.correctCount}/${secRes.totalQuestions} ${tr("câu", "Q", "問")}`}
                      </span>
                    ) : (
                      <>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                            isCurrentSec
                              ? "bg-white/20 text-white"
                              : "bg-white text-slate-600"
                          }`}
                        >
                          {secDone}/{secQs.length}
                        </span>
                        {!isLiveTeachingMode && (
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                              isCurrentSec
                                ? "bg-[#6CC24A]/30 text-white"
                                : "bg-slate-200/70 text-slate-700"
                            }`}
                          >
                            {formatMMSS(secTimerVal)}
                          </span>
                        )}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Per-Section Question Navigator Palette (Resets 1..N per section, and 1..K per Mondai for Choukai) */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          {activeSection === "choukai" ? (
            <div className="flex flex-wrap items-center gap-3">
              {Array.from(
                new Set(activeSectionItems.map((i) => i.meta?.mondaiGroupKey || "問題1"))
              ).map((mKey) => (
                <div key={mKey} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-purple-200/70 bg-purple-50/40 px-2.5 py-1.5">
                  <span className="mr-1 font-jp text-xs font-extrabold text-purple-900">
                    {mKey}
                  </span>
                  {activeSectionItems
                    .filter((i) => (i.meta?.mondaiGroupKey || "問題1") === mKey)
                    .map(({ q, idx, meta }) => {
                      const isCurrent = idx === activeIndex;
                      const isAnswered = answers[q.id] !== undefined;
                      const isFlagged = Boolean(flagged[q.id]);

                      let btnClass =
                        "border-slate-200 bg-white text-slate-700 hover:bg-slate-100";
                      if (isFlagged) {
                        btnClass = "border-amber-400 bg-amber-100 text-amber-900";
                      } else if (isAnswered) {
                        btnClass = "border-[#135E36] bg-[#135E36] text-white";
                      }

                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => setActiveIndex(idx)}
                          className={`relative flex h-7 w-8 items-center justify-center rounded-lg border font-mono text-xs font-extrabold transition ${btnClass} ${
                            isCurrent ? "ring-2 ring-[#6CC24A] ring-offset-1" : ""
                          }`}
                          title={`${mKey} · ${tr("Câu", "Q", "問")} ${meta?.localNumber ?? idx + 1}`}
                        >
                          {meta?.localNumber ?? idx + 1}
                          {isFlagged && (
                            <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
                          )}
                        </button>
                      );
                    })}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {activeSectionItems.map(({ q, idx, meta }) => {
                const isCurrent = idx === activeIndex;
                const isAnswered = answers[q.id] !== undefined;
                const isFlagged = Boolean(flagged[q.id]);

                let btnClass =
                  "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100";
                if (isFlagged) {
                  btnClass = "border-amber-400 bg-amber-100 text-amber-900";
                } else if (isAnswered) {
                  btnClass = "border-[#135E36] bg-[#135E36] text-white";
                }

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    className={`relative flex h-8 w-9 items-center justify-center rounded-lg border font-mono text-xs font-extrabold transition ${btnClass} ${
                      isCurrent ? "ring-2 ring-[#6CC24A] ring-offset-1" : ""
                    }`}
                    title={`${EXAM_SECTION_META[activeSection].labelJa} · ${tr("Câu", "Q", "問")} ${meta?.localNumber ?? idx + 1}: ${q.mondaiLabel}`}
                  >
                    {meta?.localNumber ?? idx + 1}
                    {isFlagged && (
                      <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Palette Legend */}
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-[#135E36]" /> {tr("Đã làm", "Answered", "解答済み")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm border border-slate-300 bg-slate-50" />{" "}
              {tr("Chưa làm", "Unanswered", "未解答")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm border border-amber-400 bg-amber-100" />{" "}
              {tr("Đánh dấu xem lại", "Flagged", "見直しフラグ")}
            </span>
          </div>
        </div>
      </div>

      {/* PERSISTENT FULL-LENGTH JLPT CHOUKAI AUDIO ELEMENT (kept mounted across questions) */}
      {hasFullChoukaiAudio && test.choukaiAudioUrl && (
        <audio
          ref={choukaiFullAudioRef}
          src={test.choukaiAudioUrl}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) {
              const rounded = Math.round(dur);
              setChoukaiAudioTotalSec(rounded);
              if (choukaiAudioCurrentSec > 1 && choukaiAudioCurrentSec < rounded) {
                try {
                  e.currentTarget.currentTime = choukaiAudioCurrentSec;
                } catch {
                  // ignore
                }
                setSectionRemainingSeconds((prev) => ({
                  ...prev,
                  choukai: Math.max(0, Math.ceil(rounded - choukaiAudioCurrentSec)),
                }));
              } else if (!startedSections.choukai && !completedSections.choukai) {
                setSectionRemainingSeconds((prev) => ({ ...prev, choukai: rounded }));
              }
            }
          }}
          onTimeUpdate={(e) => {
            const cur = e.currentTarget.currentTime;
            const dur = e.currentTarget.duration;
            if (Number.isFinite(cur)) setChoukaiAudioCurrentSec(cur);
            if (Number.isFinite(dur) && dur > 0) {
              const left = Math.max(0, Math.ceil(dur - cur));
              setSectionRemainingSeconds((prev) => ({ ...prev, choukai: left }));
            }
          }}
          onError={() => {
            setChoukaiAudioPlaying(false);
            toast.error(
              tr(
                "Không tải được file nghe Choukai. Hãy kiểm tra kết nối mạng hoặc báo Sensei kiểm tra lại link audio.",
                "Failed to load Choukai audio file. Check network or ask Sensei to verify the audio URL.",
                "聴解音声を読み込めませんでした。ネットワークまたは音声URLを確認してください。"
              )
            );
          }}
          onPlay={() => setChoukaiAudioPlaying(true)}
          onPause={() => setChoukaiAudioPlaying(false)}
          onEnded={() => {
            setChoukaiAudioPlaying(false);
            setSectionRemainingSeconds((prev) => ({ ...prev, choukai: 0 }));
            if (!isLiveTeachingMode && !submittedResult) {
              finalizeSection("choukai", "audio_end");
            }
          }}
          className="hidden"
        />
      )}

      {/* FULL CHOUKAI LISTENING STATUS BAR (always visible inside Choukai once started or returning after back/refresh) */}
      {hasFullChoukaiAudio &&
        activeSection === "choukai" &&
        (choukaiAudioStarted || startedSections.choukai || isLiveTeachingMode) && (
          <div className="rounded-2xl border border-purple-200 bg-purple-50/70 p-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-700 text-white">
                  <Headphones className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-xs font-extrabold text-purple-950">
                    {test.choukaiAudioName || tr("Băng nghe hoàn chỉnh JLPT (聴解)", "Full JLPT Listening Track (聴解)", "JLPT 聴解フル音声")}
                  </p>
                  <p className="text-xs text-purple-800">
                    {choukaiAudioPlaying
                      ? tr("Đang phát liên tục chuẩn JLPT (không tua lại) — tự động nộp phần nghe khi hết băng", "Playing continuously (no rewind) — auto-submits when finished", "連続再生中（巻き戻し不可）— 終了時に自動提出")
                      : completedSections.choukai
                        ? tr("File nghe đã kết thúc — phần 聴解 đã được nộp và chấm điểm.", "Audio finished — Listening section submitted.", "音声終了 — 聴解パート提出済み。")
                        : choukaiAudioCurrentSec > 1
                          ? tr(
                              `Băng nghe đang tạm dừng tại ${formatMMSS(choukaiAudioCurrentSec)} (sau khi thoát ra vào lại). Bấm «Tiếp tục phát» để nghe tiếp!`,
                              `Audio paused at ${formatMMSS(choukaiAudioCurrentSec)}. Click «Resume Audio» to continue!`,
                              `音声は ${formatMMSS(choukaiAudioCurrentSec)} で一時停止中です。「再生を再開」を押して続けてください！`
                            )
                          : tr("Nhấn «Phát băng nghe» để bắt đầu nghe âm thanh.", "Click «Play Audio» to start listening.", "「音声を再生」を押して開始してください。")}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                {!choukaiAudioPlaying && !completedSections.choukai && (
                  <button
                    type="button"
                    onClick={handleResumeChoukaiAudio}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-purple-700 px-4 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-purple-800"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {choukaiAudioCurrentSec > 1
                      ? tr(
                          `Tiếp tục phát (${formatMMSS(choukaiAudioCurrentSec)})`,
                          `Resume Audio (${formatMMSS(choukaiAudioCurrentSec)})`,
                          `再生を再開 (${formatMMSS(choukaiAudioCurrentSec)})`
                        )
                      : tr("Phát băng nghe", "Play Audio", "音声を再生")}
                  </button>
                )}
                {isLiveTeachingMode && choukaiAudioPlaying && (
                  <button
                    type="button"
                    onClick={() => choukaiFullAudioRef.current?.pause()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-purple-300 bg-white px-3 py-2 text-xs font-bold text-purple-900"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    {tr("Tạm dừng (Live)", "Pause (Live)", "一時停止")}
                  </button>
                )}
                <span className="rounded-xl border border-purple-200 bg-white px-3 py-1.5 font-mono text-xs font-extrabold text-purple-900">
                  {formatMMSS(choukaiAudioCurrentSec)} / {formatMMSS(choukaiAudioTotalSec)}
                </span>
              </div>
            </div>

            {canUseInteractiveChoukaiControls ? (
              <div className="mt-3 space-y-3">
                {/* Seekable Timeline for Sensei Live / Post-Submit Review */}
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, choukaiAudioTotalSec)}
                  value={Math.min(choukaiAudioTotalSec, Math.floor(choukaiAudioCurrentSec))}
                  onChange={(e) => handleSeekChoukaiTo(Number(e.target.value))}
                  aria-label="Seek Choukai Audio"
                  className="h-2 w-full cursor-pointer accent-purple-700"
                />

                {/* Mondai / Question Jump Pills */}
                {choukaiMarkers.length > 0 && (
                  <div className="rounded-xl border border-purple-200/70 bg-white/90 p-3">
                    <p className="mb-2 text-xs font-extrabold text-purple-950">
                      {tr(
                        "Mốc nhảy nhanh từng Mondai / Câu hỏi (bấm để tua đúng đoạn):",
                        "Quick Jump by Mondai / Question (click to seek):",
                        "問題別タイムスタンプ（クリックで該当箇所へジャンプ）："
                      )}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {choukaiMarkers.map((mk, idx) => {
                        const nextStart = choukaiMarkers[idx + 1]?.startSec ?? Infinity;
                        const isActiveMarker =
                          choukaiAudioCurrentSec >= mk.startSec &&
                          choukaiAudioCurrentSec < nextStart;
                        return (
                          <button
                            key={mk.id}
                            type="button"
                            onClick={() => handleSeekChoukaiTo(mk.startSec, mk.questionId)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                              isActiveMarker
                                ? "border-[#135E36] bg-[#135E36] text-white shadow-2xs"
                                : "border-purple-200 bg-purple-50/60 text-purple-950 hover:bg-purple-100"
                            }`}
                          >
                            <span className="font-jp">{mk.label}</span>
                            <span
                              className={`font-mono text-xs ${
                                isActiveMarker ? "text-[#6CC24A]" : "text-purple-700"
                              }`}
                            >
                              {formatMMSS(mk.startSec)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Live Synced Script Panel (Karaoke Highlight) */}
                {choukaiTranscript.length > 0 && (
                  <div className="rounded-xl border border-emerald-200/80 bg-white p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#135E36]">
                        <Sparkles className="h-3.5 w-3.5" />
                        {tr(
                          `Script chạy đồng bộ theo audio (${choukaiTranscript.length} dòng — bấm vào bất kỳ câu nào để nghe lại)`,
                          `Time-Synced Script (${choukaiTranscript.length} lines — click any line to seek)`,
                          `音声同期スクリプト（全${choukaiTranscript.length}行・クリックで再生位置へ移動）`
                        )}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs">
                          <span className="font-bold text-slate-500">
                            {tr("Chỉnh lệch:", "Sync:", "ズレ調整:")}
                          </span>
                          <button
                            type="button"
                            onClick={() => setScriptOffsetSec((v) => v - 2)}
                            className="rounded px-1 font-mono font-bold text-slate-700 hover:bg-slate-200"
                          >
                            -2s
                          </button>
                          <span className="min-w-8 text-center font-mono font-extrabold text-[#135E36]">
                            {scriptOffsetSec >= 0 ? `+${scriptOffsetSec}s` : `${scriptOffsetSec}s`}
                          </span>
                          <button
                            type="button"
                            onClick={() => setScriptOffsetSec((v) => v + 2)}
                            className="rounded px-1 font-mono font-bold text-slate-700 hover:bg-slate-200"
                          >
                            +2s
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowScriptVi((v) => !v)}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                            showScriptVi
                              ? "border-emerald-300 bg-emerald-50 text-[#135E36]"
                              : "border-slate-200 bg-slate-50 text-slate-600"
                          }`}
                        >
                          {showScriptVi
                            ? tr("Ẩn dịch Việt", "Hide VI", "ベトナム語訳を隠す")
                            : tr("Hiện dịch Việt", "Show VI", "ベトナム語訳を表示")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSyncedScript((v) => !v)}
                          className="rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-bold text-purple-900 hover:bg-purple-100"
                        >
                          {showSyncedScript
                            ? tr("Thu gọn Script", "Hide Script", "スクリプトを隠す")
                            : tr("Mở Script", "Show Script", "スクリプトを表示")}
                        </button>
                      </div>
                    </div>

                    {showSyncedScript && (
                      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                        {choukaiTranscript.map((cue) => {
                          const isActive = cue.id === activeCueId;
                          return (
                            <button
                              key={cue.id}
                              ref={isActive ? activeCueRef : undefined}
                              type="button"
                              onClick={() =>
                                handleSeekChoukaiTo(Math.max(0, cue.startSec + scriptOffsetSec))
                              }
                              className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                                isActive
                                  ? "border-[#135E36] bg-emerald-50 shadow-2xs"
                                  : "border-transparent bg-slate-50/70 hover:border-slate-200 hover:bg-slate-100/70"
                              }`}
                            >
                              <span
                                className={`mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-mono text-xs font-bold ${
                                  isActive
                                    ? "bg-[#135E36] text-white"
                                    : "bg-white text-slate-500"
                                }`}
                              >
                                {formatMMSS(cue.startSec)}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`font-jp text-sm leading-relaxed ${
                                    isActive
                                      ? "font-extrabold text-[#135E36]"
                                      : "font-medium text-slate-800"
                                  }`}
                                >
                                  <span className="mr-1.5 rounded bg-purple-100 px-1.5 py-0.5 text-xs font-extrabold text-purple-900">
                                    {cue.speaker}
                                  </span>
                                  <FuriganaText text={cue.textJa} />
                                </p>
                                {showScriptVi && cue.textVi && (
                                  <p className="mt-0.5 text-xs text-slate-600">{cue.textVi}</p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white">
                <div
                  className="h-full rounded-full bg-purple-700 transition-all duration-300"
                  style={{
                    width: `${
                      choukaiAudioTotalSec > 0
                        ? Math.min(100, Math.round((choukaiAudioCurrentSec / choukaiAudioTotalSec) * 100))
                        : 0
                    }%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

      {/* COMPLETED SECTION SCORECARD (Correct/Total + Official JLPT 60/60/60 Unlock Tracker) */}
      {!isLiveTeachingMode && sectionResults[activeSection] && (
        (() => {
          const sr = sectionResults[activeSection]!;
          const nextRemainingSec = presentSections.find((s) => !sectionResults[s]);
          const isChoukai = activeSection === "choukai";
          return (
            <div className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-12 min-w-14 shrink-0 items-center justify-center rounded-2xl px-2 font-mono text-base font-black ${
                      isChoukai && !sr.passedSection
                        ? "bg-rose-50 text-rose-700"
                        : "bg-emerald-50 text-[#135E36]"
                    }`}
                  >
                    {isChoukai ? `${sr.scaledScore}/60` : `${sr.correctCount}/${sr.totalQuestions}`}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-jp text-sm font-extrabold text-slate-900">
                        {EXAM_SECTION_META[activeSection].shortLabel} —{" "}
                        {tr(
                          `Đúng ${sr.correctCount} / ${sr.totalQuestions} câu`,
                          `${sr.correctCount} / ${sr.totalQuestions} correct`,
                          `正答 ${sr.correctCount} / ${sr.totalQuestions}問`
                        )}
                      </h3>
                      {isChoukai && (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                            sr.passedSection
                              ? "bg-emerald-100 text-[#135E36]"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {sr.passedSection
                            ? tr("聴解: Qua điểm liệt (≥19/60)", "Listening: Passed Min (≥19/60)", "聴解: 基準点達成 (19点以上)")
                            : tr("聴解: Dưới điểm liệt (<19/60)", "Listening: Below Min (<19/60)", "聴解: 基準点未満 (19点未満)")}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {isChoukai
                        ? tr(
                            "Đã lưu điểm 聴解 (/60) lên hệ thống. Hoàn thành đủ 3 phần thi để tính tổng điểm JLPT /180.",
                            "Listening (/60) saved. Complete all 3 sections to calculate your total JLPT /180 score.",
                            "聴解得点（60点満点）を保存しました。全3パート完了で総合得点（180点満点）を算出します。"
                          )
                        : tr(
                            "Đã lưu bài làm lên hệ thống. Theo chuẩn JLPT, điểm 言語知識 (Từ vựng + Ngữ pháp /60) sẽ tự tính ngay khi bạn hoàn thành đủ cả 2 phần 文字・語彙 và 文法・読解.",
                            "Saved! Per JLPT rules, Language Knowledge (Goi + Bunpou /60) unlocks once both Goi and Bunpou・Dokkai are completed.",
                            "保存済み！JLPT基準により、言語知識（60点満点）は文字・語彙と文法・読解の両方を完了すると算出されます。"
                          )}
                    </p>
                  </div>
                </div>

                {nextRemainingSec && (
                  <button
                    type="button"
                    onClick={() => handleSwitchSection(nextRemainingSec)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#135E36] px-4 py-2 text-xs font-extrabold text-white shadow-2xs hover:bg-[#0f4a2a]"
                  >
                    {tr(
                      `Chuyển sang phần ${EXAM_SECTION_META[nextRemainingSec].labelJa}`,
                      `Continue to ${EXAM_SECTION_META[nextRemainingSec].labelJa}`,
                      `${EXAM_SECTION_META[nextRemainingSec].labelJa}へ進む`
                    )}
                    <ChevronRight className="h-4 w-4" />
                  </button>
                )}
              </div>

              {/* Official 3-Bucket JLPT Score Progress (60 + 60 + 60 = 180) */}
              {jlptScores && (
                <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200/80 bg-[#FAF8F2] p-3">
                    <p className="font-jp text-xs font-bold text-slate-700">
                      {tr("言語知識 (Goi + Ngữ pháp)", "Language Knowledge (Goi+Bunpou)", "言語知識（語彙＋文法）")}
                    </p>
                    {jlptScores.langKnowledge ? (
                      <p className={`mt-1 font-mono text-base font-black ${jlptScores.langKnowledge.passedSection ? "text-[#135E36]" : "text-rose-700"}`}>
                        {jlptScores.langKnowledge.scaledScore}/60
                        <span className="ml-1.5 font-sans text-xs font-semibold text-slate-500">
                          ({jlptScores.langKnowledge.correctCount}/{jlptScores.langKnowledge.totalQuestions} {tr("câu", "Q", "問")})
                        </span>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs font-semibold text-amber-800">
                        {tr("Chờ xong cả Goi & Ngữ pháp", "Needs both Goi & Bunpou", "語彙＋文法完了後に算出")}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200/80 bg-[#FAF8F2] p-3">
                    <p className="font-jp text-xs font-bold text-slate-700">
                      {tr("読解 (Đọc hiểu)", "Reading (Dokkai)", "読解")}
                    </p>
                    {jlptScores.reading ? (
                      <p className={`mt-1 font-mono text-base font-black ${jlptScores.reading.passedSection ? "text-[#135E36]" : "text-rose-700"}`}>
                        {jlptScores.reading.scaledScore}/60
                        <span className="ml-1.5 font-sans text-xs font-semibold text-slate-500">
                          ({jlptScores.reading.correctCount}/{jlptScores.reading.totalQuestions} {tr("câu", "Q", "問")})
                        </span>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs font-semibold text-slate-500">
                        {tr("Chưa nộp phần 文法・読解", "Pending Bunpou・Dokkai", "文法・読解未提出")}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200/80 bg-[#FAF8F2] p-3">
                    <p className="font-jp text-xs font-bold text-slate-700">
                      {tr("聴解 (Nghe hiểu)", "Listening (Choukai)", "聴解")}
                    </p>
                    {jlptScores.listening ? (
                      <p className={`mt-1 font-mono text-base font-black ${jlptScores.listening.passedSection ? "text-[#135E36]" : "text-rose-700"}`}>
                        {jlptScores.listening.scaledScore}/60
                        <span className="ml-1.5 font-sans text-xs font-semibold text-slate-500">
                          ({jlptScores.listening.correctCount}/{jlptScores.listening.totalQuestions} {tr("câu", "Q", "問")})
                        </span>
                      </p>
                    ) : (
                      <p className="mt-1 text-xs font-semibold text-slate-500">
                        {tr("Chưa nộp phần 聴解", "Pending Listening", "聴解未提出")}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {sr.mondaiBreakdown && sr.mondaiBreakdown.length > 0 && (
                <div className="mt-4">
                  <p className="mb-2 text-xs font-extrabold text-slate-700">
                    {tr("Chi tiết số câu đúng theo từng Mondai:", "Correct Answers by Mondai:", "問題別正答数：")}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {sr.mondaiBreakdown.map((m) => (
                      <div
                        key={m.mondaiLabel}
                        className="rounded-xl border border-slate-200/80 bg-[#FAF8F2] px-3 py-2"
                      >
                        <p className="truncate font-jp text-xs font-bold text-slate-800">
                          {m.mondaiLabel}
                        </p>
                        <p className="mt-0.5 font-mono text-xs font-extrabold text-[#135E36]">
                          {m.correctCount}/{m.totalCount} {tr("câu đúng", "correct", "問正解")}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })()
      )}

      {/* SECTION START GATE (students choose any section first; timer begins only when they start it) */}
      {!isLiveTeachingMode && !isCurrentSectionStarted && !isCurrentSectionCompleted ? (
        <div className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center shadow-sm">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-[#135E36]">
            {activeSection === "choukai" ? (
              <Headphones className="h-7 w-7 text-purple-700" />
            ) : (
              <Clock className="h-7 w-7" />
            )}
          </div>
          <h2 className="mt-4 font-jp text-xl font-black text-slate-900">
            {EXAM_SECTION_META[activeSection].shortLabel}
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm text-slate-600">
            {activeSection === "choukai" && hasFullChoukaiAudio
              ? tr(
                  `Phần Nghe hiểu gồm ${activeSectionItems.length} câu hỏi đi kèm 1 file nghe hoàn chỉnh (${formatMMSS(sectionRemainingSeconds.choukai)}). File nghe sẽ phát liên tục từ lúc bắt đầu đến hết và tự động chốt phần nghe / nộp bài chuẩn JLPT.`,
                  `Listening has ${activeSectionItems.length} questions with 1 full-length audio track (${formatMMSS(sectionRemainingSeconds.choukai)}). Once started, it plays continuously until the end and auto-submits.`,
                  `聴解パートは全${activeSectionItems.length}問・フル音声（${formatMMSS(sectionRemainingSeconds.choukai)}）です。開始すると最後まで連続再生され、終了時に自動確定・提出されます。`
                )
              : tr(
                  `Phần thi gồm ${activeSectionItems.length} câu hỏi · Thời gian làm bài chuẩn JLPT: ${Math.round((sectionRemainingSeconds[activeSection] || 0) / 60)} phút. Đồng hồ của phần này chỉ bắt đầu chạy khi bạn nhấn nút bên dưới.`,
                  `This section has ${activeSectionItems.length} questions · Official JLPT time limit: ${Math.round((sectionRemainingSeconds[activeSection] || 0) / 60)} minutes. Its timer starts only when you click below.`,
                  `全${activeSectionItems.length}問・JLPT公式制限時間：${Math.round((sectionRemainingSeconds[activeSection] || 0) / 60)}分。下のボタンを押すとこのパートのタイマーが開始します。`
                )}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => handleStartSection(activeSection)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#135E36] px-6 py-3 text-sm font-extrabold text-white shadow-sm transition hover:bg-[#0f4a2a]"
            >
              <Play className="h-4 w-4 text-[#6CC24A]" />
              {activeSection === "choukai" && hasFullChoukaiAudio
                ? tr("Bắt đầu phát băng nghe JLPT & làm bài", "Start JLPT Listening Audio & Exam", "聴解音声を再生して開始")
                : tr(
                    `Bắt đầu làm phần ${EXAM_SECTION_META[activeSection].labelJa}`,
                    `Start ${EXAM_SECTION_META[activeSection].labelJa}`,
                    `${EXAM_SECTION_META[activeSection].labelJa}を開始する`
                  )}
            </button>
          </div>
        </div>
      ) : activeQuestion && (
        /* MAIN QUESTION WORKSPACE */
        <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-sm">
          {/* Active Question Top Meta Bar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="rounded-xl bg-[#135E36] px-3 py-1 font-mono text-xs font-extrabold text-white">
                {activeNumMeta
                  ? activeSection === "choukai"
                    ? `${EXAM_SECTION_META[activeSection].labelJa} · ${tr("Câu", "Q", "問")} ${activeNumMeta.localNumber}`
                    : `${EXAM_SECTION_META[activeSection].labelJa} · ${tr("Câu", "Q", "問")} ${activeNumMeta.localNumber} / ${activeNumMeta.sectionTotal}`
                  : tr(
                      `Câu ${activeIndex + 1} / ${orderedQuestions.length}`,
                      `Question ${activeIndex + 1} / ${orderedQuestions.length}`,
                      `問題 ${activeIndex + 1} / ${orderedQuestions.length}`
                    )}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF8F2] px-3 py-1 text-xs font-bold text-[#135E36]">
                {activeQuestion.type === "standard" && (
                  <BookOpen className="h-3.5 w-3.5" />
                )}
                {activeQuestion.type === "star" && (
                  <Star className="h-3.5 w-3.5 text-amber-600" />
                )}
                {activeQuestion.type === "dokkai" && (
                  <FileText className="h-3.5 w-3.5 text-sky-700" />
                )}
                {activeQuestion.type === "choukai" && (
                  <Headphones className="h-3.5 w-3.5 text-purple-700" />
                )}
                {activeQuestion.mondaiLabel}
              </span>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-bold text-slate-700">
                {activeQuestion.points} {tr("điểm", "pts", "点")}
              </span>
            </div>

            <button
              type="button"
              onClick={() => handleToggleFlag(activeQuestion.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-bold transition ${
                flagged[activeQuestion.id]
                  ? "border-amber-400 bg-amber-100 text-amber-900"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Flag
                className={`h-3.5 w-3.5 ${
                  flagged[activeQuestion.id] ? "fill-amber-600 text-amber-600" : ""
                }`}
              />
              {flagged[activeQuestion.id]
                ? tr("Đã đánh dấu xem lại", "Flagged", "フラグ済み")
                : tr("Đánh dấu xem lại", "Flag for review", "見直しフラグ")}
            </button>
          </div>

          {/* ==========================================================
           * FORMAT 3: DOKKAI (PASSAGE GROUP SPLIT VIEW)
           * ========================================================== */}
          {activeQuestion.type === "dokkai" ? (
            <div className="grid items-start gap-6 lg:grid-cols-12">
              {/* Left Pane: Shared Japanese Reading Passage (Sticky on Desktop) */}
              <div className="rounded-2xl border border-sky-200/80 bg-[#FAF8F2] p-5 lg:sticky lg:top-20 lg:col-span-6 lg:max-h-[78vh] lg:overflow-y-auto">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#135E36]">
                    <FileText className="h-4 w-4" />
                    {/(文章の文法|cloze|đục lỗ)/i.test(
                      `${activeQuestion.mondaiLabel || ""} ${activeQuestion.grammarPoint || ""}`
                    )
                      ? tr(
                          "Đoạn văn Ngữ pháp đục lỗ (文章の文法)",
                          "Cloze Grammar Passage (文章の文法)",
                          "文章の文法（空欄補充）"
                        )
                      : tr(
                          "Văn bản Đọc hiểu chung (Dokkai)",
                          "Shared Reading Passage (Dokkai)",
                          "共通読解本文 (読解)"
                        )}
                  </span>
                  <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-xs font-bold text-[#135E36]">
                    {dokkaiGroupQuestions.length > 1
                      ? (() => {
                          const nums = dokkaiGroupQuestions.map(
                            (dq) => questionNumberMap[dq.id]?.localNumber ?? 0
                          );
                          const minN = Math.min(...nums);
                          const maxN = Math.max(...nums);
                          return tr(
                            `Chung ${dokkaiGroupQuestions.length} câu (${minN}–${maxN})`,
                            `${dokkaiGroupQuestions.length} questions (${minN}–${maxN})`,
                            `共通${dokkaiGroupQuestions.length}問 (${minN}〜${maxN})`
                          );
                        })()
                      : tr("1 câu hỏi", "1 question", "1問")}
                  </span>
                </div>

                {activeQuestion.passageTitle && (
                  <h2 className="mb-3 font-jp text-base font-extrabold text-slate-900">
                    <FuriganaText text={activeQuestion.passageTitle} />
                  </h2>
                )}

                {activeQuestion.passageImageUrl && (
                  <div className="mb-4">
                    <button
                      type="button"
                      onClick={() => setZoomedPosterUrl(activeQuestion.passageImageUrl || null)}
                      className="group relative block w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-2 shadow-2xs transition hover:border-[#135E36]"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeQuestion.passageImageUrl}
                        alt={activeQuestion.passageTitle || "JLPT Information Retrieval Poster"}
                        className="w-full rounded-lg object-contain"
                      />
                      <span className="absolute right-3 bottom-3 inline-flex items-center gap-1.5 rounded-full bg-[#135E36]/90 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition group-hover:bg-[#135E36]">
                        <ZoomIn className="h-3.5 w-3.5" />
                        {tr("Bấm để phóng to", "Click to Zoom", "クリックして拡大")}
                      </span>
                    </button>
                  </div>
                )}

                {activeQuestion.passageText && (
                  <div className="whitespace-pre-line font-jp text-base leading-loose text-slate-800">
                    <FuriganaText text={activeQuestion.passageText} />
                  </div>
                )}
              </div>

              {/* Right Pane: Paired Child Sub-Questions */}
              <div className="space-y-5 lg:col-span-6">
                {dokkaiGroupQuestions.map((subQ) => {
                  const subGlobalIdx = orderedQuestions.findIndex(
                    (item) => item.id === subQ.id
                  );
                  const subMeta = questionNumberMap[subQ.id];
                  const subDisplayNum = subMeta?.localNumber ?? subGlobalIdx + 1;
                  const selectedOpt = answers[subQ.id];
                  const isFocused = subQ.id === activeQuestion.id;

                  return (
                    <div
                      key={subQ.id}
                      onClick={() => setActiveIndex(subGlobalIdx)}
                      className={`rounded-2xl border p-5 transition ${
                        isFocused
                          ? "border-[#135E36] bg-white shadow-xs"
                          : "border-slate-200 bg-slate-50/50"
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between">
                        <span className="rounded-lg bg-[#135E36] px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                          {tr(`Câu ${subDisplayNum} (${subQ.points}đ)`, `Question ${subDisplayNum} (${subQ.points}pts)`, `問${subDisplayNum} (${subQ.points}点)`)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleFlag(subQ.id);
                          }}
                          className={`inline-flex items-center gap-1 text-xs font-bold ${
                            flagged[subQ.id] ? "text-amber-700" : "text-slate-400"
                          }`}
                        >
                          <Flag className="h-3.5 w-3.5" />
                          {flagged[subQ.id]
                            ? tr("Đã đánh dấu", "Flagged", "フラグ済み")
                            : tr("Xem lại", "Review", "見直し")}
                        </button>
                      </div>

                      {subQ.instruction && (
                        <p className="mb-1.5 text-xs font-semibold text-slate-500">
                          {subQ.instruction}
                        </p>
                      )}

                      <p className="mb-4 font-jp text-base font-bold text-slate-900">
                        <FuriganaText text={subQ.prompt} />
                      </p>

                      <div className="space-y-2.5">
                        {subQ.options.map((opt, optIdx) => {
                          const isSelected = selectedOpt === optIdx;
                          return (
                            <button
                              key={optIdx}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectOption(subQ.id, optIdx);
                              }}
                              className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left font-jp text-sm transition ${
                                isSelected
                                  ? "border-[#135E36] bg-emerald-50 font-bold text-[#135E36] shadow-2xs"
                                  : "border-slate-200 bg-white text-slate-800 hover:border-[#135E36]/40"
                              }`}
                            >
                              <span
                                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-extrabold ${
                                  isSelected
                                    ? "bg-[#135E36] text-white"
                                    : "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {["1", "2", "3", "4"][optIdx]}
                              </span>
                              <span className="leading-relaxed">
                                <FuriganaText text={opt} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* ==========================================================
             * FORMATS 1, 2, 4: STANDARD, STAR (★), AND CHOUKAI
             * ========================================================== */
            <div className="space-y-5">
              {activeQuestion.instruction && (
                <p className="text-xs font-bold text-slate-500">
                  {tr(
                    `💡 Hướng dẫn: ${activeQuestion.instruction}`,
                    `💡 Instruction: ${activeQuestion.instruction}`,
                    `💡 指示: ${activeQuestion.instruction}`
                  )}
                </p>
              )}

              {/* Question Prompt */}
              <div className="rounded-2xl border border-slate-200/80 bg-[#FAF8F2] p-5">
                <p className="font-jp text-lg font-bold leading-loose text-slate-900">
                  <FuriganaText text={activeQuestion.prompt} />
                </p>
              </div>

              {/* ========================================================
               * FORMAT 4: CHOUKAI AUDIO NOTICE (when full JLPT track hasn't been uploaded yet)
               * ======================================================== */}
              {activeQuestion.type === "choukai" && !hasFullChoukaiAudio && !activeQuestion.audioTitle && (
                <div className="rounded-2xl border border-purple-200 bg-purple-50/50 p-4 text-xs font-semibold text-purple-900">
                  <div className="flex items-center gap-2">
                    <Volume2 className="h-4 w-4 shrink-0 text-purple-700" />
                    <span>
                      {tr(
                        "Đề thi này chưa được tải lên file nghe tổng cho phần 聴解. Giáo viên có thể mở trang Chỉnh sửa đề để tải lên file MP3 xuyên suốt.",
                        "No full-length Choukai audio track has been uploaded yet. Sensei can upload the MP3 in Edit Exam.",
                        "この試験にはまだ聴解フル音声がアップロードされていません。講師は試験編集画面からMP3を追加できます。"
                      )}
                    </span>
                  </div>
                </div>
              )}

              {activeQuestion.type === "choukai" && !hasFullChoukaiAudio && Boolean(activeQuestion.audioTitle) && (
                <div className="rounded-2xl border border-purple-200 bg-purple-50/50 p-5">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div className="flex items-center gap-3.5">
                      <button
                        type="button"
                        onClick={() => handlePlayChoukaiAudio(activeQuestion)}
                        disabled={
                          playingQuestionId !== activeQuestion.id &&
                          (activeQuestion.audioPlayLimit ?? 0) > 0 &&
                          (audioPlays[activeQuestion.id] ?? 0) >=
                            (activeQuestion.audioPlayLimit ?? 0)
                        }
                        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#135E36] text-white shadow-sm transition hover:bg-[#0f4a2a] disabled:cursor-not-allowed disabled:bg-slate-300"
                      >
                        {playingQuestionId === activeQuestion.id ? (
                          <Pause className="h-5 w-5 text-[#6CC24A]" />
                        ) : (
                          <Play className="ml-0.5 h-5 w-5 text-[#6CC24A]" />
                        )}
                      </button>

                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1 text-xs font-extrabold text-purple-950">
                            <Volume2 className="h-4 w-4 text-purple-700" />
                            {activeQuestion.audioTitle || "Choukai Audio Track.mp3"}
                          </span>
                          <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-xs font-bold text-slate-600">
                            00:{String(activeQuestion.audioDurationSec || 24).padStart(2, "0")}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {playingQuestionId === activeQuestion.id
                            ? tr(
                                "Đang phát băng nghe tiếng Nhật... Hãy chú ý lắng nghe!",
                                "Playing Japanese audio track... Listen attentively!",
                                "日本語音声を再生中... 集中してお聞きください！"
                              )
                            : tr(
                                "Nhấn nút Play để bắt đầu nghe đoạn hội thoại.",
                                "Press Play button to start audio playback.",
                                "再生ボタンを押して音声の再生を開始してください。"
                              )}
                        </p>
                      </div>
                    </div>

                    {/* Play Limit Counter Badge */}
                    <div className="rounded-xl border border-purple-200 bg-white px-4 py-2.5 text-right">
                      <p className="text-xs font-bold text-slate-500">
                        {tr("Giới hạn số lần nghe", "Audio Play Limits", "再生回数制限")}
                      </p>
                      <p className="font-mono text-sm font-extrabold text-purple-900">
                        {(activeQuestion.audioPlayLimit ?? 0) === 0
                          ? tr(
                              `Đã nghe ${audioPlays[activeQuestion.id] ?? 0} lần (Không giới hạn)`,
                              `Played ${audioPlays[activeQuestion.id] ?? 0} times (Unlimited)`,
                              `再生回数 ${audioPlays[activeQuestion.id] ?? 0}回（無制限）`
                            )
                          : tr(
                              `Đã nghe ${audioPlays[activeQuestion.id] ?? 0} / ${activeQuestion.audioPlayLimit} lần`,
                              `Played ${audioPlays[activeQuestion.id] ?? 0} / ${activeQuestion.audioPlayLimit} times`,
                              `再生回数 ${audioPlays[activeQuestion.id] ?? 0} / ${activeQuestion.audioPlayLimit}回`
                            )}
                      </p>
                    </div>
                  </div>

                  {/* Audio Progress Bar */}
                  <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-white">
                    <div
                      className="h-full rounded-full bg-[#135E36] transition-all duration-300"
                      style={{
                        width:
                          playingQuestionId === activeQuestion.id
                            ? `${audioProgress}%`
                            : "0%",
                      }}
                    />
                  </div>
                </div>
              )}

              {/* ========================================================
               * FORMAT 2: STAR (★) AUTHENTIC JLPT SENTENCE FRAME
               * (In Sensei Live Teaching Mode: supports Drag & Drop onto 4 slots to explain order)
               * ======================================================== */}
              {activeQuestion.type === "star" && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-amber-900">
                      <Star className="h-4 w-4 fill-amber-500 text-amber-600" />
                      {isLiveTeachingMode
                        ? tr(
                            "Chế độ Chữa bài: Kéo thả 4 đáp án bên dưới lên các ô để minh họa thứ tự câu (bấm trực tiếp để chọn đáp án ★)",
                            "Live Teaching: Drag & drop options below into slots to explain order (click directly to select ★)",
                            "解説モード：下の選択肢を空欄へドラッグ＆ドロップして語順を説明できます（クリックで★選択）"
                          )
                        : tr(
                            "Chọn 1 đáp án đúng nhất điền vào vị trí dấu sao ★ (chuẩn đề JLPT)",
                            "Choose the single best answer for the ★ position (JLPT standard)",
                            "★ に入る最もよいものを1つ選んでください（JLPT形式）"
                          )}
                    </span>
                    {isLiveTeachingMode && (
                      <button
                        type="button"
                        onClick={() => handleResetStarSlots(activeQuestion)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {tr("Xóa xếp câu", "Reset slots", "並べ替えをリセット")}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200/80 bg-white p-4 font-jp text-base leading-loose text-slate-900">
                    <span className="font-bold">
                      <FuriganaText text={activeQuestion.starPrefix || ""} />
                    </span>

                    {[0, 1, 2, 3].map((slotIdx) => {
                      const isStar = (activeQuestion.starSlotIndex ?? 2) === slotIdx;
                      const currentSlots =
                        starSlots[activeQuestion.id] ?? [null, null, null, null];
                      const droppedOptIdx = isLiveTeachingMode ? currentSlots[slotIdx] : null;
                      const selectedOptIdx = answers[activeQuestion.id];
                      const displayOptIdx =
                        droppedOptIdx !== null && droppedOptIdx !== undefined
                          ? droppedOptIdx
                          : isStar && selectedOptIdx !== undefined
                            ? selectedOptIdx
                            : null;
                      const displayText =
                        displayOptIdx !== null ? activeQuestion.options[displayOptIdx] : null;

                      if (isLiveTeachingMode) {
                        return (
                          <div
                            key={slotIdx}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                              e.preventDefault();
                              const raw = e.dataTransfer.getData("text/plain");
                              const optIdx = Number(raw);
                              if (!Number.isInteger(optIdx) || optIdx < 0 || optIdx > 3) return;
                              setStarSlots((prev) => {
                                const cur = [...(prev[activeQuestion.id] ?? [null, null, null, null])];
                                const oldPos = cur.indexOf(optIdx);
                                if (oldPos !== -1) cur[oldPos] = null;
                                cur[slotIdx] = optIdx;
                                return { ...prev, [activeQuestion.id]: cur };
                              });
                            }}
                            onClick={() => {
                              if (droppedOptIdx !== null && droppedOptIdx !== undefined) {
                                setStarSlots((prev) => {
                                  const cur = [...(prev[activeQuestion.id] ?? [null, null, null, null])];
                                  cur[slotIdx] = null;
                                  return { ...prev, [activeQuestion.id]: cur };
                                });
                              }
                            }}
                            title={
                              droppedOptIdx !== null && droppedOptIdx !== undefined
                                ? tr("Bấm để gỡ khỏi ô này", "Click to clear slot", "クリックで解除")
                                : tr("Kéo đáp án thả vào ô này", "Drop an option here", "選択肢をここにドロップ")
                            }
                            className={`inline-flex min-h-10 min-w-[5.5rem] cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 px-3 py-1 text-sm font-bold transition ${
                              isStar
                                ? "border-amber-500 bg-amber-100/90 text-amber-950 shadow-2xs"
                                : displayText
                                  ? "border-emerald-400 bg-emerald-50 text-[#135E36]"
                                  : "border-dashed border-slate-300 bg-slate-50 text-slate-400"
                            }`}
                          >
                            {isStar && (
                              <Star className="h-4 w-4 shrink-0 fill-amber-500 text-amber-600" />
                            )}
                            {displayText ? (
                              <FuriganaText text={displayText} />
                            ) : (
                              <span className="font-sans text-xs font-semibold">
                                {isStar ? "★" : `＿＿＿`}
                              </span>
                            )}
                          </div>
                        );
                      }

                      if (isStar) {
                        return (
                          <span
                            key={slotIdx}
                            className="inline-flex min-h-10 min-w-[5.5rem] items-center justify-center gap-1.5 rounded-xl border-2 border-amber-500 bg-amber-100/90 px-3 py-1 text-sm font-extrabold text-amber-950 shadow-2xs"
                          >
                            <Star className="h-4 w-4 shrink-0 fill-amber-500 text-amber-600" />
                            {displayText ? (
                              <FuriganaText text={displayText} />
                            ) : (
                              <span>★</span>
                            )}
                          </span>
                        );
                      }

                      return (
                        <span
                          key={slotIdx}
                          className="inline-flex min-w-16 items-end justify-center border-b-2 border-slate-500 px-2 pb-0.5 text-sm font-bold text-transparent select-none"
                          aria-hidden="true"
                        >
                          ＿＿＿
                        </span>
                      );
                    })}

                    <span className="font-bold">
                      <FuriganaText text={activeQuestion.starSuffix || ""} />
                    </span>
                  </div>
                </div>
              )}

              {/* 4 OPTIONS (1, 2, 3, 4) */}
              <div className="grid gap-3 sm:grid-cols-2">
                {activeQuestion.options.map((opt, optIdx) => {
                  const isDisabledChoice =
                    optIdx === 3 &&
                    (!opt.trim() ||
                      /^[—\-－]/.test(opt.trim()) ||
                      /1[〜~-]3から選択/.test(opt));
                  const isSelected = !isDisabledChoice && answers[activeQuestion.id] === optIdx;
                  const isSectionGraded = Boolean(sectionResults[activeSection]) && !isLiveTeachingMode;
                  const isCorrectOpt =
                    !isDisabledChoice && isSectionGraded && activeQuestion.correctIndex === optIdx;
                  const isWrongSelected =
                    !isDisabledChoice &&
                    isSectionGraded &&
                    isSelected &&
                    activeQuestion.correctIndex !== optIdx;

                  let cardCls =
                    "border-slate-200 bg-white text-slate-800 hover:border-[#135E36]/40 hover:bg-slate-50/60";
                  let badgeCls = "bg-slate-100 text-slate-700";
                  if (isDisabledChoice) {
                    cardCls =
                      "cursor-not-allowed border-dashed border-slate-200 bg-slate-50/70 text-slate-400 opacity-55";
                    badgeCls = "bg-slate-200/70 text-slate-400";
                  } else if (isCorrectOpt) {
                    cardCls = "border-emerald-500 bg-emerald-50 font-bold text-[#135E36] shadow-xs";
                    badgeCls = "bg-[#135E36] text-white";
                  } else if (isWrongSelected) {
                    cardCls = "border-rose-400 bg-rose-50 font-bold text-rose-800 shadow-xs";
                    badgeCls = "bg-rose-600 text-white";
                  } else if (isSelected) {
                    cardCls = "border-[#135E36] bg-emerald-50/90 font-bold text-[#135E36] shadow-xs";
                    badgeCls = "bg-[#135E36] text-white";
                  }

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={isDisabledChoice}
                      draggable={!isDisabledChoice && isLiveTeachingMode && activeQuestion.type === "star"}
                      onDragStart={(e) => {
                        if (!isDisabledChoice && isLiveTeachingMode && activeQuestion.type === "star") {
                          e.dataTransfer.setData("text/plain", String(optIdx));
                          e.dataTransfer.effectAllowed = "move";
                        }
                      }}
                      onClick={() => {
                        if (!isDisabledChoice) {
                          handleSelectOption(activeQuestion.id, optIdx);
                        }
                      }}
                      className={`flex items-center justify-between gap-3 rounded-2xl border p-4 text-left font-jp text-base transition ${
                        !isDisabledChoice && isLiveTeachingMode && activeQuestion.type === "star"
                          ? "cursor-grab active:cursor-grabbing"
                          : ""
                      } ${cardCls}`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl font-mono text-xs font-extrabold ${badgeCls}`}
                        >
                          {["1", "2", "3", "4"][optIdx]}
                        </span>
                        <span className="leading-relaxed">
                          <FuriganaText text={opt} />
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isCorrectOpt && (
                          <CheckCircle2 className="h-5 w-5 shrink-0 text-[#135E36]" />
                        )}
                        {isWrongSelected && (
                          <XCircle className="h-5 w-5 shrink-0 text-rose-600" />
                        )}
                        {!isSectionGraded && isSelected && (
                          <CheckCircle2 className="h-5 w-5 shrink-0 text-[#135E36]" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {Boolean(sectionResults[activeSection]) &&
                !isLiveTeachingMode &&
                activeQuestion.explanation && (
                  <div className="rounded-xl border border-emerald-200/80 bg-[#FAF8F2] p-3.5 text-xs text-slate-700">
                    <span className="font-extrabold text-[#135E36]">
                      {tr("Giải thích: ", "Explanation: ", "解説：")}
                    </span>
                    <FuriganaText text={activeQuestion.explanation} />
                  </div>
                )}
            </div>
          )}

          {/* Question Footer Navigation */}
          <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4">
            <button
              type="button"
              disabled={groupFirstIndex === 0}
              onClick={() => setActiveIndex(Math.max(0, groupFirstIndex - 1))}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
              {dokkaiGroupQuestions.length > 1
                ? tr("Bài / Câu trước", "Previous", "前の問題")
                : tr("Câu trước", "Previous", "前の問題")}
            </button>

            <span className="text-xs font-semibold text-slate-500">
              {lang === "vi" ? (
                <>Đã chọn <strong className="text-[#135E36]">{answeredCount}/{orderedQuestions.length}</strong> câu hỏi</>
              ) : lang === "ja" ? (
                <>解答済み <strong className="text-[#135E36]">{answeredCount}/{orderedQuestions.length}</strong> 問</>
              ) : (
                <>Answered <strong className="text-[#135E36]">{answeredCount}/{orderedQuestions.length}</strong> items</>
              )}
            </span>

            {groupLastIndex < orderedQuestions.length - 1 ? (
              <button
                type="button"
                onClick={() =>
                  setActiveIndex(
                    Math.min(orderedQuestions.length - 1, groupLastIndex + 1)
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#135E36] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0f4a2a]"
              >
                {dokkaiGroupQuestions.length > 1
                  ? tr("Bài / Câu tiếp theo", "Next", "次の問題")
                  : tr("Câu tiếp theo", "Next", "次の問題")}
                <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleSubmitExam(false)}
                className="inline-flex items-center gap-2 rounded-xl bg-[#135E36] px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#0f4a2a]"
              >
                <Award className="h-4 w-4 text-[#6CC24A]" />
                {tr("Hoàn thành & Nộp bài", "Finish & Submit", "完了して提出")}
              </button>
            )}
          </div>
        </div>
      )}

      {zoomedPosterUrl && (
        <Dialog open={true} onOpenChange={(open) => !open && setZoomedPosterUrl(null)}>
          <DialogContent className="max-w-5xl p-3 sm:p-5">
            <div className="mb-2 flex items-center justify-between gap-2">
              <DialogTitle className="text-sm font-extrabold text-shinme-ink">
                {lang === "vi" ? "Xem phóng to áp phích (情報検索)" : lang === "ja" ? "ポスター拡大表示（情報検索）" : "Poster Zoom View (Information Retrieval)"}
              </DialogTitle>
              <button
                type="button"
                onClick={() => setZoomedPosterUrl(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[82vh] overflow-auto rounded-xl border border-slate-200 bg-white p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={zoomedPosterUrl}
                alt="JLPT Information Retrieval Poster Zoomed"
                className="mx-auto w-full rounded-lg object-contain"
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

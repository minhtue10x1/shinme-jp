"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  FilePlus2,
  FolderCog,
  GraduationCap,
  Headphones,
  Layers,
  Shuffle,
  Sparkles,
  Star,
  Search,
} from "lucide-react";
import { FuriganaText } from "@/components/furigana-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRole } from "@/lib/role-context";
import { useTranslation } from "@/lib/i18n/context";
import { getAllTests, getTestsByClass, getAllSubmissions, getSubmissionsByStudent, getClasses, saveTestDoc } from "@/lib/db/services";
import type { JLPTTestDoc, TestSubmissionDoc, ClassDoc } from "@/lib/db/schema";
import { JLPT_N3_2025_07_TEST } from "@/data/jlpt-n3-2025-07";
import { getJLPTDisplayMaxScore } from "@/lib/jlpt-barem";
import { toast } from "sonner";

export default function TestsHubPage() {
  const { role, user, firebaseUser } = useRole();
  const { lang, tr } = useTranslation();

  const [tests, setTests] = useState<JLPTTestDoc[]>([]);
  const [submissions, setSubmissions] = useState<TestSubmissionDoc[]>([]);
  const [classes, setClasses] = useState<ClassDoc[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Filters
  const [selectedClassId, setSelectedClassId] = useState<string>("ALL");
  const [selectedLevel, setSelectedLevel] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [localDraftTestIds, setLocalDraftTestIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (typeof window === "undefined") return;
    const found: Record<string, boolean> = {};
    for (const t of tests) {
      try {
        const raw = window.localStorage.getItem(`shinme:exam-session:${t.id}`);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as {
          answers?: Record<string, number>;
          startedSections?: Record<string, boolean>;
        };
        const hasAnswers = parsed?.answers && Object.keys(parsed.answers).length > 0;
        const hasStarted =
          parsed?.startedSections && Object.values(parsed.startedSections).some(Boolean);
        if (hasAnswers || hasStarted) {
          found[t.id] = true;
        }
      } catch {
        // ignore malformed draft
      }
    }
    setLocalDraftTestIds(found);
  }, [tests]);

  const loadData = async () => {
    try {
      setIsLoading(true);
      const uid = firebaseUser?.uid || user.id;
      const [testList, subList, classList] = await Promise.all([
        role === "student"
          ? user.classId
            ? getTestsByClass(user.classId)
            : Promise.resolve([])
          : getAllTests(),
        role === "student" ? getSubmissionsByStudent(uid) : getAllSubmissions(),
        role === "student" ? Promise.resolve([]) : getClasses(),
      ]);
      let finalTests = testList;
      if (
        role !== "student" &&
        !testList.some((t) => t.id === JLPT_N3_2025_07_TEST.id) &&
        typeof window !== "undefined" &&
        !window.localStorage.getItem("shinme_seeded_n3_2025_07")
      ) {
        try {
          const seedDoc = JLPT_N3_2025_07_TEST as unknown as JLPTTestDoc;
          await saveTestDoc(seedDoc);
          window.localStorage.setItem("shinme_seeded_n3_2025_07", "1");
          finalTests = [seedDoc, ...testList];
        } catch (seedErr) {
          console.warn("Auto-seed JLPT N3 2025-07 skipped:", seedErr);
        }
      }
      setTests(finalTests);
      setSubmissions(subList);
      setClasses(classList);
    } catch (err) {
      console.error("Load tests error:", err);
      toast.error(tr("Không thể tải danh sách đề thi.", "Failed to load test list.", "試験一覧を読み込めませんでした。"));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [role, firebaseUser, user.id, user.classId]);

  // Filter tests based on user role and filters
  const filteredTests = useMemo(() => {
    return tests.filter((t) => {
      // Role scope: if student, strictly show their class tests or ALL
      if (role === "student") {
        if (t.classId !== "ALL" && (!user.classId || t.classId !== user.classId)) return false;
      } else if (selectedClassId !== "ALL") {
        if (t.classId !== selectedClassId && t.classId !== "ALL") return false;
      }

      // Filter level (Sensei/Admin only)
      if (role !== "student" && selectedLevel !== "ALL" && t.level !== selectedLevel) {
        return false;
      }

      // Filter search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = t.title.toLowerCase().includes(q);
        const matchCode = t.code.toLowerCase().includes(q);
        const matchJa = t.titleJa ? t.titleJa.toLowerCase().includes(q) : false;
        if (!matchTitle && !matchCode && !matchJa) return false;
      }

      return true;
    });
  }, [tests, role, user.classId, selectedClassId, selectedLevel, searchQuery]);

  const countByType = (test: JLPTTestDoc, type: string) =>
    (test.questions || []).filter((q) => q.type === type).length;

  return (
    <div className="space-y-6 animate-[rise-in_260ms_var(--ease-out-expo)_both]">
      {/* Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-shinme-line pb-5">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-shinme-ink sm:text-3xl">
              {tr("Trung tâm Khảo thí & Đề thi JLPT", "JLPT Testing Center & Exams", "JLPT試験センター・模擬試験")}
            </h1>
            <Badge tone="leaf">
              {tr("Ngân hàng đề JLPT", "JLPT Question Bank", "JLPT問題バンク")}
            </Badge>
          </div>
          <p className="mt-1 text-sm font-semibold text-shinme-muted">
            {role === "student"
              ? tr(
                  "Phòng thi trực tuyến chuẩn cấu trúc JLPT (Goi · Bunpou · Dấu sao ★ · Dokkai · Choukai)",
                  "Online exam hall formatted for JLPT (Goi · Bunpou · Star ★ · Dokkai · Choukai)",
                  "JLPT公式形式対応オンライン試験室（語彙 · 文法 · ★並び替え · 読解 · 聴解）"
                )
              : tr(
                  "Thiết kế đề thi có Furigana trực tiếp, quản lý ngân hàng đề và phân tích kết quả bài nộp của học viên",
                  "Author exams with Furigana, manage question banks, and analyze student submission analytics",
                  "ふりがな付き問題作成・問題バンク管理・受講生解答データの分析を行います"
                )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {role !== "student" && (
            <>
              <Button asChild variant="outline" size="sm">
                <Link href="/portal/tests/manage">
                  <FolderCog /> {tr(`Quản lý đề thi (${tests.length})`, `Manage Tests (${tests.length})`, `試験管理 (${tests.length})`)}
                </Link>
              </Button>
              <Button asChild size="sm">
                <Link href="/portal/tests/create">
                  <FilePlus2 /> {tr("Tạo đề thi JLPT mới", "Create New JLPT Exam", "JLPT試験を新規作成")}
                </Link>
              </Button>
            </>
          )}
          <Button asChild variant="outline" size="sm">
            <Link href="/portal/gradebook">
              <BarChart3 /> {role === "student"
                ? tr("Bảng điểm cá nhân", "My Gradebook", "個人成績表")
                : tr("Sổ điểm & Phân tích câu sai", "Gradebook & Error Analysis", "成績表・誤答分析")}
            </Link>
          </Button>
        </div>
      </div>

      {/* Filter and Search Bar for Sensei/Admin */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-shinme-border bg-shinme-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-2.5">
          {role !== "student" && (
            <select
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-shinme-ink focus:border-shinme-primary focus:outline-none"
            >
              <option value="ALL">{tr("Tất cả lớp học", "All Classes", "すべてのクラス")}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {tr(`Lớp: ${cls.shortName}`, `Class: ${cls.shortName}`, `クラス：${cls.shortName}`)}
                </option>
              ))}
            </select>
          )}

          {role !== "student" && (
            <select
              value={selectedLevel}
              onChange={(e) => setSelectedLevel(e.target.value)}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-shinme-ink focus:border-shinme-primary focus:outline-none"
            >
              <option value="ALL">{tr("Tất cả cấp độ", "All Levels", "すべてのレベル")}</option>
              <option value="N5">JLPT N5</option>
              <option value="N4">JLPT N4</option>
              <option value="N3">JLPT N3</option>
              <option value="N2">JLPT N2</option>
              <option value="N1">JLPT N1</option>
              <option value="KAIWA">{tr("Giao tiếp Kaiwa", "Kaiwa Communication", "会話（Kaiwa）")}</option>
            </select>
          )}
        </div>

        <div className="relative w-full sm:min-w-[14rem] sm:flex-1 sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-shinme-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tr("Tìm đề thi theo mã, tên...", "Search tests by code, title...", "試験コード・タイトルで検索...")}
            className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-4 text-xs font-medium text-shinme-ink placeholder:text-shinme-muted focus:border-shinme-primary focus:outline-none"
          />
        </div>
      </div>

      {/* Mondai Format Highlights Banner */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-shinme-border bg-shinme-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2 text-xs font-black text-shinme-primary">
            <Layers className="size-4" /> {tr("Trắc nghiệm Goi / Bunpou", "Goi / Bunpou Choice", "語彙・文法 選択問題")}
          </div>
          <p className="mt-1 text-xs text-shinme-muted">
            {tr(
              "Câu hỏi chuẩn 4 đáp án A, B, C, D hỗ trợ gõ và hiển thị Furigana trực tiếp.",
              "Standard 4-choice questions with direct Furigana annotations.",
              "ふりがな表示対応の標準4択問題。"
            )}
          </p>
        </div>
        <div className="rounded-2xl border border-shinme-border bg-shinme-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2 text-xs font-black text-shinme-primary">
            <Star className="size-4 fill-shinme-accent text-shinme-primary" /> {tr("Bài tập dấu sao ★", "Star Exercise ★", "文の組み立て ★問題")}
          </div>
          <p className="mt-1 text-xs text-shinme-muted">
            {tr(
              "Sắp xếp 4 mảnh ghép vào 4 ô trống ___ ___ ★ ___ và chọn từ đứng ở vị trí ★.",
              "Arrange 4 words into ___ ___ ★ ___ and select the token at position ★.",
              "4つの語句を ___ ___ ★ ___ に並び替え、★に入るものを選択します。"
            )}
          </p>
        </div>
        <div className="rounded-2xl border border-shinme-border bg-shinme-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2 text-xs font-black text-shinme-primary">
            <BookOpen className="size-4" /> {tr("Đọc hiểu Dokkai", "Dokkai Reading", "読解")}
          </div>
          <p className="mt-1 text-xs text-shinme-muted">
            {tr(
              "Giao diện chia đôi: bài đọc tiếng Nhật dài bên trái, nhóm câu hỏi con bên phải.",
              "Split-pane view: long Japanese passage on left, sub-questions on right.",
              "分割画面：左側に本文、右側に設問を並べて表示。"
            )}
          </p>
        </div>
        <div className="rounded-2xl border border-shinme-border bg-shinme-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex items-center gap-2 text-xs font-black text-shinme-primary">
            <Headphones className="size-4" /> {tr("Nghe hiểu Choukai", "Choukai Listening", "聴解")}
          </div>
          <p className="mt-1 text-xs text-shinme-muted">
            {tr(
              "Trình phát MP3 giới hạn số lượt nghe (1 lần / 2 lần / Không giới hạn) sát kỳ thi thật.",
              "MP3 player with replay limits (1x / 2x / unlimited) mirroring real JLPT.",
              "本番同様の再生回数制限（1回 / 2回 / 無制限）付き音声プレーヤー。"
            )}
          </p>
        </div>
      </div>

      {/* Loading state */}
      {isLoading ? (
        <div className="space-y-4">
          {[1, 2].map((i) => (
            <div key={i} className="h-44 rounded-3xl border border-shinme-border bg-shinme-surface/60 p-6 animate-pulse" />
          ))}
        </div>
      ) : filteredTests.length === 0 ? (
        <div className="rounded-3xl border-2 border-dashed border-shinme-border bg-shinme-surface p-12 text-center">
          <div className="mx-auto grid size-16 place-items-center rounded-2xl bg-shinme-leaf text-shinme-primary">
            <GraduationCap className="size-8" />
          </div>
          <h3 className="mt-4 text-lg font-black text-shinme-ink">
            {tr("Chưa có đề thi nào", "No Exams Available", "試験がありません")}
          </h3>
          <p className="mt-1 text-sm text-shinme-muted">
            {tr(
              "Không tìm thấy đề thi phù hợp với lớp học hoặc bộ lọc hiện tại.",
              "No tests match your class or currently selected filters.",
              "クラスまたは検索条件に一致する試験が見つかりません。"
            )}
          </p>
          {role !== "student" && (
            <Button asChild className="mt-5">
              <Link href="/portal/tests/create">
                <FilePlus2 className="size-4" /> {tr("Tạo đề thi đầu tiên", "Create First Exam", "最初の試験を作成")}
              </Link>
            </Button>
          )}
        </div>
      ) : (
        /* Test Cards List */
        <div className="space-y-4">
          {filteredTests.map((test) => {
            // Find student's submissions for this test
            const myAttempts = submissions.filter(
              (s) =>
                s.testId === test.id &&
                (s.studentId === user.id ||
                  s.studentCode === user.code ||
                  (firebaseUser && s.studentId === firebaseUser.uid))
            );
            const allTestAttempts = submissions.filter((s) => s.testId === test.id);
            const inProgressAttempt = myAttempts.find((s) => s.isComplete === false) || null;
            const completedAttempts = myAttempts.filter((s) => s.isComplete !== false);
            const bestAttempt =
              completedAttempts.length > 0
                ? completedAttempts.reduce((best, curr) => (curr.score > best.score ? curr : best))
                : null;
            const hasLocalDraft = Boolean(localDraftTestIds[test.id]);
            const isResumable = Boolean(inProgressAttempt) || hasLocalDraft;

            const stdCount = countByType(test, "standard");
            const starCount = countByType(test, "star");
            const dokkaiCount = countByType(test, "dokkai");
            const choukaiCount = countByType(test, "choukai");

            return (
              <div
                key={test.id}
                className="rounded-3xl border border-shinme-border bg-shinme-surface p-6 shadow-[var(--shadow-card)] transition-all hover:border-shinme-accent/60 hover:shadow-[var(--shadow-lift)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-2 max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg bg-shinme-primary px-2.5 py-0.5 font-mono text-xs font-black text-white">
                        {test.code}
                      </span>
                      <Badge tone="leaf">JLPT {test.level}</Badge>
                      <Badge tone="neutral">{test.className}</Badge>
                      {test.shuffleQuestions && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-shinme-leaf-faint px-2.5 py-0.5 text-xs font-bold text-shinme-primary border border-shinme-accent/40">
                          <Shuffle className="size-3" /> {tr("Trộn câu ngẫu nhiên", "Randomized Order", "ランダム出題")}
                        </span>
                      )}
                    </div>

                    <h2 className="text-xl font-black text-shinme-ink">{test.title}</h2>
                    {test.titleJa && (
                      <FuriganaText
                        text={test.titleJa}
                        className="block text-sm font-bold text-shinme-primary"
                      />
                    )}

                    {/* Question Type Pills */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {stdCount > 0 && (
                        <span className="rounded-full bg-shinme-bg px-3 py-1 text-xs font-bold text-shinme-ink-soft border border-shinme-line">
                          {tr("Goi / Bunpou", "Goi / Bunpou", "語彙・文法")}: <strong>{stdCount} {tr("câu", "items", "問")}</strong>
                        </span>
                      )}
                      {starCount > 0 && (
                        <span className="rounded-full bg-shinme-bg px-3 py-1 text-xs font-bold text-shinme-ink-soft border border-shinme-line">
                          {tr("Dấu sao ★", "Star ★", "★問題")}: <strong>{starCount} {tr("câu", "items", "問")}</strong>
                        </span>
                      )}
                      {dokkaiCount > 0 && (
                        <span className="rounded-full bg-shinme-bg px-3 py-1 text-xs font-bold text-shinme-ink-soft border border-shinme-line">
                          {tr("Đọc hiểu Dokkai", "Dokkai", "読解")}: <strong>{dokkaiCount} {tr("câu", "items", "問")}</strong>
                        </span>
                      )}
                      {choukaiCount > 0 && (
                        <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-900 border border-amber-200">
                          {tr("Nghe Choukai", "Choukai", "聴解")}: <strong>{choukaiCount} {tr("câu", "items", "問")}</strong>
                        </span>
                      )}
                    </div>

                    {/* Metadata */}
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-2 text-xs font-semibold text-shinme-muted">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3.5 text-shinme-primary" /> {tr("Thời gian:", "Time:", "試験時間：")}{" "}
                        <strong className="tabular text-shinme-ink">{test.durationMinutes} {tr("phút", "mins", "分")}</strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Award className="size-3.5 text-shinme-primary" /> {tr("Điểm đạt:", "Pass score:", "合格点：")}{" "}
                        <strong className="tabular text-shinme-ink">
                          {test.passScore}/{getJLPTDisplayMaxScore(test)} {tr("điểm", "pts", "点")}
                        </strong>
                      </span>
                      {test.deadline && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="size-3.5 text-shinme-danger" /> {tr("Hạn chót:", "Deadline:", "締切：")}{" "}
                          <strong className="tabular text-shinme-danger">
                            {new Date(test.deadline).toLocaleString(lang === "vi" ? "vi-VN" : lang === "ja" ? "ja-JP" : "en-US", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </strong>
                        </span>
                      )}
                      <span>
                        {tr("Số lượt làm:", "Attempts:", "受験回数：")}{" "}
                        <strong className="text-shinme-ink">
                          {test.maxAttempts === 0
                            ? tr("Không giới hạn", "Unlimited", "無制限")
                            : tr(`Tối đa ${test.maxAttempts} lần`, `Up to ${test.maxAttempts} times`, `最大 ${test.maxAttempts}回`)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {/* Right Column Action */}
                  <div className="flex w-full flex-col items-stretch gap-3 sm:w-auto sm:min-w-[200px] sm:items-end">
                    {role === "student" ? (
                      <>
                        {inProgressAttempt ? (
                          <div className="rounded-2xl border border-amber-300 bg-amber-50/80 px-4 py-2.5 text-left sm:text-right">
                            <span className="inline-flex items-center gap-1 text-xs font-black text-amber-900">
                              <Clock className="size-3.5" />{" "}
                              {tr(
                                `Đang làm dở (${inProgressAttempt.completedSections?.length || 0}/3 phần)`,
                                `In Progress (${inProgressAttempt.completedSections?.length || 0}/3 sections)`,
                                `受験中（${inProgressAttempt.completedSections?.length || 0}/3パート完了）`
                              )}
                            </span>
                            <p className="tabular text-xs font-bold text-amber-800">
                              {tr("Điểm tạm tính:", "Current score:", "現在の得点：")}{" "}
                              {inProgressAttempt.score}/{inProgressAttempt.totalPoints}
                            </p>
                          </div>
                        ) : bestAttempt ? (
                          <div className="rounded-2xl border border-shinme-accent/40 bg-shinme-leaf-faint px-4 py-2.5 text-left sm:text-right">
                            <span className="inline-flex items-center gap-1 text-xs font-black text-shinme-primary">
                              <CheckCircle2 className="size-3.5" /> {tr(`Đã hoàn thành (${completedAttempts.length} lượt)`, `Completed (${completedAttempts.length} attempts)`, `完了済み（${completedAttempts.length}回）`)}
                            </span>
                            <p className="tabular text-lg font-black text-shinme-ink">
                              {tr("Điểm cao nhất:", "Best score:", "最高点：")} {bestAttempt.score}/{bestAttempt.totalPoints}
                            </p>
                          </div>
                        ) : hasLocalDraft ? (
                          <Badge tone="warn" className="self-start sm:self-end">
                            {tr("Đang làm dở", "In Progress", "受験中")}
                          </Badge>
                        ) : (
                          <Badge tone="warn" className="self-start sm:self-end">{tr("Chưa làm bài", "Not submitted", "未受験")}</Badge>
                        )}

                        <div className="flex flex-wrap gap-2 sm:justify-end">
                          {bestAttempt && (
                            <Button asChild variant="outline" size="md">
                              <Link href={`/portal/tests/${test.id}/take?mode=review`}>
                                {tr("Xem lại bài làm", "Review Attempt", "解答を確認")}
                              </Link>
                            </Button>
                          )}
                          <Button asChild size="md">
                            <Link href={`/portal/tests/${test.id}/take`}>
                              {isResumable
                                ? tr("Tiếp tục làm bài (Resume)", "Resume Exam", "試験を再開する (Resume)")
                                : bestAttempt
                                  ? tr("Làm lại đề thi", "Retake Exam", "再受験する")
                                  : tr("Vào phòng thi ngay", "Enter Exam Room", "試験室へ入る")}
                              <ArrowRight />
                            </Link>
                          </Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-2xl bg-shinme-bg px-4 py-2.5 text-right border border-shinme-line">
                          <span className="text-xs font-bold text-shinme-muted">{tr("Lượt nộp của lớp", "Submissions", "提出数")}</span>
                          <p className="tabular text-lg font-black text-shinme-primary">
                            {allTestAttempts.length} {tr("bài nộp", "submissions", "件")}
                          </p>
                        </div>

                        <div className="flex flex-wrap justify-end gap-2">
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/portal/tests/${test.id}/take?mode=live`}>
                              {tr("Xem đề (Chữa bài)", "Live View", "問題表示（解説用）")}
                            </Link>
                          </Button>
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/portal/tests/create?editId=${test.id}`}>
                              {tr("Sửa đề", "Edit", "編集")}
                            </Link>
                          </Button>
                          <Button asChild size="sm">
                            <Link href={`/portal/gradebook?testId=${test.id}`}>
                              <BarChart3 /> {tr("Phân tích điểm", "Analytics", "成績分析")}
                            </Link>
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

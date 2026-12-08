"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  FileUp,
  Filter,
  FileText,
  GraduationCap,
  Headphones,
  Image as ImageIcon,
  ListTodo,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Save,
  Search,
  Send,
  Star,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Volume2,
  X,
  XCircle,
  ClipboardList,
} from "lucide-react";
import { FuriganaText } from "@/components/furigana-text";
import { PdfImportDialog } from "@/components/portal/pdf-import-dialog";
import { BatchAnswerDialog } from "@/components/portal/batch-answer-dialog";
import type { TestQuestion } from "@/lib/test-center-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useRole } from "@/lib/role-context";
import { useTranslation } from "@/lib/i18n/context";
import {
  getAssignments,
  getAssignmentAnswerKey,
  saveAssignment,
  deleteAssignment,
  submitAssignmentAnswer,
  gradeAssignmentSubmission,
  uploadExamChoukaiAudio,
  uploadExamPosterImage,
  getClasses,
  getAllUsers,
} from "@/lib/db/services";
import { compressPosterImage } from "@/lib/image-utils";
import type {
  AssignmentAudioBlock,
  AssignmentReadingBlock,
  AssignmentDoc,
  AssignmentSubmissionInfo,
  ClassDoc,
  UserProfileDoc,
} from "@/lib/db/schema";

const QUICK_FEEDBACKS_VI = [
  "Phát âm và ngữ điệu rất tự nhiên!",
  "Chú ý thêm cách dùng trợ từ に và で.",
  "Phần chia thể bị động (受身形) cần ôn tập thêm một chút.",
  "Chữ Kanji viết đúng thứ tự nét và rất đẹp!",
  "Làm bài rất tốt, lập luận rõ ràng và giữ vững phong độ nhé! ♡",
  "Cần đọc kỹ lại mạch chuyển ý trong đoạn văn Đọc hiểu.",
];

const QUICK_FEEDBACKS_EN = [
  "Very natural pronunciation and intonation!",
  "Pay extra attention to particles に and で usage.",
  "Passive form (受身形) conjugation needs a bit more review.",
  "Kanji stroke order is accurate and looks wonderful!",
  "Great work, clear reasoning and keep up the momentum! ♡",
  "Review the transitions and argument flow in the Reading section.",
];

const QUICK_FEEDBACKS_JA = [
  "発音とイントネーションがとても自然です！",
  "助詞「に」と「で」の使い分けにもう少し注意しましょう。",
  "受身形（うけみけい）の活用をもう一度復習しましょう。",
  "漢字の書き順が正確でとても綺麗です！",
  "よくできました。論理が明確で素晴らしいです。この調子で頑張りましょう！♡",
  "読解文の接続詞や話の流れをもう一度丁寧に確認しましょう。",
];

export default function AssignmentsPage() {
  const { role, user, firebaseUser } = useRole();
  const { lang, tr } = useTranslation();

  const assignmentTypeLabel = (type: string) => {
    if (type === "Ngữ pháp") return tr("Ngữ pháp", "Grammar", "文法");
    if (type === "Đọc hiểu") return tr("Đọc hiểu", "Reading", "読解");
    if (type === "Nghe hiểu") return tr("Nghe hiểu", "Listening", "聴解");
    if (type === "Kaiwa") return tr("Kaiwa", "Conversation", "会話");
    if (type === "Tổng hợp") return tr("Tổng hợp", "Comprehensive", "総合");
    return type;
  };
  const [assignments, setAssignments] = useState<AssignmentDoc[]>([]);
  const [classes, setClasses] = useState<ClassDoc[]>([]);
  const [students, setStudents] = useState<UserProfileDoc[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Filters
  const [filterType, setFilterType] = useState<string>("ALL");
  const [filterClass, setFilterClass] = useState<string>("ALL");
  const [search, setSearch] = useState("");

  // Dialogs
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingAssignmentId, setEditingAssignmentId] = useState<string | null>(null);
  const [viewingItem, setViewingItem] = useState<AssignmentDoc | null>(null);
  const [isSubmittingNew, setIsSubmittingNew] = useState(false);
  const [isPdfImportOpen, setIsPdfImportOpen] = useState(false);
  const [isBatchAnswerOpen, setIsBatchAnswerOpen] = useState(false);
  const isCreatingRef = useRef(false);
  const draftAsgIdRef = useRef<string>(`asg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);

  // Student submission / read-only review modal
  const [submittingItem, setSubmittingItem] = useState<AssignmentDoc | null>(null);
  const [studentAnswerInput, setStudentAnswerInput] = useState("");
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});
  const [quizResult, setQuizResult] = useState<{
    score: number;
    maxScore: number;
    answerKey: Record<string, number>;
  } | null>(null);
  const [isLoadingQuizReview, setIsLoadingQuizReview] = useState(false);
  const [isSavingSubmission, setIsSavingSubmission] = useState(false);
  const isSubmittingQuizRef = useRef(false);

  // Sensei grading modal
  const [gradingItem, setGradingItem] = useState<AssignmentDoc | null>(null);
  const [selectedStudentUid, setSelectedStudentUid] = useState<string>("");
  const [scoreInput, setScoreInput] = useState<number>(10);
  const [feedbackInput, setFeedbackInput] = useState<string>("");
  const [isSavingGrade, setIsSavingGrade] = useState(false);

  // New assignment form state
  const [formCode, setFormCode] = useState("");
  const [formTitle, setFormTitle] = useState("");
  const [formTitleJa, setFormTitleJa] = useState("");
  const [formClassId, setFormClassId] = useState("cls-n3-246");
  const [formLevel, setFormLevel] = useState<"N5" | "N4" | "N3" | "N2" | "N1" | "KAIWA">("N3");
  const [formType, setFormType] = useState<"Kanji" | "Ngữ pháp" | "Đọc hiểu" | "Nghe hiểu" | "Kaiwa" | "Tổng hợp">("Ngữ pháp");
  const [formDueDate, setFormDueDate] = useState("2026-11-30");
  const [formQuestionsCount, setFormQuestionsCount] = useState<number>(5);
  const [formMaxScore, setFormMaxScore] = useState<number>(10);
  const [formDescription, setFormDescription] = useState("");
  const [formAudioBlocks, setFormAudioBlocks] = useState<AssignmentAudioBlock[]>([]);
  const [uploadingAudioBlockId, setUploadingAudioBlockId] = useState<string | null>(null);
  const [audioBlockUploadPct, setAudioBlockUploadPct] = useState(0);
  const [formReadingBlocks, setFormReadingBlocks] = useState<AssignmentReadingBlock[]>([]);
  const [uploadingReadingBlockId, setUploadingReadingBlockId] = useState<string | null>(null);
  const [formQuestions, setFormQuestions] = useState<TestQuestion[]>([]);

  const readingTypeLabel = (t?: AssignmentReadingBlock["passageType"]) => {
    if (t === "short") return tr("Đoản văn", "Short Passage", "短文");
    if (t === "medium") return tr("Trung văn", "Medium Passage", "中文");
    if (t === "long") return tr("Trường văn", "Long Passage", "長文");
    if (t === "info") return tr("Tìm kiếm thông tin", "Info Retrieval", "情報検索");
    return tr("Đọc hiểu", "Reading", "読解");
  };

  const applyFuriganaToInput = (
    elementId: string,
    currentVal: string,
    onUpdate: (next: string) => void
  ) => {
    const el = document.getElementById(elementId) as HTMLTextAreaElement | HTMLInputElement | null;
    if (!el) return;
    const start = el.selectionStart ?? currentVal.length;
    const end = el.selectionEnd ?? currentVal.length;
    const selected = currentVal.slice(start, end);
    const placeholder = "よみ";
    const inserted = selected ? `${selected}[${placeholder}]` : `漢字[${placeholder}]`;
    const nextVal = currentVal.slice(0, start) + inserted + currentVal.slice(end);
    onUpdate(nextVal);
    const bracketPos = start + inserted.indexOf("[") + 1;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(bracketPos, bracketPos + placeholder.length);
    });
  };

  const applyUnderlineToInput = (
    elementId: string,
    currentVal: string,
    onUpdate: (next: string) => void
  ) => {
    const el = document.getElementById(elementId) as HTMLTextAreaElement | HTMLInputElement | null;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (start === end) {
      toast.info(
        tr(
          "Hãy bôi đen đoạn chữ cần gạch chân rồi bấm nút này.",
          "Highlight the text you want to underline first, then click this button.",
          "下線を引きたい文字を選択してから押してください。"
        )
      );
      el.focus();
      return;
    }
    const selected = currentVal.slice(start, end);
    const wrapped =
      selected.startsWith("<u>") && selected.endsWith("</u>")
        ? selected.slice(3, -4)
        : `<u>${selected}</u>`;
    const nextVal = currentVal.slice(0, start) + wrapped + currentVal.slice(end);
    onUpdate(nextVal);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start, start + wrapped.length);
    });
  };

  const handleAddReadingBlock = (passageType: AssignmentReadingBlock["passageType"] = "medium") => {
    const blockId = `rb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const blockNum = formReadingBlocks.length + 1;
    const newBlock: AssignmentReadingBlock = {
      id: blockId,
      title: `${tr("Bài đọc", "Passage", "読解")} ${blockNum} — ${readingTypeLabel(passageType)}`,
      passageType,
      passageText: "",
    };
    const starterQ: TestQuestion = {
      id: `rq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      type: "dokkai",
      section: "bunpou_dokkai",
      passageGroupId: blockId,
      mondaiLabel: "",
      grammarPoint: "",
      points: 1,
      prompt: tr(
        "Đọc đoạn văn trên và chọn đáp án đúng nhất (Câu 1)",
        "Read the passage above and choose the best answer (Q1)",
        "上の文章を読んで最もよいものを1つ選びなさい（問1）"
      ),
      options: ["1", "2", "3", "4"],
      correctIndex: -1,
      explanation: "",
    };
    setFormReadingBlocks((prev) => [...prev, newBlock]);
    setFormType("Đọc hiểu");
    const nextQs = [...formQuestions, starterQ];
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length);
    setFormMaxScore(nextQs.length);
  };

  const handleAddQuestionToReadingBlock = (blockId: string) => {
    const existingInBlock = formQuestions.filter((q) => q.passageGroupId === blockId).length;
    const newQ: TestQuestion = {
      id: `rq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      type: "dokkai",
      section: "bunpou_dokkai",
      passageGroupId: blockId,
      mondaiLabel: "",
      grammarPoint: "",
      points: 1,
      prompt: tr(
        `Đọc đoạn văn trên và chọn đáp án đúng nhất (Câu ${existingInBlock + 1})`,
        `Read the passage above and choose the best answer (Q${existingInBlock + 1})`,
        `上の文章を読んで最もよいものを1つ選びなさい（問${existingInBlock + 1}）`
      ),
      options: ["1", "2", "3", "4"],
      correctIndex: -1,
      explanation: "",
    };
    const nextQs = [...formQuestions, newQ];
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length);
    setFormMaxScore(nextQs.length);
  };

  const handleDeleteReadingBlock = (blockId: string) => {
    setFormReadingBlocks((prev) => prev.filter((b) => b.id !== blockId));
    const nextQs = formQuestions.filter((q) => q.passageGroupId !== blockId);
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length || 5);
    setFormMaxScore(nextQs.length || 10);
  };

  const handleUploadReadingImage = async (blockId: string, file: File) => {
    try {
      setUploadingReadingBlockId(blockId);
      const { blob, dataUrl } = await compressPosterImage(file);
      let url = dataUrl;
      try {
        url = await uploadExamPosterImage(blob);
      } catch {
        url = dataUrl;
      }
      setFormReadingBlocks((prev) =>
        prev.map((b) => (b.id === blockId ? { ...b, passageImageUrl: url } : b))
      );
      toast.success(
        tr("Đã tải ảnh bài đọc lên thành công!", "Reading passage image uploaded!", "読解画像をアップロードしました！")
      );
    } catch (err) {
      console.error("Upload reading block image error:", err);
      toast.error(
        tr("Không thể tải ảnh bài đọc lên. Vui lòng thử lại.", "Failed to upload image.", "画像をアップロードできませんでした。")
      );
    } finally {
      setUploadingReadingBlockId(null);
    }
  };

  const handleAddManualStarQuestion = () => {
    const idx = formQuestions.length + 1;
    const newQ: TestQuestion = {
      id: `asg-star-${Date.now().toString(36)}-${idx}`,
      type: "star",
      section: "bunpou_dokkai",
      mondaiLabel: "",
      points: 1,
      prompt: tr("★ に入る最もよいものを1つ選びなさい。", "Choose the best answer for ★.", "★ に入る最もよいものを1つ選びなさい。"),
      starPrefix: "",
      starSuffix: "",
      starSlotIndex: 2,
      options: ["", "", "", ""],
      correctIndex: -1,
      grammarPoint: "",
      explanation: "",
    };
    const next = [...formQuestions, newQ];
    setFormQuestions(next);
    setFormQuestionsCount(next.length);
    setFormMaxScore(next.length);
  };

  const handleAddAudioBlock = () => {
    const blockId = `ab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const blockNum = formAudioBlocks.length + 1;
    const newBlock: AssignmentAudioBlock = {
      id: blockId,
      title: tr(`File nghe ${blockNum}`, `Audio Track ${blockNum}`, `音声ファイル ${blockNum}`),
      audioUrl: "",
    };
    const starterQ: TestQuestion = {
      id: `aq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      type: "choukai",
      section: "choukai",
      audioBlockId: blockId,
      mondaiLabel: "",
      grammarPoint: "",
      points: 1,
      prompt: tr(`Nghe đoạn băng và chọn đáp án đúng (Câu 1)`, `Listen and choose the best answer (Q1)`, `音声を聞いて最もよいものを選んでください（1番）`),
      options: ["1", "2", "3", "4"],
      correctIndex: -1,
      explanation: "",
    };
    setFormAudioBlocks((prev) => [...prev, newBlock]);
    setFormType("Nghe hiểu");
    const nextQs = [...formQuestions, starterQ];
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length);
    setFormMaxScore(nextQs.length);
  };

  const handleAddQuestionToAudioBlock = (blockId: string) => {
    const existingInBlock = formQuestions.filter((q) => q.audioBlockId === blockId).length;
    const newQ: TestQuestion = {
      id: `aq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      type: "choukai",
      section: "choukai",
      audioBlockId: blockId,
      mondaiLabel: "",
      grammarPoint: "",
      points: 1,
      prompt: tr(
        `Nghe đoạn băng và chọn đáp án đúng (Câu ${existingInBlock + 1})`,
        `Listen and choose the best answer (Q${existingInBlock + 1})`,
        `音声を聞いて最もよいものを選んでください（${existingInBlock + 1}番）`
      ),
      options: ["1", "2", "3", "4"],
      correctIndex: -1,
      explanation: "",
    };
    const nextQs = [...formQuestions, newQ];
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length);
    setFormMaxScore(nextQs.length);
  };

  const handleDeleteAudioBlock = (blockId: string) => {
    setFormAudioBlocks((prev) => prev.filter((b) => b.id !== blockId));
    const nextQs = formQuestions.filter((q) => q.audioBlockId !== blockId);
    setFormQuestions(nextQs);
    setFormQuestionsCount(nextQs.length || 5);
    setFormMaxScore(nextQs.length || 10);
  };

  const handleUploadBlockAudio = async (blockId: string, file: File) => {
    if (file.size > 100 * 1024 * 1024) {
      toast.error(
        tr(
          "File nghe vượt quá 100MB. Vui lòng nén nhẹ lại (MP3 128kbps).",
          "Audio file exceeds 100MB limit.",
          "音声ファイルが100MBを超えています。"
        )
      );
      return;
    }
    try {
      setUploadingAudioBlockId(blockId);
      setAudioBlockUploadPct(5);
      const uploaded = await uploadExamChoukaiAudio(file, (pct) => setAudioBlockUploadPct(pct));
      setFormAudioBlocks((prev) =>
        prev.map((b) =>
          b.id === blockId
            ? {
                ...b,
                audioUrl: uploaded.url,
                audioPath: uploaded.path,
                audioName: uploaded.name,
              }
            : b
        )
      );
      toast.success(
        tr(
          `Đã tải lên file nghe "${uploaded.name}" (${uploaded.sizeFormatted})!`,
          `Uploaded "${uploaded.name}" (${uploaded.sizeFormatted})!`,
          `音声「${uploaded.name}」をアップロードしました！`
        )
      );
    } catch (err) {
      console.error("Upload assignment audio block error:", err);
      toast.error(
        tr(
          "Không thể tải lên file nghe. Vui lòng thử lại hoặc dán link audio trực tiếp.",
          "Failed to upload audio. Please retry or paste a direct audio URL.",
          "音声をアップロードできませんでした。"
        )
      );
    } finally {
      setUploadingAudioBlockId(null);
      setAudioBlockUploadPct(0);
    }
  };

  const unansweredQuizCount = formQuestions.filter(
    (q) => q.correctIndex < 0 || q.correctIndex > 3
  ).length;

  const handleAssignmentPdfImported = (result: {
    questions: TestQuestion[];
    suggestedTitle?: string;
    suggestedTitleJa?: string;
    mode: "replace" | "append";
  }) => {
    const normalized = result.questions.map((q) => ({
      ...q,
      points: 1,
      mondaiLabel: "",
      grammarPoint: "",
      correctIndex: -1,
      explanation: "",
    }));
    const nextList = result.mode === "replace" ? normalized : [...formQuestions, ...normalized];
    setFormQuestions(nextList);
    setFormQuestionsCount(nextList.length);
    setFormMaxScore(nextList.length);
    if (!formTitle.trim() && result.suggestedTitle) setFormTitle(result.suggestedTitle);
    if (!formTitleJa.trim() && result.suggestedTitleJa) setFormTitleJa(result.suggestedTitleJa);
  };

  const handleAddManualQuizQuestion = () => {
    const idx = formQuestions.length + 1;
    const newQ: TestQuestion = {
      id: `q-asg-${Date.now().toString(36)}-${idx}`,
      type: "standard",
      mondaiLabel: "",
      points: 1,
      instruction: "",
      prompt: "",
      options: ["", "", "", ""],
      correctIndex: -1,
      explanation: "",
      grammarPoint: "",
    };
    const next = [...formQuestions, newQ];
    setFormQuestions(next);
    setFormQuestionsCount(next.length);
    setFormMaxScore(next.length);
  };

  // Initial data load
  const loadData = async () => {
    setIsLoading(true);
    try {
      const studentScopeUid = role === "student" ? (firebaseUser?.uid || user.id) : undefined;
      const [asgList, classList, userList] = await Promise.all([
        getAssignments(role === "student" ? user.classId : undefined, studentScopeUid),
        role === "student" ? Promise.resolve([]) : getClasses(),
        role === "student" ? Promise.resolve([]) : getAllUsers(),
      ]);
      setAssignments(asgList);
      setClasses(classList);
      setStudents(userList.filter((u) => u.role === "student"));
    } catch (error) {
      console.error("Failed to load assignments data:", error);
      toast.error(tr("Không thể tải danh sách bài tập. Vui lòng thử lại!", "Failed to load assignments. Please try again!", "課題一覧を読み込めませんでした。もう一度お試しください！"));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [role, user.classId]);

  // Filtered assignments
  const filtered = useMemo(() => {
    return assignments.filter((a) => {
      // Type filter
      if (filterType !== "ALL" && a.type !== filterType) return false;

      // Role-scoped class isolation
      if (role === "student") {
        if (a.classId !== "ALL" && (!user.classId || a.classId !== user.classId)) {
          return false;
        }
      } else if (filterClass !== "ALL" && a.classId !== "ALL" && a.classId !== filterClass) {
        return false;
      }

      // Search query
      if (search) {
        const q = search.toLowerCase();
        const matchTitle = (a.title || "").toLowerCase().includes(q);
        const matchCode = (a.code || "").toLowerCase().includes(q);
        const matchClass = (a.className || "").toLowerCase().includes(q);
        if (!matchTitle && !matchCode && !matchClass) return false;
      }

      return true;
    });
  }, [assignments, filterType, filterClass, search, role, user.classId]);

  // Open Create dialog cleanly for a brand-new assignment
  const handleOpenCreateNew = () => {
    setEditingAssignmentId(null);
    draftAsgIdRef.current = `asg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setFormCode("");
    setFormTitle("");
    setFormTitleJa("");
    setFormDescription("");
    setFormAudioBlocks([]);
    setFormReadingBlocks([]);
    setFormQuestions([]);
    setFormQuestionsCount(5);
    setFormMaxScore(10);
    setIsCreateOpen(true);
  };

  // Open Edit dialog for an existing assignment (hydrates content + answer keys for Sensei)
  const handleOpenEditAssignment = async (item: AssignmentDoc) => {
    setEditingAssignmentId(item.id);
    draftAsgIdRef.current = item.id;
    setFormCode(item.code || "");
    setFormTitle(item.title || "");
    setFormTitleJa(item.titleJa || "");
    setFormClassId(item.classId || "ALL");
    setFormLevel(item.level || "N3");
    setFormType(item.type || "Ngữ pháp");
    setFormDueDate(item.dueDate || "2026-11-30");
    setFormQuestionsCount(item.questionsCount || 5);
    setFormMaxScore(item.maxScore || 10);
    setFormDescription(item.description || "");
    setFormAudioBlocks(item.audioBlocks || []);
    setFormReadingBlocks(item.readingBlocks || []);

    if (item.questions && item.questions.length > 0) {
      try {
        const keyMap = await getAssignmentAnswerKey(item.id);
        const hydrated = item.questions.map((q) => ({
          ...q,
          correctIndex: typeof keyMap[q.id] === "number" ? keyMap[q.id] : q.correctIndex,
        }));
        setFormQuestions(hydrated);
      } catch {
        setFormQuestions(item.questions);
      }
    } else {
      setFormQuestions([]);
    }
    setIsCreateOpen(true);
  };

  // Handle student answer submission OR read-only review after submission
  const handleOpenStudentSubmission = async (item: AssignmentDoc, reviewOnly = false) => {
    setSubmittingItem(item);
    const existing = getStudentSubmission(item);
    setStudentAnswerInput(existing?.studentAnswer || "");
    setQuizAnswers(existing?.answers || {});
    setQuizResult(null);
    isSubmittingQuizRef.current = false;

    if (reviewOnly && item.questions && item.questions.length > 0 && firebaseUser) {
      try {
        setIsLoadingQuizReview(true);
        const idToken = await firebaseUser.getIdToken();
        const res = await fetch(`/api/assignments/${encodeURIComponent(item.id)}/review`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.submission) {
          const sub = data.submission as AssignmentSubmissionInfo;
          setQuizAnswers(sub.answers || {});
          setQuizResult({
            score: sub.score ?? 0,
            maxScore: sub.maxScore ?? item.questions.length,
            answerKey: (data.answerKey || {}) as Record<string, number>,
          });
        } else {
          toast.error(data?.error || tr("Không thể tải lại đáp án bài làm.", "Could not load quiz review.", "解答レビューを読み込めませんでした。"));
        }
      } catch {
        toast.error(tr("Lỗi kết nối khi tải bài làm.", "Network error loading review.", "解答の読み込み中に通信エラーが発生しました。"));
      } finally {
        setIsLoadingQuizReview(false);
      }
    }
  };

  const handleSubmitQuizAssignment = async () => {
    if (!submittingItem || !submittingItem.questions || submittingItem.questions.length === 0) return;
    if (isSubmittingQuizRef.current) return;
    if (!firebaseUser) {
      toast.error(tr("Vui lòng đăng nhập để nộp bài.", "Please sign in to submit.", "提出するにはログインしてください。"));
      return;
    }

    const totalQ = submittingItem.questions.length;
    const answeredCount = Object.keys(quizAnswers).length;
    if (answeredCount < totalQ) {
      toast.error(
        tr(
          `Bạn mới chọn ${answeredCount}/${totalQ} câu. Hãy hoàn thành đủ các câu trước khi nộp!`,
          `You answered ${answeredCount}/${totalQ} questions. Please complete all questions first!`,
          `現在 ${answeredCount}/${totalQ} 問回答済みです。全問回答してから提出してください！`
        )
      );
      return;
    }

    isSubmittingQuizRef.current = true;
    setIsSavingSubmission(true);
    try {
      const idToken = await firebaseUser.getIdToken();
      const res = await fetch(`/api/assignments/${encodeURIComponent(submittingItem.id)}/submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ answers: quizAnswers }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || tr("Không thể chấm bài trên máy chủ.", "Failed to submit quiz.", "サーバーでの採点に失敗しました。"));
        isSubmittingQuizRef.current = false;
        return;
      }

      const sub = data.submission as AssignmentSubmissionInfo;
      const answerKey = (data.answerKey || {}) as Record<string, number>;
      const studentUid = firebaseUser.uid;

      setAssignments((prev) =>
        prev.map((a) =>
          a.id === submittingItem.id
            ? {
                ...a,
                submissions: {
                  ...(a.submissions || {}),
                  [studentUid]: sub,
                },
              }
            : a
        )
      );

      setQuizResult({
        score: sub.score ?? 0,
        maxScore: sub.maxScore ?? totalQ,
        answerKey,
      });

      toast.success(
        tr(
          `Đã nộp bài! Kết quả: ${sub.score}/${sub.maxScore} điểm`,
          `Submitted! Score: ${sub.score}/${sub.maxScore}`,
          `提出完了！結果：${sub.score}/${sub.maxScore}点`
        )
      );
    } catch (err) {
      console.error("Quiz assignment submit error:", err);
      toast.error(tr("Lỗi kết nối khi nộp bài.", "Network error while submitting.", "提出中に通信エラーが発生しました。"));
      isSubmittingQuizRef.current = false;
    } finally {
      setIsSavingSubmission(false);
    }
  };

  const handleSaveStudentSubmission = async () => {
    if (!submittingItem) return;
    if (!studentAnswerInput.trim()) {
      toast.error(tr("Vui lòng nhập nội dung bài làm của bạn!", "Please enter your submission answer!", "解答内容を入力してください！"));
      return;
    }

    setIsSavingSubmission(true);
    try {
      const studentUid = user.id || "Qplmanq1aofX7kaNEW0ZYIpe3oV2";
      await submitAssignmentAnswer(submittingItem.id, studentUid, {
        studentName: user.name || "Lê Hoàng Nam",
        studentCode: user.code || "HV-202601",
        studentAnswer: studentAnswerInput,
        maxScore: submittingItem.maxScore || 10,
        status: "submitted",
      });

      // Update local state
      setAssignments((prev) =>
        prev.map((a) => {
          if (a.id !== submittingItem.id) return a;
          const updatedSubmissions = {
            ...(a.submissions || {}),
            [studentUid]: {
              ...(a.submissions?.[studentUid] || {}),
              studentName: user.name || "Lê Hoàng Nam",
              studentCode: user.code || "HV-202601",
              studentAnswer: studentAnswerInput,
              maxScore: submittingItem.maxScore || 10,
              submittedAt: new Date().toISOString(),
              status: "submitted" as const,
            },
          };
          return { ...a, submissions: updatedSubmissions };
        })
      );

      toast.success(
        tr("Đã nộp bài tập thành công!", "Assignment submitted successfully!", "課題を提出しました！"),
        {
          description: tr(
            "Sensei sẽ xem và chấm điểm cho bạn sớm nhất.",
            "Sensei will review and grade your work soon.",
            "講師が確認し、まもなく採点します。"
          ),
        }
      );
      setSubmittingItem(null);
    } catch (error) {
      console.error("Error submitting assignment:", error);
      toast.error(tr("Nộp bài thất bại. Vui lòng kiểm tra lại kết nối mạng!", "Submission failed. Please check your network connection!", "提出に失敗しました。ネットワーク接続をご確認ください！"));
    } finally {
      setIsSavingSubmission(false);
    }
  };

  // Helper to get student's submission from assignment
  const getStudentSubmission = (item: AssignmentDoc): AssignmentSubmissionInfo | undefined => {
    if (!item.submissions) return undefined;
    const uid = user.id;
    // Check by user.id, or fallback matches for Nam Le
    if (uid && item.submissions[uid]) return item.submissions[uid];
    if (item.submissions["Qplmanq1aofX7kaNEW0ZYIpe3oV2"]) return item.submissions["Qplmanq1aofX7kaNEW0ZYIpe3oV2"];
    if (item.submissions["hv-202601"]) return item.submissions["hv-202601"];
    // Check by studentCode
    const matchByCode = Object.values(item.submissions).find((s) => s.studentCode === user.code);
    return matchByCode;
  };

  // Open sensei grading modal
  const openGradingModal = (item: AssignmentDoc) => {
    setGradingItem(item);

    // Find class students
    const classStudents = students.filter(
      (s) => item.classId === "ALL" || s.classId === item.classId
    );

    // Pick first student with submission or first student in class
    const firstWithSub = classStudents.find((s) => item.submissions?.[s.uid]?.status === "submitted");
    const chosenUid = firstWithSub ? firstWithSub.uid : classStudents[0]?.uid || "Qplmanq1aofX7kaNEW0ZYIpe3oV2";

    setSelectedStudentUid(chosenUid);
    const existing = item.submissions?.[chosenUid];
    setScoreInput(existing?.score ?? (item.maxScore ? Math.floor(item.maxScore * 0.9) : 10));
    setFeedbackInput(
      existing?.feedback ||
        tr(
          "Em hoàn thành bài rất tốt! Cần chú ý thêm một số cấu trúc phức tạp hơn.",
          "Great job completing this assignment! Pay attention to advanced sentence structures.",
          "よくできました！より複雑な文型にもう少し注意しましょう。"
        )
    );
  };

  const handleSelectStudentToGrade = (uid: string) => {
    setSelectedStudentUid(uid);
    if (!gradingItem) return;
    const existing = gradingItem.submissions?.[uid];
    setScoreInput(existing?.score ?? (gradingItem.maxScore ? Math.floor(gradingItem.maxScore * 0.9) : 10));
    setFeedbackInput(
      existing?.feedback ||
        tr(
          "Em hoàn thành bài rất tốt! Cần chú ý thêm một số cấu trúc phức tạp hơn.",
          "Great job completing this assignment! Pay attention to advanced sentence structures.",
          "よくできました！より複雑な文型にもう少し注意しましょう。"
        )
    );
  };

  // Save grading
  const handleSaveGrading = async () => {
    if (!gradingItem || !selectedStudentUid) return;

    setIsSavingGrade(true);
    try {
      const studentProfile = students.find((s) => s.uid === selectedStudentUid);
      const studentName = studentProfile?.fullName || "Lê Hoàng Nam";
      const studentCode = studentProfile?.code || "HV-202601";

      await gradeAssignmentSubmission(gradingItem.id, selectedStudentUid, {
        score: scoreInput,
        maxScore: gradingItem.maxScore,
        feedback: feedbackInput,
        studentName,
        studentCode,
      });

      // Update local state
      setAssignments((prev) =>
        prev.map((a) => {
          if (a.id !== gradingItem.id) return a;
          const existing = a.submissions?.[selectedStudentUid] || { status: "graded" as const };
          return {
            ...a,
            submissions: {
              ...(a.submissions || {}),
              [selectedStudentUid]: {
                ...existing,
                score: scoreInput,
                maxScore: a.maxScore,
                feedback: feedbackInput,
                studentName,
                studentCode,
                status: "graded" as const,
                gradedAt: new Date().toISOString(),
              },
            },
          };
        })
      );

      toast.success(
        tr(
          `Đã lưu kết quả chấm điểm cho ${studentName}!`,
          `Saved grade for ${studentName}!`,
          `${studentName} の採点結果を保存しました！`
        ),
        {
          description: tr(
            `Điểm: ${scoreInput}/${gradingItem.maxScore} · Nhận xét đã cập nhật vào tài khoản học viên.`,
            `Score: ${scoreInput}/${gradingItem.maxScore} · Feedback updated to student account.`,
            `得点：${scoreInput}/${gradingItem.maxScore} · コメントが受講生アカウントに反映されました。`
          ),
        }
      );
      setGradingItem(null);
    } catch (error) {
      console.error("Error saving grade:", error);
      toast.error(tr("Không thể lưu kết quả chấm điểm. Vui lòng thử lại!", "Failed to save grade. Please try again!", "採点結果を保存できませんでした。もう一度お試しください！"));
    } finally {
      setIsSavingGrade(false);
    }
  };

  // Handle create new assignment
  const handleCreateAssignment = async () => {
    if (isCreatingRef.current) return;
    if (!formTitle.trim()) {
      toast.error(tr("Vui lòng nhập tiêu đề bài tập!", "Please enter assignment title!", "課題タイトルを入力してください！"));
      return;
    }

    if (formQuestions.length > 0) {
      const missingNums = formQuestions
        .map((q, i) => (q.correctIndex < 0 || q.correctIndex > 3 ? i + 1 : -1))
        .filter((n) => n !== -1);
      if (missingNums.length > 0) {
        toast.error(
          tr(
            `Còn ${missingNums.length} câu chưa chọn đáp án đúng (Câu ${missingNums.slice(0, 10).join(", ")}${missingNums.length > 10 ? "..." : ""})!`,
            `${missingNums.length} questions still need a correct answer!`,
            `正解が未設定の問題が ${missingNums.length} 問あります！`
          )
        );
        return;
      }
    }

    const selectedClass = classes.find((c) => c.id === formClassId);
    const className =
      formClassId === "ALL"
        ? tr("Tất cả các lớp", "All Classes", "全クラス")
        : (selectedClass?.code || selectedClass?.name || tr("Lớp học", "Class", "クラス"));
    const code = formCode.trim() || `ASG-${Date.now().toString().slice(-4)}`;

    const cleanAudioBlocks: AssignmentAudioBlock[] = formAudioBlocks
      .filter((b) => b.audioUrl.trim().length > 0 || formQuestions.some((q) => q.audioBlockId === b.id))
      .map((b, i) => ({
        id: b.id,
        title: b.title.trim() || `File nghe ${i + 1}`,
        audioUrl: b.audioUrl.trim(),
        ...(b.audioPath ? { audioPath: b.audioPath } : {}),
        ...(b.audioName ? { audioName: b.audioName } : {}),
      }));

    const cleanReadingBlocks: AssignmentReadingBlock[] = formReadingBlocks
      .filter(
        (b) =>
          Boolean(b.passageText?.trim()) ||
          Boolean(b.passageImageUrl?.trim()) ||
          formQuestions.some((q) => q.passageGroupId === b.id)
      )
      .map((b, i) => ({
        id: b.id,
        title: b.title.trim() || `Bài đọc ${i + 1}`,
        ...(b.passageType ? { passageType: b.passageType } : {}),
        ...(b.passageText?.trim() ? { passageText: b.passageText } : {}),
        ...(b.passageImageUrl?.trim() ? { passageImageUrl: b.passageImageUrl.trim() } : {}),
      }));

    const resolvedType =
      cleanAudioBlocks.length > 0
        ? "Nghe hiểu"
        : cleanReadingBlocks.length > 0
          ? "Đọc hiểu"
          : formType;

    const isQuiz = formQuestions.length > 0;
    const newDoc: AssignmentDoc = {
      id: draftAsgIdRef.current,
      code,
      title: formTitle.trim(),
      ...(formTitleJa.trim() ? { titleJa: formTitleJa.trim() } : {}),
      classId: formClassId,
      className,
      level: formLevel,
      type: resolvedType,
      dueDate: formDueDate,
      questionsCount: isQuiz ? formQuestions.length : Number(formQuestionsCount) || 5,
      maxScore: isQuiz ? formQuestions.length : Number(formMaxScore) || 10,
      ...(formDescription.trim() ? { description: formDescription.trim() } : {}),
      ...(cleanAudioBlocks.length > 0 ? { audioBlocks: cleanAudioBlocks } : {}),
      ...(cleanReadingBlocks.length > 0 ? { readingBlocks: cleanReadingBlocks } : {}),
      ...(isQuiz
        ? {
            questions: formQuestions.map((q) => ({
              ...q,
              points: 1,
              mondaiLabel: "",
              grammarPoint: "",
            })),
          }
        : {}),
      createdBy: user.name || "Sensei Shinme",
      createdAt: new Date().toISOString(),
      submissions: {},
    };

    isCreatingRef.current = true;
    setIsSubmittingNew(true);
    try {
      await saveAssignment(newDoc);
      if (editingAssignmentId) {
        setAssignments((prev) =>
          prev.map((a) =>
            a.id === editingAssignmentId
              ? { ...newDoc, submissions: a.submissions || {} }
              : a
          )
        );
        toast.success(tr(`Đã cập nhật bài tập [${code}] thành công!`, `Updated assignment [${code}] successfully!`, `課題 [${code}] を更新しました！`));
      } else {
        setAssignments((prev) => [newDoc, ...prev]);
        toast.success(tr(`Đã tạo bài tập [${code}] thành công!`, `Created assignment [${code}] successfully!`, `課題 [${code}] を作成しました！`));
      }
      // Reset form & rotate draft ID for next assignment
      setEditingAssignmentId(null);
      draftAsgIdRef.current = `asg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      setFormAudioBlocks([]);
      setFormReadingBlocks([]);
      setFormQuestions([]);
      setFormTitle("");
      setFormTitleJa("");
      setFormCode("");
      setFormDescription("");
      setIsCreateOpen(false);
    } catch (error) {
      console.error("Failed to create assignment:", error);
      toast.error(tr("Không thể tạo bài tập. Vui lòng thử lại!", "Failed to create assignment.", "課題を作成できませんでした。もう一度お試しください！"));
    } finally {
      isCreatingRef.current = false;
      setIsSubmittingNew(false);
    }
  };

  // Handle delete assignment
  const handleDeleteAssignment = async (id: string, code: string) => {
    if (!window.confirm(tr(`Bạn có chắc chắn muốn xóa bài tập ${code} không?`, `Are you sure you want to delete assignment ${code}?`, `課題 ${code} を削除してもよろしいですか？`))) return;

    try {
      await deleteAssignment(id);
      setAssignments((prev) => prev.filter((a) => a.id !== id));
      toast.success(tr(`Đã xóa bài tập ${code}.`, `Deleted assignment ${code}.`, `課題 ${code} を削除しました。`));
    } catch (error) {
      console.error("Error deleting assignment:", error);
      toast.error(tr("Không thể xóa bài tập. Vui lòng thử lại!", "Failed to delete assignment. Please try again!", "課題を削除できませんでした。"));
    }
  };

  return (
    <div className="space-y-6 animate-[rise-in_260ms_var(--ease-out-expo)_both]">
      {/* Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-shinme-line pb-5">
        <div>
          <h1 className="text-2xl font-black text-shinme-ink sm:text-3xl">
            {tr("Bài tập & Mondai", "Assignments & Mondai", "課題・問題演習")}
          </h1>
          <p className="mt-1 text-sm font-semibold text-shinme-muted">
            {role === "student"
              ? tr(
                  "Danh sách bài tập về nhà, Mini Test và Mondai luyện thi tiếng Nhật",
                  "Homework, Mini Tests, and Japanese practice exercises",
                  "宿題・ミニテスト・JLPT問題演習の一覧"
                )
              : tr(
                  "Quản lý đề kiểm tra, chấm bài và giao bài tập theo lớp",
                  "Manage exam assignments, grading, and homework per class",
                  "クラス別の課題作成・添削・採点を管理します"
                )}
          </p>
        </div>
        {role !== "student" && (
          <Button size="sm" onClick={handleOpenCreateNew}>
            <Plus className="size-4" /> {tr("Tạo đề bài mới", "New Assignment", "新規課題作成")}
          </Button>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: "ALL", vi: "Tất cả dạng bài", en: "All Types", ja: "すべて" },
            { id: "Kanji", vi: "Kanji", en: "Kanji", ja: "漢字" },
            { id: "Ngữ pháp", vi: "Ngữ pháp", en: "Grammar", ja: "文法" },
            { id: "Đọc hiểu", vi: "Đọc hiểu", en: "Reading", ja: "読解" },
            { id: "Nghe hiểu", vi: "Nghe hiểu", en: "Listening", ja: "聴解" },
            { id: "Kaiwa", vi: "Kaiwa", en: "Conversation", ja: "会話" },
            { id: "Tổng hợp", vi: "Tổng hợp", en: "Comprehensive", ja: "総合" },
          ].map((typeItem) => (
            <button
              key={typeItem.id}
              onClick={() => setFilterType(typeItem.id)}
              className={`rounded-full px-4 py-1.5 text-xs font-bold transition-colors ${
                filterType === typeItem.id
                  ? "bg-shinme-primary text-white"
                  : "bg-shinme-surface text-shinme-ink-soft border border-shinme-border hover:bg-shinme-leaf"
              }`}
            >
              {tr(typeItem.vi, typeItem.en, typeItem.ja)}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Class Filter (For Sensei / Admin) */}
          {role !== "student" && (
            <select
              value={filterClass}
              onChange={(e) => setFilterClass(e.target.value)}
              className="h-9 rounded-full border border-shinme-border bg-shinme-surface px-3 text-xs font-bold text-shinme-ink focus:border-shinme-primary focus:outline-none"
            >
              <option value="ALL">{tr("Tất cả lớp học", "All Classes", "すべてのクラス")}</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.code} — {cls.shortName || cls.name}
                </option>
              ))}
            </select>
          )}

          {/* Search Box */}
          <div className="relative w-full sm:w-auto sm:min-w-[220px]">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-shinme-muted" />
            <input
              type="text"
              placeholder={tr("Tìm theo mã hoặc tên...", "Search by code or title...", "コード・タイトルで検索...")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-full rounded-full border border-shinme-border bg-shinme-surface pl-9 pr-4 text-xs font-medium text-shinme-ink placeholder:text-shinme-muted focus:border-shinme-primary focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Assignment List */}
      {isLoading ? (
        <div className="flex flex-col items-center justify-center py-16 text-shinme-muted space-y-3">
          <Loader2 className="size-8 animate-spin text-shinme-primary" />
          <p className="text-sm font-semibold">
            {tr("Đang tải danh sách bài tập từ dữ liệu trung tâm...", "Loading assignments from center database...", "課題データを読み込み中...")}
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-shinme-border bg-shinme-surface p-12 text-center">
          <BookOpen className="mx-auto size-12 text-shinme-muted/60" />
          <h3 className="mt-3 text-base font-bold text-shinme-ink">
            {tr("Chưa có bài tập nào", "No assignments found", "課題がありません")}
          </h3>
          <p className="mt-1 text-xs text-shinme-muted">
            {search || filterType !== "ALL" || filterClass !== "ALL"
              ? tr("Không tìm thấy bài tập phù hợp với bộ lọc hiện tại.", "No assignments match your search filter.", "条件に一致する課題が見つかりません。")
              : tr("Hiện tại chưa có bài tập nào được giao.", "No assignments have been given yet.", "まだ課題は出題されていません。")}
          </p>
          {role !== "student" && (
            <Button size="sm" onClick={() => setIsCreateOpen(true)} className="mt-4">
              <Plus className="size-4" /> {tr("Tạo bài tập đầu tiên", "Create First Assignment", "最初の課題を作成")}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid gap-4">
          {filtered.map((item) => {
            const studentSub = getStudentSubmission(item);
            const isGraded = studentSub?.status === "graded";
            const isSubmitted = studentSub?.status === "submitted";

            // Calculate submitted counts
            const submissionsCount = Object.values(item.submissions || {}).filter(
              (s) => s.status !== "todo"
            ).length;

            // Total students in this class
            const classStudents = students.filter(
              (s) => item.classId === "ALL" || s.classId === item.classId
            );
            const totalStudentsCount = classStudents.length || 12;

            return (
              <div
                key={item.id}
                className="rounded-2xl border border-shinme-border bg-shinme-surface p-5 shadow-[var(--shadow-card)] transition-shadow hover:shadow-[var(--shadow-lift)]"
              >
                <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:flex-wrap">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-black text-shinme-primary bg-shinme-leaf px-2 py-0.5 rounded">
                        {item.code}
                      </span>
                      <Badge tone="neutral">{item.level}</Badge>
                      <Badge tone="leaf">{assignmentTypeLabel(item.type)}</Badge>
                      {item.audioBlocks && item.audioBlocks.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 px-2.5 py-0.5 text-xs font-bold text-purple-900">
                          <Headphones className="size-3" />
                          {item.audioBlocks.length} {tr("file nghe", "audio", "音声")}
                        </span>
                      )}
                      {item.readingBlocks && item.readingBlocks.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-bold text-sky-900">
                          <FileText className="size-3" />
                          {item.readingBlocks.length} {tr("bài đọc", "passages", "読解")}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-shinme-muted">
                        {tr("· Lớp: ", "· Class: ", "· クラス：")}
                        <strong className="text-shinme-ink">{item.className}</strong>
                      </span>
                    </div>

                    <h3 className="text-lg font-black text-shinme-ink">{item.title}</h3>
                    {item.titleJa && (
                      <FuriganaText text={item.titleJa} className="block text-sm font-bold text-shinme-primary" />
                    )}

                    {item.description && (
                      <p className="text-xs text-shinme-ink-soft line-clamp-2 pt-0.5">
                        {item.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-3 text-xs text-shinme-muted pt-1">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Clock className="size-3.5 text-shinme-muted" /> {tr("Hạn nộp: ", "Due: ", "締切：")}
                        <strong className="font-bold text-shinme-danger">{item.dueDate}</strong>
                      </span>
                      <span>·</span>
                      <span>
                        {tr("Số câu: ", "Questions: ", "問題数：")}
                        <strong>{item.questionsCount}</strong>
                      </span>
                      <span>·</span>
                      <span>
                        {tr("Thang điểm: ", "Max Score: ", "満点：")}
                        <strong>{item.maxScore}{tr("đ", " pts", "点")}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Actions according to role */}
                  <div className="flex flex-col items-end gap-2 self-center sm:self-start">
                    {role === "student" ? (
                      isGraded ? (
                        <div className="text-right space-y-2">
                          <div>
                            <span className="inline-flex items-center gap-1 rounded-full bg-shinme-leaf px-3 py-1 text-xs font-black text-shinme-primary">
                              <CheckCircle2 className="size-3.5" /> {tr("Đã chấm điểm", "Graded", "採点済み")}
                            </span>
                            <p className="mt-1 text-lg font-black text-shinme-ink">
                              {studentSub?.score} / {item.maxScore} {tr("điểm", "pts", "点")}
                            </p>
                          </div>
                          {item.questions && item.questions.length > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenStudentSubmission(item, true)}
                              className="text-xs"
                            >
                              <Eye className="size-3.5" /> {tr("Xem lại bài làm", "Review Answers", "解答を確認")}
                            </Button>
                          )}
                        </div>
                      ) : isSubmitted ? (
                        <div className="text-right">
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-black text-amber-700">
                            <Clock className="size-3.5" /> {tr("Đã nộp · Đang chờ chấm", "Submitted · Pending Grade", "提出済み・採点待ち")}
                          </span>
                          <Button
                            variant="outline"
                            size="sm"
                            className="mt-2 text-xs"
                            onClick={() =>
                              handleOpenStudentSubmission(
                                item,
                                Boolean(item.questions && item.questions.length > 0)
                              )
                            }
                          >
                            <Pencil className="size-3.5" />{" "}
                            {item.questions && item.questions.length > 0
                              ? tr("Xem lại bài làm", "Review Answers", "解答を確認")
                              : tr("Xem / Sửa bài đã nộp", "View / Edit Submission", "提出内容を確認・編集")}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => handleOpenStudentSubmission(item, false)}
                          className="font-bold"
                        >
                          <Send className="size-3.5" /> {tr("Làm & Nộp bài", "Start & Submit", "回答・提出する")}
                        </Button>
                      )
                    ) : (
                      <div className="text-right space-y-1">
                        <p className="text-xs font-bold text-shinme-muted">
                          {tr("Tiến độ nộp bài", "Submission Progress", "提出状況")}
                        </p>
                        <p className="text-base font-black text-shinme-primary">
                          {submissionsCount} / {totalStudentsCount} {tr("học viên", "students", "名")}
                        </p>
                        <div className="flex flex-wrap justify-end items-center gap-2 pt-1">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setViewingItem(item)}
                          >
                            <Eye className="size-3.5" /> {tr("Xem đề (Chữa bài)", "Live View", "問題表示（解説用）")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleOpenEditAssignment(item)}
                          >
                            <Pencil className="size-3.5" /> {tr("Sửa đề", "Edit", "編集")}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openGradingModal(item)}
                          >
                            <UserCheck className="size-3.5" /> {tr("Chấm bài", "Grade", "採点")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDeleteAssignment(item.id, item.code)}
                            className="text-shinme-muted hover:text-shinme-danger"
                            title={tr("Xóa bài tập này", "Delete assignment", "この課題を削除")}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Feedback banner for student */}
                {role === "student" && studentSub?.feedback && (
                  <div className="mt-4 rounded-xl bg-shinme-leaf-faint p-3.5 text-xs leading-relaxed text-shinme-ink-soft border border-shinme-accent-soft/40">
                    <strong className="text-shinme-primary">
                      {tr("Nhận xét từ Sensei: ", "Feedback from Sensei: ", "講師からのコメント：")}
                    </strong>
                    {studentSub.feedback}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Student Submission Modal (Supports both Multiple-Choice Quiz & Freeform Text) */}
      {submittingItem && (
        <Dialog open={true} onOpenChange={(open) => !open && setSubmittingItem(null)}>
          <DialogContent
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            className={
              submittingItem.questions && submittingItem.questions.length > 0
                ? "max-w-3xl max-h-[90vh] overflow-y-auto"
                : "max-w-xl"
            }
          >
            <div className="p-6 sm:p-8 space-y-5">
              <div>
                <DialogTitle className="text-xl font-black text-shinme-ink flex items-center gap-2">
                  <Send className="size-5 text-shinme-primary" />{" "}
                  {submittingItem.questions && submittingItem.questions.length > 0
                    ? tr("Làm bài tập trắc nghiệm", "Multiple-Choice Assignment", "選択式課題")
                    : tr("Nộp bài tập", "Submit Assignment", "課題を提出")}
                </DialogTitle>
                <DialogDescription className="mt-1 text-xs text-shinme-muted">
                  {tr("Học viên: ", "Student: ", "受講生：")}
                  <strong className="text-shinme-ink font-bold">{user.name} ({user.code})</strong> · {tr("Hạn nộp: ", "Due: ", "締切：")}
                  {submittingItem.dueDate}
                </DialogDescription>
              </div>

              <div className="rounded-xl bg-shinme-bg p-4 border border-shinme-line space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-black text-shinme-primary">{submittingItem.code}</span>
                  <span className="rounded-full bg-shinme-leaf px-2.5 py-0.5 text-xs font-bold text-shinme-primary">
                    {assignmentTypeLabel(submittingItem.type)} · {submittingItem.maxScore}{tr("đ", " pts", "点")}
                  </span>
                </div>
                <p className="text-sm font-black text-shinme-ink">{submittingItem.title}</p>
                {submittingItem.titleJa && (
                  <FuriganaText text={submittingItem.titleJa} className="block text-xs text-shinme-primary" />
                )}
                {submittingItem.description && (
                  <p className="text-xs text-shinme-muted pt-1 border-t border-shinme-border/40 mt-1">
                    {submittingItem.description}
                  </p>
                )}
              </div>

              {submittingItem.questions && submittingItem.questions.length > 0 ? (
                <div className="space-y-4">
                  {isLoadingQuizReview && (
                    <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-bold text-shinme-primary">
                      <Loader2 className="size-4 animate-spin" />
                      {tr("Đang tải lại bài làm và đáp án của bạn...", "Loading your graded answers...", "採点結果と解答を読み込み中...")}
                    </div>
                  )}
                  {quizResult && (
                    <div className="flex items-center justify-between rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                      <div className="flex items-center gap-3">
                        <CheckCircle2 className="size-6 text-shinme-primary" />
                        <div>
                          <p className="text-sm font-black text-shinme-primary">
                            {tr(
                              `Kết quả: ${quizResult.score} / ${quizResult.maxScore} điểm`,
                              `Score: ${quizResult.score} / ${quizResult.maxScore}`,
                              `結果：${quizResult.score} / ${quizResult.maxScore} 点`
                            )}
                          </p>
                          <p className="text-xs text-shinme-ink-soft">
                            {tr(
                              "Mỗi câu đúng được 1 điểm. Đáp án đã được lưu vào bảng điểm.",
                              "1 point per correct answer. Result saved to your profile.",
                              "1問正解につき1点。結果は成績表に保存されました。"
                            )}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* AUDIO BLOCKS WITH GROUPED QUESTIONS (FOR LISTENING MONDAI) */}
                  {submittingItem.audioBlocks &&
                    submittingItem.audioBlocks.map((block, bIdx) => {
                      const blockQs = (submittingItem.questions || []).filter(
                        (q) => q.audioBlockId === block.id
                      );
                      return (
                        <div
                          key={block.id}
                          className="space-y-3 rounded-2xl border-2 border-purple-200 bg-purple-50/30 p-4"
                        >
                          <div className="space-y-2 rounded-xl border border-purple-200 bg-white p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-2 text-xs font-extrabold text-purple-950">
                                <Headphones className="size-4 text-purple-700" />
                                {block.title || tr(`File nghe ${bIdx + 1}`, `Audio Track ${bIdx + 1}`, `音声 ${bIdx + 1}`)}
                              </span>
                              <span className="rounded-full bg-purple-50 px-2.5 py-0.5 font-mono text-xs font-bold text-purple-800">
                                {blockQs.length} {tr("câu hỏi", "questions", "問")}
                              </span>
                            </div>
                            {block.audioUrl ? (
                              <audio controls src={block.audioUrl} className="h-10 w-full" />
                            ) : (
                              <p className="text-xs italic text-slate-500">
                                {tr("Chưa có link file nghe cho khối này.", "No audio file attached to this block.", "このブロックに音声ファイルがありません。")}
                              </p>
                            )}
                          </div>

                          <div className="space-y-3">
                            {blockQs.map((q) => {
                              const qIdx = (submittingItem.questions || []).findIndex((x) => x.id === q.id);
                              const chosen = quizAnswers[q.id];
                              const correctIdx = quizResult?.answerKey?.[q.id];
                              const letters = ["1", "2", "3", "4"];

                              return (
                                <div
                                  key={q.id}
                                  className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-purple-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                                      {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                                    </span>
                                    <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                                  </div>

                                  <div className="font-jp text-sm font-bold leading-relaxed text-shinme-ink">
                                    <FuriganaText text={q.prompt} />
                                  </div>

                                  <div className="grid gap-2 sm:grid-cols-2">
                                    {q.options.map((opt, optIdx) => {
                                      const isSelected = chosen === optIdx;
                                      const isCorrect = quizResult && correctIdx === optIdx;
                                      const isWrongSelected = quizResult && isSelected && correctIdx !== optIdx;

                                      let cls =
                                        "border-shinme-border bg-shinme-surface text-shinme-ink hover:border-shinme-primary/60";
                                      if (isCorrect) {
                                        cls = "border-emerald-600 bg-emerald-50 text-emerald-900 font-bold";
                                      } else if (isWrongSelected) {
                                        cls = "border-rose-500 bg-rose-50 text-rose-900 font-bold";
                                      } else if (isSelected) {
                                        cls = "border-shinme-primary bg-shinme-leaf/60 text-shinme-primary font-bold";
                                      }

                                      return (
                                        <button
                                          key={optIdx}
                                          type="button"
                                          disabled={Boolean(quizResult)}
                                          onClick={() =>
                                            setQuizAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                                          }
                                          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left font-jp text-xs transition ${cls}`}
                                        >
                                          <span className="flex items-center gap-2">
                                            <span className="grid size-6 shrink-0 place-items-center rounded-md bg-white font-mono text-xs font-black text-shinme-primary shadow-2xs">
                                              {letters[optIdx]}
                                            </span>
                                            <FuriganaText text={opt} />
                                          </span>
                                          {isCorrect && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />}
                                          {isWrongSelected && <XCircle className="size-4 shrink-0 text-rose-600" />}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                  {/* READING BLOCKS WITH GROUPED QUESTIONS (SHORT / MEDIUM / LONG / INFO) */}
                  {submittingItem.readingBlocks &&
                    submittingItem.readingBlocks.map((block, bIdx) => {
                      const blockQs = (submittingItem.questions || []).filter(
                        (q) => q.passageGroupId === block.id
                      );
                      return (
                        <div
                          key={block.id}
                          className="space-y-3 rounded-2xl border-2 border-sky-200 bg-sky-50/30 p-4"
                        >
                          <div className="space-y-3 rounded-xl border border-sky-200 bg-[#FAF8F2] p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/70 pb-2">
                              <span className="inline-flex items-center gap-2 text-xs font-extrabold text-sky-950">
                                <FileText className="size-4 text-sky-700" />
                                <FuriganaText
                                  text={
                                    block.title ||
                                    tr(`Bài đọc ${bIdx + 1}`, `Passage ${bIdx + 1}`, `読解 ${bIdx + 1}`)
                                  }
                                />
                              </span>
                              <div className="flex items-center gap-1.5">
                                {block.passageType && (
                                  <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-sky-800 border border-sky-200">
                                    {readingTypeLabel(block.passageType)}
                                  </span>
                                )}
                                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 font-mono text-xs font-bold text-sky-900">
                                  {blockQs.length} {tr("câu hỏi", "questions", "問")}
                                </span>
                              </div>
                            </div>

                            {block.passageImageUrl && (
                              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={block.passageImageUrl}
                                  alt={block.title || "Reading passage"}
                                  className="max-h-[420px] w-full rounded-lg object-contain"
                                />
                              </div>
                            )}

                            {block.passageText && (
                              <div className="whitespace-pre-line font-jp text-sm leading-loose text-slate-900">
                                <FuriganaText text={block.passageText} />
                              </div>
                            )}
                          </div>

                          <div className="space-y-3">
                            {blockQs.map((q) => {
                              const qIdx = (submittingItem.questions || []).findIndex((x) => x.id === q.id);
                              const chosen = quizAnswers[q.id];
                              const correctIdx = quizResult?.answerKey?.[q.id];
                              const letters = ["1", "2", "3", "4"];

                              return (
                                <div
                                  key={q.id}
                                  className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                                      {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                                    </span>
                                    <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                                  </div>

                                  <div className="font-jp text-sm font-bold leading-relaxed text-shinme-ink">
                                    <FuriganaText text={q.prompt} />
                                  </div>

                                  <div className="grid gap-2 sm:grid-cols-2">
                                    {q.options.map((opt, optIdx) => {
                                      const isSelected = chosen === optIdx;
                                      const isCorrect = quizResult && correctIdx === optIdx;
                                      const isWrongSelected = quizResult && isSelected && correctIdx !== optIdx;

                                      let cls =
                                        "border-shinme-border bg-shinme-surface text-shinme-ink hover:border-shinme-primary/60";
                                      if (isCorrect) {
                                        cls = "border-emerald-600 bg-emerald-50 text-emerald-900 font-bold";
                                      } else if (isWrongSelected) {
                                        cls = "border-rose-500 bg-rose-50 text-rose-900 font-bold";
                                      } else if (isSelected) {
                                        cls = "border-shinme-primary bg-shinme-leaf/60 text-shinme-primary font-bold";
                                      }

                                      return (
                                        <button
                                          key={optIdx}
                                          type="button"
                                          disabled={Boolean(quizResult)}
                                          onClick={() =>
                                            setQuizAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                                          }
                                          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left font-jp text-xs transition ${cls}`}
                                        >
                                          <span className="flex items-center gap-2">
                                            <span className="grid size-6 shrink-0 place-items-center rounded-md bg-white font-mono text-xs font-black text-shinme-primary shadow-2xs">
                                              {letters[optIdx]}
                                            </span>
                                            <FuriganaText text={opt} />
                                          </span>
                                          {isCorrect && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />}
                                          {isWrongSelected && <XCircle className="size-4 shrink-0 text-rose-600" />}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}

                  {/* STANDALONE QUESTIONS (NOT INSIDE AN AUDIO OR READING BLOCK) */}
                  {submittingItem.questions
                    .filter(
                      (q) =>
                        (!q.audioBlockId ||
                          !(submittingItem.audioBlocks || []).some((b) => b.id === q.audioBlockId)) &&
                        (!q.passageGroupId ||
                          !(submittingItem.readingBlocks || []).some((b) => b.id === q.passageGroupId))
                    )
                    .map((q) => {
                    const qIdx = (submittingItem.questions || []).findIndex((x) => x.id === q.id);
                    const chosen = quizAnswers[q.id];
                    const correctIdx = quizResult?.answerKey?.[q.id];
                    const letters = ["1", "2", "3", "4"];

                    return (
                      <div
                        key={q.id}
                        className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-lg bg-shinme-primary px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                            {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                          </span>
                          <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                        </div>

                        {q.passageText && (
                          <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 font-jp text-xs leading-relaxed text-slate-800 whitespace-pre-line">
                            <FuriganaText text={q.passageText} />
                          </div>
                        )}

                        <div className="font-jp text-sm font-bold leading-relaxed text-shinme-ink">
                          <FuriganaText text={q.prompt} />
                        </div>

                        {q.type === "star" && (
                          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3 font-jp text-sm leading-loose text-slate-900">
                            <span className="font-bold">
                              <FuriganaText text={q.starPrefix || ""} />
                            </span>
                            {[0, 1, 2, 3].map((slotIdx) => {
                              const isStar = (q.starSlotIndex ?? 2) === slotIdx;
                              if (isStar) {
                                return (
                                  <span
                                    key={slotIdx}
                                    className="inline-flex min-h-8 min-w-16 items-center justify-center gap-1 rounded-lg border-2 border-amber-500 bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-950"
                                  >
                                    <Star className="size-3.5 fill-amber-500 text-amber-600" />
                                    {chosen !== undefined && q.options[chosen] ? (
                                      <FuriganaText text={q.options[chosen]} />
                                    ) : (
                                      <span>★</span>
                                    )}
                                  </span>
                                );
                              }
                              return (
                                <span
                                  key={slotIdx}
                                  className="inline-flex min-w-12 items-end justify-center border-b-2 border-slate-500 px-1.5 text-xs text-transparent select-none"
                                  aria-hidden="true"
                                >
                                  ＿＿＿
                                </span>
                              );
                            })}
                            <span className="font-bold">
                              <FuriganaText text={q.starSuffix || ""} />
                            </span>
                          </div>
                        )}

                        <div className="grid gap-2 sm:grid-cols-2">
                          {q.options.map((opt, optIdx) => {
                            const isSelected = chosen === optIdx;
                            const isCorrect = quizResult && correctIdx === optIdx;
                            const isWrongSelected = quizResult && isSelected && correctIdx !== optIdx;

                            let cls =
                              "border-shinme-border bg-shinme-surface text-shinme-ink hover:border-shinme-primary/60";
                            if (isCorrect) {
                              cls = "border-emerald-600 bg-emerald-50 text-emerald-900 font-bold";
                            } else if (isWrongSelected) {
                              cls = "border-rose-500 bg-rose-50 text-rose-900 font-bold";
                            } else if (isSelected) {
                              cls = "border-shinme-primary bg-shinme-leaf/60 text-shinme-primary font-bold";
                            }

                            return (
                              <button
                                key={optIdx}
                                type="button"
                                disabled={Boolean(quizResult)}
                                onClick={() =>
                                  setQuizAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                                }
                                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left font-jp text-xs transition ${cls}`}
                              >
                                <span className="flex items-center gap-2">
                                  <span className="grid size-6 shrink-0 place-items-center rounded-md bg-white font-mono text-xs font-black text-shinme-primary shadow-2xs">
                                    {letters[optIdx]}
                                  </span>
                                  <FuriganaText text={opt} />
                                </span>
                                {isCorrect && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />}
                                {isWrongSelected && <XCircle className="size-4 shrink-0 text-rose-600" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-shinme-line">
                    <span className="text-xs font-bold text-shinme-muted">
                      {tr(
                        `Đã chọn: ${Object.keys(quizAnswers).length}/${submittingItem.questions.length} câu`,
                        `Answered: ${Object.keys(quizAnswers).length}/${submittingItem.questions.length}`,
                        `回答済み：${Object.keys(quizAnswers).length}/${submittingItem.questions.length}問`
                      )}
                    </span>
                    <div className="flex gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setSubmittingItem(null)}>
                        {quizResult ? tr("Đóng", "Close", "閉じる") : tr("Hủy", "Cancel", "キャンセル")}
                      </Button>
                      {!quizResult && (
                        <Button size="sm" onClick={handleSubmitQuizAssignment} disabled={isSavingSubmission}>
                          {isSavingSubmission ? (
                            <>
                              <Loader2 className="size-4 animate-spin" /> {tr("Đang chấm...", "Grading...", "採点中...")}
                            </>
                          ) : (
                            <>
                              <Send className="size-4" /> {tr("Nộp bài & Chấm điểm", "Submit & Grade", "提出して採点")}
                            </>
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-black uppercase text-shinme-ink">
                      {tr("Nội dung câu trả lời / Bài làm của bạn:", "Your answers / submission content:", "解答内容：")}
                    </label>
                    <textarea
                      rows={6}
                      value={studentAnswerInput}
                      onChange={(e) => setStudentAnswerInput(e.target.value)}
                      placeholder={tr(
                        "Gõ trực tiếp đáp án các câu, đoạn văn câu hỏi hoặc chèn link file drive bài làm...",
                        "Type your answers, essays or paste links to your assignment drive files...",
                        "解答や作文を直接入力するか、Google Driveなどのファイルリンクを貼り付けてください..."
                      )}
                      className="w-full rounded-xl border-2 border-shinme-border p-3 text-sm text-shinme-ink focus:border-shinme-primary focus:outline-none leading-relaxed"
                    />
                  </div>

                  <div className="flex justify-end gap-3 pt-2 border-t border-shinme-line">
                    <Button variant="ghost" size="sm" onClick={() => setSubmittingItem(null)}>
                      {tr("Hủy", "Cancel", "キャンセル")}
                    </Button>
                    <Button size="sm" onClick={handleSaveStudentSubmission} disabled={isSavingSubmission}>
                      {isSavingSubmission ? (
                        <>
                          <Loader2 className="size-4 animate-spin" /> {tr("Đang lưu...", "Saving...", "保存中...")}
                        </>
                      ) : (
                        <>
                          <Send className="size-4" /> {tr("Xác nhận nộp bài", "Confirm & Submit", "提出を確定")}
                        </>
                      )}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Sensei Grading Dialog */}
      {gradingItem && (
        <Dialog open={true} onOpenChange={(open) => !open && setGradingItem(null)}>
          <DialogContent
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            className="max-w-2xl"
          >
            <div className="p-6 sm:p-8 space-y-5">
              <div>
                <DialogTitle className="text-xl font-black text-shinme-ink flex items-center gap-2">
                  <UserCheck className="size-5 text-shinme-primary" /> {tr("Chấm bài & Nhận xét", "Grade & Feedback", "採点・コメント")}
                </DialogTitle>
                <DialogDescription className="mt-1 text-xs text-shinme-muted">
                  {tr("Đề bài: ", "Assignment: ", "課題：")}
                  <strong className="text-shinme-ink font-bold">{gradingItem.code} - {gradingItem.title}</strong> · {tr("Thang điểm: ", "Scale: ", "満点：")}
                  {gradingItem.maxScore}{tr("đ", " pts", "点")}
                </DialogDescription>
              </div>

              {/* Student Picker */}
              <div className="space-y-2">
                <label className="text-xs font-black uppercase text-shinme-ink">
                  {tr("Chọn học viên trong lớp để chấm:", "Select student in class to grade:", "採点する受講生を選択：")}
                </label>
                <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto p-1 border border-shinme-border rounded-xl">
                  {students
                    .filter((s) => gradingItem.classId === "ALL" || s.classId === gradingItem.classId)
                    .map((stu) => {
                      const sub = gradingItem.submissions?.[stu.uid];
                      const isGraded = sub?.status === "graded";
                      const isSubmitted = sub?.status === "submitted";
                      const isSelected = selectedStudentUid === stu.uid;

                      return (
                        <button
                          key={stu.uid}
                          type="button"
                          onClick={() => handleSelectStudentToGrade(stu.uid)}
                          className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
                            isSelected
                              ? "bg-shinme-primary text-white"
                              : "bg-shinme-surface text-shinme-ink border border-shinme-border hover:bg-shinme-leaf"
                          }`}
                        >
                          <span>{stu.fullName} ({stu.code})</span>
                          {isGraded ? (
                            <span className={`rounded px-1.5 py-0.5 text-xs font-black ${isSelected ? "bg-white/20 text-white" : "bg-shinme-leaf text-shinme-primary"}`}>
                              {sub?.score}{tr("đ", " pts", "点")}
                            </span>
                          ) : isSubmitted ? (
                            <span className={`rounded px-1.5 py-0.5 text-xs font-black ${isSelected ? "bg-white/20 text-white" : "bg-amber-100 text-amber-800"}`}>
                              {tr("Đã nộp", "Submitted", "提出済み")}
                            </span>
                          ) : (
                            <span className="text-xs opacity-60">{tr("Chưa nộp", "Pending", "未提出")}</span>
                          )}
                        </button>
                      );
                    })}
                </div>
              </div>

              {/* View student answer if submitted */}
              {(() => {
                const curSub = gradingItem.submissions?.[selectedStudentUid];
                return (
                  <div className="rounded-xl bg-shinme-bg p-4 border border-shinme-line space-y-1">
                    <p className="text-xs font-bold uppercase text-shinme-muted">
                      {tr("Bài làm của học viên:", "Student's submission:", "受講生の提出内容：")}
                    </p>
                    {curSub?.studentAnswer ? (
                      <p className="text-xs font-medium text-shinme-ink whitespace-pre-wrap leading-relaxed">
                        {curSub.studentAnswer}
                      </p>
                    ) : (
                      <p className="text-xs italic text-shinme-muted">
                        {tr(
                          "Học viên chưa nộp bài qua hệ thống (hoặc nộp trực tiếp tại lớp). Sensei có thể chấm điểm và gửi nhận xét trực tiếp dưới đây.",
                          "Student has not submitted through portal yet. Sensei can still award a score and leave feedback below.",
                          "ポータル上での提出はまだありません。下記から直接採点・コメント入力が可能です。"
                        )}
                      </p>
                    )}
                  </div>
                );
              })()}

              {/* Score Input */}
              <div className="space-y-2">
                <label className="text-xs font-black uppercase text-shinme-ink">
                  {tr("Điểm số đạt được:", "Awarded Score:", "得点：")}
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min={0}
                    max={gradingItem.maxScore || 20}
                    value={scoreInput}
                    onChange={(e) => setScoreInput(Number(e.target.value))}
                    className="h-11 w-24 rounded-xl border-2 border-shinme-border px-3 text-center text-lg font-black text-shinme-primary focus:border-shinme-primary focus:outline-none tabular"
                  />
                  <span className="text-sm font-bold text-shinme-muted">
                    / {gradingItem.maxScore || 10} {tr("điểm", "points", "点")}
                  </span>
                </div>
              </div>

              {/* Quick Feedback Suggestions */}
              <div className="space-y-2">
                <label className="text-xs font-black uppercase text-shinme-ink">
                  {tr("Mẫu nhận xét nhanh của Sensei:", "Quick feedback templates:", "クイックコメント定型文：")}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(lang === "vi" ? QUICK_FEEDBACKS_VI : lang === "ja" ? QUICK_FEEDBACKS_JA : QUICK_FEEDBACKS_EN).map((fb) => (
                    <button
                      key={fb}
                      type="button"
                      onClick={() => setFeedbackInput(fb)}
                      className="rounded-full bg-shinme-bg border border-shinme-border px-3 py-1 text-xs text-shinme-ink-soft hover:bg-shinme-leaf hover:text-shinme-primary transition-colors text-left"
                    >
                      + {fb}
                    </button>
                  ))}
                </div>
              </div>

              {/* Detailed Feedback Textarea */}
              <div className="space-y-2">
                <label className="text-xs font-black uppercase text-shinme-ink">
                  {tr("Nội dung nhận xét chi tiết:", "Detailed Feedback:", "詳細コメント：")}
                </label>
                <textarea
                  rows={3}
                  value={feedbackInput}
                  onChange={(e) => setFeedbackInput(e.target.value)}
                  placeholder={tr("Nhập lời khen hoặc dặn dò cho học viên...", "Enter compliments or guidance for the student...", "受講生へのアドバイスや評価を入力してください...")}
                  className="w-full rounded-xl border-2 border-shinme-border p-3 text-sm text-shinme-ink focus:border-shinme-primary focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-shinme-line">
                <Button variant="ghost" size="sm" onClick={() => setGradingItem(null)}>
                  {tr("Hủy", "Cancel", "キャンセル")}
                </Button>
                <Button size="sm" onClick={handleSaveGrading} disabled={isSavingGrade}>
                  {isSavingGrade ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> {tr("Đang lưu...", "Saving...", "保存中...")}
                    </>
                  ) : (
                    <>
                      <Save className="size-4" /> {tr("Lưu kết quả chấm", "Save Grade", "採点を保存")}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Sensei Live View Dialog (Answers Hidden for Live Class Correction) */}
      {viewingItem && (
        <Dialog open={true} onOpenChange={(open) => !open && setViewingItem(null)}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 sm:p-8 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-0.5 text-xs font-extrabold text-shinme-primary">
                    <Eye className="size-3.5" />
                    {tr("Chế độ Xem đề & Chữa bài Live (Đã ẩn đáp án)", "Live Teaching View (Answers Hidden)", "ライブ解説モード（正解非表示）")}
                  </span>
                  <DialogTitle className="mt-2 text-xl font-black text-shinme-ink">
                    {viewingItem.code} — {viewingItem.title}
                  </DialogTitle>
                  {viewingItem.titleJa && (
                    <FuriganaText text={viewingItem.titleJa} className="mt-1 block text-sm font-bold text-shinme-primary" />
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const target = viewingItem;
                    setViewingItem(null);
                    handleOpenEditAssignment(target);
                  }}
                >
                  <Pencil className="size-3.5" /> {tr("Chuyển sang Sửa đề", "Edit Assignment", "問題を編集")}
                </Button>
              </div>

              {viewingItem.description && (
                <div className="rounded-xl border border-shinme-line bg-shinme-bg p-4 text-xs leading-relaxed text-shinme-ink-soft whitespace-pre-wrap">
                  {viewingItem.description}
                </div>
              )}

              {viewingItem.questions && viewingItem.questions.length > 0 ? (
                <div className="space-y-4">
                  {viewingItem.audioBlocks &&
                    viewingItem.audioBlocks.map((block, bIdx) => {
                      const blockQs = (viewingItem.questions || []).filter(
                        (q) => q.audioBlockId === block.id
                      );
                      return (
                        <div
                          key={block.id}
                          className="space-y-3 rounded-2xl border-2 border-purple-200 bg-purple-50/30 p-4"
                        >
                          <div className="space-y-2 rounded-xl border border-purple-200 bg-white p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-2 text-xs font-extrabold text-purple-950">
                                <Headphones className="size-4 text-purple-700" />
                                {block.title || tr(`File nghe ${bIdx + 1}`, `Audio Track ${bIdx + 1}`, `音声 ${bIdx + 1}`)}
                              </span>
                              <span className="rounded-full bg-purple-50 px-2.5 py-0.5 font-mono text-xs font-bold text-purple-800">
                                {blockQs.length} {tr("câu hỏi", "questions", "問")}
                              </span>
                            </div>
                            {block.audioUrl && (
                              <audio controls src={block.audioUrl} className="h-10 w-full" />
                            )}
                          </div>
                          {blockQs.map((q) => {
                            const qIdx = (viewingItem.questions || []).findIndex((x) => x.id === q.id);
                            const letters = ["1", "2", "3", "4"];
                            return (
                              <div key={q.id} className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                  <span className="rounded-lg bg-purple-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                                    {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                                  </span>
                                  <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                                </div>
                                <div className="font-jp text-base font-bold leading-relaxed text-shinme-ink">
                                  <FuriganaText text={q.prompt} />
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                  {q.options.map((opt, optIdx) => (
                                    <div
                                      key={optIdx}
                                      className="flex items-center gap-2 rounded-xl border border-shinme-border bg-shinme-surface px-3 py-2.5 font-jp text-sm text-shinme-ink"
                                    >
                                      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-shinme-bg font-mono text-xs font-black text-shinme-primary">
                                        {letters[optIdx]}
                                      </span>
                                      <FuriganaText text={opt} />
                                    </div>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}

                  {viewingItem.readingBlocks &&
                    viewingItem.readingBlocks.map((block, bIdx) => {
                      const blockQs = (viewingItem.questions || []).filter(
                        (q) => q.passageGroupId === block.id
                      );
                      return (
                        <div
                          key={block.id}
                          className="space-y-3 rounded-2xl border-2 border-sky-200 bg-sky-50/30 p-4"
                        >
                          <div className="space-y-3 rounded-xl border border-sky-200 bg-[#FAF8F2] p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/70 pb-2">
                              <span className="inline-flex items-center gap-2 text-xs font-extrabold text-sky-950">
                                <FileText className="size-4 text-sky-700" />
                                <FuriganaText
                                  text={
                                    block.title ||
                                    tr(`Bài đọc ${bIdx + 1}`, `Passage ${bIdx + 1}`, `読解 ${bIdx + 1}`)
                                  }
                                />
                              </span>
                              <div className="flex items-center gap-1.5">
                                {block.passageType && (
                                  <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-sky-800 border border-sky-200">
                                    {readingTypeLabel(block.passageType)}
                                  </span>
                                )}
                                <span className="rounded-full bg-sky-100 px-2.5 py-0.5 font-mono text-xs font-bold text-sky-900">
                                  {blockQs.length} {tr("câu hỏi", "questions", "問")}
                                </span>
                              </div>
                            </div>
                            {block.passageImageUrl && (
                              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={block.passageImageUrl}
                                  alt={block.title || "Reading passage"}
                                  className="max-h-[420px] w-full rounded-lg object-contain"
                                />
                              </div>
                            )}
                            {block.passageText && (
                              <div className="whitespace-pre-line font-jp text-sm leading-loose text-slate-900">
                                <FuriganaText text={block.passageText} />
                              </div>
                            )}
                          </div>
                          {blockQs.map((q) => {
                            const qIdx = (viewingItem.questions || []).findIndex((x) => x.id === q.id);
                            const letters = ["1", "2", "3", "4"];
                            return (
                              <div key={q.id} className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                  <span className="rounded-lg bg-sky-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                                    {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                                  </span>
                                  <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                                </div>
                                <div className="font-jp text-base font-bold leading-relaxed text-shinme-ink">
                                  <FuriganaText text={q.prompt} />
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                  {q.options.map((opt, optIdx) => (
                                    <div
                                      key={optIdx}
                                      className="flex items-center gap-2 rounded-xl border border-shinme-border bg-shinme-surface px-3 py-2.5 font-jp text-sm text-shinme-ink"
                                    >
                                      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-shinme-bg font-mono text-xs font-black text-shinme-primary">
                                        {letters[optIdx]}
                                      </span>
                                      <FuriganaText text={opt} />
                                    </div>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}

                  {viewingItem.questions
                    .filter(
                      (q) =>
                        (!q.audioBlockId ||
                          !(viewingItem.audioBlocks || []).some((b) => b.id === q.audioBlockId)) &&
                        (!q.passageGroupId ||
                          !(viewingItem.readingBlocks || []).some((b) => b.id === q.passageGroupId))
                    )
                    .map((q) => {
                    const qIdx = (viewingItem.questions || []).findIndex((x) => x.id === q.id);
                    const letters = ["1", "2", "3", "4"];
                    return (
                      <div key={q.id} className="rounded-2xl border border-shinme-border bg-white p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="rounded-lg bg-shinme-primary px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                            {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                          </span>
                          <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                        </div>
                        {q.passageText && (
                          <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 font-jp text-xs leading-relaxed text-slate-800 whitespace-pre-line">
                            <FuriganaText text={q.passageText} />
                          </div>
                        )}
                        <div className="font-jp text-base font-bold leading-relaxed text-shinme-ink">
                          <FuriganaText text={q.prompt} />
                        </div>
                        {q.type === "star" && (
                          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3 font-jp text-sm leading-loose text-slate-900">
                            <span className="font-bold">
                              <FuriganaText text={q.starPrefix || ""} />
                            </span>
                            {[0, 1, 2, 3].map((slotIdx) => {
                              const isStar = (q.starSlotIndex ?? 2) === slotIdx;
                              if (isStar) {
                                return (
                                  <span
                                    key={slotIdx}
                                    className="inline-flex min-h-8 min-w-16 items-center justify-center gap-1 rounded-lg border-2 border-amber-500 bg-amber-100 px-2.5 py-0.5 text-xs font-extrabold text-amber-950"
                                  >
                                    <Star className="size-3.5 fill-amber-500 text-amber-600" />
                                    <span>★</span>
                                  </span>
                                );
                              }
                              return (
                                <span
                                  key={slotIdx}
                                  className="inline-flex min-w-12 items-end justify-center border-b-2 border-slate-500 px-1.5 text-xs text-transparent select-none"
                                  aria-hidden="true"
                                >
                                  ＿＿＿
                                </span>
                              );
                            })}
                            <span className="font-bold">
                              <FuriganaText text={q.starSuffix || ""} />
                            </span>
                          </div>
                        )}
                        <div className="grid gap-2 sm:grid-cols-2">
                          {q.options.map((opt, optIdx) => (
                            <div
                              key={optIdx}
                              className="flex items-center gap-2 rounded-xl border border-shinme-border bg-shinme-surface px-3 py-2.5 font-jp text-sm text-shinme-ink"
                            >
                              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-shinme-bg font-mono text-xs font-black text-shinme-primary">
                                {letters[optIdx]}
                              </span>
                              <FuriganaText text={opt} />
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-shinme-border p-6 text-center text-xs font-semibold text-shinme-muted">
                  {tr(
                    "Bài tập này là dạng tự luận (không có câu hỏi trắc nghiệm).",
                    "This is a freeform written assignment (no multiple-choice questions).",
                    "これは記述式課題です（選択問題はありません）。"
                  )}
                </p>
              )}

              <div className="flex justify-end border-t border-shinme-line pt-3">
                <Button size="sm" variant="outline" onClick={() => setViewingItem(null)}>
                  {tr("Đóng cửa sổ", "Close", "閉じる")}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Create / Edit Assignment Dialog */}
      {isCreateOpen && (
        <Dialog open={true} onOpenChange={(open) => !open && setIsCreateOpen(false)}>
          <DialogContent
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            className="max-w-3xl max-h-[90vh] overflow-y-auto"
          >
            <div className="p-6 sm:p-8 space-y-4">
              <div>
                <DialogTitle className="text-xl font-black text-shinme-ink flex items-center gap-2">
                  {editingAssignmentId ? <Pencil className="size-5 text-shinme-primary" /> : <Plus className="size-5 text-shinme-primary" />}{" "}
                  {editingAssignmentId
                    ? tr("Chỉnh sửa đề bài tập & đáp án", "Edit Assignment & Answer Keys", "課題・解答キーを編集")
                    : tr("Tạo đề bài tập mới", "Create New Assignment", "新規課題を作成")}
                </DialogTitle>
                <DialogDescription className="mt-1 text-xs text-shinme-muted">
                  {tr(
                    "Giao bài tập về nhà, Mini Test hoặc bài luyện Dokkai/Kaiwa trực tiếp cho các lớp học.",
                    "Assign homework, Mini Tests, or Dokkai/Kaiwa exercises directly to classes.",
                    "宿題・ミニテスト・読解/会話練習を各クラスに出題します。"
                  )}
                </DialogDescription>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Mã bài tập *", "Assignment Code *", "課題コード *")}
                  </label>
                  <input
                    type="text"
                    placeholder={tr("VD: BTVN-27, TEST-04...", "e.g. HW-27, TEST-04...", "例：HW-27, TEST-04...")}
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Lớp học giao bài *", "Target Class *", "対象クラス *")}
                  </label>
                  <select
                    value={formClassId}
                    onChange={(e) => setFormClassId(e.target.value)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  >
                    <option value="ALL">{tr("Tất cả các lớp", "All Classes", "全クラス")}</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} — {c.shortName || c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Tiêu đề bài tập *", "Assignment Title *", "課題タイトル *")}
                  </label>
                  <input
                    type="text"
                    placeholder={tr(
                      "VD: Soumatome N3 Bài 27: Đặt 5 câu với cấu trúc ～わりに",
                      "e.g. Soumatome N3 Lesson 27: Write 5 sentences with ～わりに",
                      "例：総まとめ N3 第27課：〜わりに の例文作成"
                    )}
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr(
                      "Tiêu đề tiếng Nhật (tùy chọn, kèm Furigana dạng Kanji[furigana])",
                      "Japanese Title (optional, Furigana format Kanji[furigana])",
                      "日本語タイトル（任意、ふりがな形式：漢字[かんじ]）"
                    )}
                  </label>
                  <input
                    type="text"
                    placeholder={tr("VD: 総まとめ文法[そうまとめぶんぽう] 作文[さくぶん]", "e.g. 総まとめ文法[そうまとめぶんぽう] 作文[さくぶん]", "例：総まとめ文法[そうまとめぶんぽう] 作文[さくぶん]")}
                    value={formTitleJa}
                    onChange={(e) => setFormTitleJa(e.target.value)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Trình độ JLPT", "JLPT Level", "JLPTレベル")}
                  </label>
                  <select
                    value={formLevel}
                    onChange={(e) => setFormLevel(e.target.value as any)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  >
                    <option value="N5">N5</option>
                    <option value="N4">N4</option>
                    <option value="N3">N3</option>
                    <option value="N2">N2</option>
                    <option value="N1">N1</option>
                    <option value="KAIWA">KAIWA</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Thể loại bài", "Category", "カテゴリー")}
                  </label>
                  <select
                    value={
                      formAudioBlocks.length > 0
                        ? "Nghe hiểu"
                        : formReadingBlocks.length > 0
                          ? "Đọc hiểu"
                          : formType
                    }
                    disabled={formAudioBlocks.length > 0 || formReadingBlocks.length > 0}
                    onChange={(e) => setFormType(e.target.value as any)}
                    className={`h-10 w-full rounded-xl border border-shinme-border px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none ${
                      formAudioBlocks.length > 0 || formReadingBlocks.length > 0
                        ? "cursor-not-allowed bg-slate-100 text-slate-500"
                        : "bg-shinme-surface"
                    }`}
                  >
                    <option value="Kanji">{tr("Kanji", "Kanji", "漢字")}</option>
                    <option value="Ngữ pháp">{tr("Ngữ pháp", "Grammar", "文法")}</option>
                    <option value="Đọc hiểu">{tr("Đọc hiểu", "Reading", "読解")}</option>
                    <option value="Nghe hiểu">{tr("Nghe hiểu", "Listening", "聴解")}</option>
                    <option value="Kaiwa">{tr("Kaiwa", "Conversation", "会話")}</option>
                    <option value="Tổng hợp">{tr("Tổng hợp", "Comprehensive", "総合")}</option>
                  </select>
                  {formAudioBlocks.length > 0 && (
                    <p className="text-xs text-purple-800">
                      {tr(
                        "Đang có file nghe — cố định loại Nghe hiểu (xóa hết khối nghe nếu muốn đổi loại).",
                        "Locked to Listening while audio blocks exist (remove all audio blocks to switch).",
                        "音声ブロックがあるため「聴解」に固定されています（変更するには音声を全削除してください）。"
                      )}
                    </p>
                  )}
                  {formReadingBlocks.length > 0 && (
                    <p className="text-xs text-sky-800">
                      {tr(
                        "Đang có bài đọc — cố định loại Đọc hiểu (xóa hết khối đọc nếu muốn đổi loại).",
                        "Locked to Reading while passage blocks exist (remove all reading blocks to switch).",
                        "読解ブロックがあるため「読解」に固定されています（変更するには読解を全削除してください）。"
                      )}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Hạn nộp bài", "Due Date", "提出期限")}
                  </label>
                  <input
                    type="date"
                    value={formDueDate}
                    onChange={(e) => setFormDueDate(e.target.value)}
                    className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-shinme-ink">
                      {tr("Số câu", "Questions Count", "問題数")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={formQuestionsCount}
                      onChange={(e) => setFormQuestionsCount(Number(e.target.value))}
                      className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none tabular"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-shinme-ink">
                      {tr("Thang điểm", "Max Score", "満点")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={formMaxScore}
                      onChange={(e) => setFormMaxScore(Number(e.target.value))}
                      className="h-10 w-full rounded-xl border border-shinme-border bg-shinme-surface px-3 text-xs font-semibold text-shinme-ink focus:border-shinme-primary focus:outline-none tabular"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <label className="text-xs font-bold text-shinme-ink">
                    {tr("Mô tả / Hướng dẫn làm bài", "Instructions / Description", "説明・回答ガイド")}
                  </label>
                  <textarea
                    rows={2}
                    placeholder={tr(
                      "Ghi chú chi tiết yêu cầu nộp bài, số từ hoặc quy định nộp...",
                      "Detailed notes on requirements, length, or submission guidelines...",
                      "提出要件、文字数、提出ルールなどの詳細を入力..."
                    )}
                    value={formDescription}
                    onChange={(e) => setFormDescription(e.target.value)}
                    className="w-full rounded-xl border border-shinme-border bg-shinme-surface p-3 text-xs font-medium text-shinme-ink focus:border-shinme-primary focus:outline-none"
                  />
                </div>

                {/* MULTI-AUDIO-BLOCK LISTENING MONDAI EDITOR (only visible when category is Nghe hiểu) */}
                {(formType === "Nghe hiểu" || formAudioBlocks.length > 0) && (
                <div className="sm:col-span-2 space-y-3 rounded-2xl border border-purple-200 bg-purple-50/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Headphones className="size-4 text-purple-700" />
                      <div>
                        <p className="text-xs font-black text-purple-950">
                          {tr(
                            `Khối File Nghe Mondai (${formAudioBlocks.length} file nghe)`,
                            `Listening Audio Blocks (${formAudioBlocks.length} tracks)`,
                            `聴解音声ブロック（${formAudioBlocks.length}ファイル）`
                          )}
                        </p>
                        <p className="text-xs text-purple-900/75">
                          {tr(
                            "Thêm nhiều file nghe độc lập — dưới mỗi file nghe có thể thêm 1 hoặc nhiều câu hỏi con (tự chấm 1đ/câu).",
                            "Add multiple audio tracks — attach 1 or more questions under each track (auto-graded 1pt each).",
                            "複数の音声ファイルを追加し、各音声の下に1問以上の設問を作成できます。"
                          )}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddAudioBlock}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-purple-700 px-3.5 py-2 text-xs font-extrabold text-white shadow-2xs transition hover:bg-purple-800"
                    >
                      <Plus className="size-3.5" />
                      {tr("+ File nghe mới", "+ New Audio Track", "+ 音声ブロック追加")}
                    </button>
                  </div>

                  {formAudioBlocks.length > 0 && (
                    <div className="space-y-4">
                      {formAudioBlocks.map((block, bIdx) => {
                        const blockQs = formQuestions.filter((q) => q.audioBlockId === block.id);
                        const isUploadingThis = uploadingAudioBlockId === block.id;
                        const letters = ["1", "2", "3", "4"];

                        return (
                          <div
                            key={block.id}
                            className="space-y-3 rounded-2xl border-2 border-purple-200 bg-white p-4 shadow-2xs"
                          >
                            {/* Audio Block Header */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-100 pb-3">
                              <div className="flex flex-1 items-center gap-2 min-w-[200px]">
                                <span className="rounded-lg bg-purple-700 px-2.5 py-1 font-mono text-xs font-extrabold text-white">
                                  #{bIdx + 1}
                                </span>
                                <input
                                  type="text"
                                  value={block.title}
                                  onChange={(e) =>
                                    setFormAudioBlocks((prev) =>
                                      prev.map((item) =>
                                        item.id === block.id
                                          ? { ...item, title: e.target.value }
                                          : item
                                      )
                                    )
                                  }
                                  placeholder={tr(`Tên file nghe (VD: Mondai 1 — Câu 1–3)`, `Track title (e.g. Mondai 1 — Q1–3)`, `音声タイトル（例：問題1）`)}
                                  className="min-w-0 flex-1 rounded-lg border border-purple-200 bg-purple-50/30 px-2.5 py-1.5 text-xs font-bold text-purple-950 focus:border-purple-500 focus:outline-none"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDeleteAudioBlock(block.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100"
                              >
                                <Trash2 className="size-3.5" />
                                {tr("Xóa khối nghe", "Delete Block", "ブロック削除")}
                              </button>
                            </div>

                            {/* Upload MP3 / Direct URL */}
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                              <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-purple-300 bg-purple-50 px-3.5 py-2 text-xs font-extrabold text-purple-900 transition hover:bg-purple-100">
                                {isUploadingThis ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <Upload className="size-3.5" />
                                )}
                                {isUploadingThis
                                  ? tr(`Đang tải (${audioBlockUploadPct}%)...`, `Uploading (${audioBlockUploadPct}%)...`, `アップロード中 (${audioBlockUploadPct}%)...`)
                                  : block.audioUrl
                                    ? tr("Đổi file nghe", "Replace Audio", "音声を変更")
                                    : tr("Tải lên MP3 / M4A / WAV", "Upload MP3 / M4A / WAV", "音声をアップロード")}
                                <input
                                  type="file"
                                  accept="audio/*,.mp3,.m4a,.wav,.ogg"
                                  disabled={isUploadingThis}
                                  onChange={(e) => {
                                    const picked = e.target.files?.[0];
                                    e.target.value = "";
                                    if (picked) handleUploadBlockAudio(block.id, picked);
                                  }}
                                  className="hidden"
                                />
                              </label>

                              <input
                                type="url"
                                value={block.audioUrl}
                                onChange={(e) =>
                                  setFormAudioBlocks((prev) =>
                                    prev.map((item) =>
                                      item.id === block.id
                                        ? { ...item, audioUrl: e.target.value }
                                        : item
                                    )
                                  )
                                }
                                placeholder={tr("Hoặc dán link audio trực tiếp (https://...mp3)", "Or paste direct audio URL", "または直接音声URLを貼り付け")}
                                className="flex-1 rounded-xl border border-purple-200 bg-white px-3 py-2 font-mono text-xs text-slate-800 focus:border-purple-500 focus:outline-none"
                              />

                              {block.audioUrl && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setFormAudioBlocks((prev) =>
                                      prev.map((item) =>
                                        item.id === block.id
                                          ? { ...item, audioUrl: "", audioPath: undefined, audioName: undefined }
                                          : item
                                      )
                                    )
                                  }
                                  className="inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                                >
                                  <X className="size-3.5" />
                                </button>
                              )}
                            </div>

                            {block.audioUrl && (
                              <div className="rounded-xl border border-purple-200/80 bg-purple-50/40 p-2.5">
                                <div className="mb-1 flex items-center gap-1.5 text-xs font-bold text-purple-950">
                                  <Volume2 className="size-3.5 text-purple-700" />
                                  <span className="truncate">{block.audioName || block.audioUrl}</span>
                                </div>
                                <audio controls src={block.audioUrl} className="h-9 w-full" />
                              </div>
                            )}

                            {/* Questions belonging to this Audio Block */}
                            <div className="space-y-2.5 pt-1">
                              {blockQs.map((q, localIdx) => {
                                const missing = q.correctIndex < 0 || q.correctIndex > 3;
                                return (
                                  <div
                                    key={q.id}
                                    className={`rounded-xl border p-3 space-y-2 bg-slate-50/50 ${
                                      missing ? "border-amber-300" : "border-purple-200/70"
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2">
                                        <span className="rounded-md bg-purple-700 px-2 py-0.5 font-mono text-xs font-bold text-white">
                                          {tr(`Câu ${localIdx + 1}`, `Q${localIdx + 1}`, `問${localIdx + 1}`)}
                                        </span>
                                        {missing && (
                                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                            {tr("Chưa chọn đáp án", "Pick answer", "正解未選択")}
                                          </span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            applyFuriganaToInput(
                                              `aq-prompt-${q.id}`,
                                              q.prompt,
                                              (nextVal) =>
                                                setFormQuestions((prev) =>
                                                  prev.map((item) =>
                                                    item.id === q.id ? { ...item, prompt: nextVal } : item
                                                  )
                                                )
                                            )
                                          }
                                          className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-900 hover:bg-sky-100"
                                          title={tr("Bôi đen Kanji rồi bấm để thêm Furigana", "Highlight Kanji and click to add Furigana", "漢字を選択してルビを追加")}
                                        >
                                          <span className="font-jp">あ</span>
                                          Furigana
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            applyUnderlineToInput(
                                              `aq-prompt-${q.id}`,
                                              q.prompt,
                                              (nextVal) =>
                                                setFormQuestions((prev) =>
                                                  prev.map((item) =>
                                                    item.id === q.id ? { ...item, prompt: nextVal } : item
                                                  )
                                                )
                                            )
                                          }
                                          className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-bold text-[#135E36] hover:bg-emerald-100"
                                        >
                                          <span className="underline">U</span>
                                          {tr("Gạch chân", "Underline", "下線")}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const next = formQuestions.filter((item) => item.id !== q.id);
                                            setFormQuestions(next);
                                            setFormQuestionsCount(next.length || 5);
                                            setFormMaxScore(next.length || 10);
                                          }}
                                          className="text-xs font-bold text-rose-600 hover:underline"
                                        >
                                          {tr("Xóa câu", "Delete", "削除")}
                                        </button>
                                      </div>
                                    </div>

                                    <input
                                      id={`aq-prompt-${q.id}`}
                                      type="text"
                                      value={q.prompt}
                                      onChange={(e) =>
                                        setFormQuestions((prev) =>
                                          prev.map((item) =>
                                            item.id === q.id ? { ...item, prompt: e.target.value } : item
                                          )
                                        )
                                      }
                                      placeholder={tr("Nội dung câu hỏi nghe (hỗ trợ 漢字[かんじ] và <u>gạch chân</u>)", "Listening question prompt...", "問題文...")}
                                      className="w-full rounded-lg border border-shinme-border bg-white px-2.5 py-1.5 font-jp text-xs font-bold text-shinme-ink"
                                    />
                                    {q.prompt && (
                                      <div className="rounded-lg bg-shinme-bg px-2.5 py-1 font-jp text-xs text-shinme-primary">
                                        <FuriganaText text={q.prompt} />
                                      </div>
                                    )}

                                    <div className="grid gap-2 sm:grid-cols-2">
                                      {q.options.map((opt, optIdx) => {
                                        const isRight = q.correctIndex === optIdx;
                                        return (
                                          <div
                                            key={optIdx}
                                            className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                                              isRight
                                                ? "border-shinme-primary bg-emerald-50"
                                                : "border-shinme-border bg-white"
                                            }`}
                                          >
                                            <input
                                              type="radio"
                                              name={`asg-correct-${q.id}`}
                                              checked={isRight}
                                              onChange={() =>
                                                setFormQuestions((prev) =>
                                                  prev.map((item) =>
                                                    item.id === q.id
                                                      ? { ...item, correctIndex: optIdx }
                                                      : item
                                                  )
                                                )
                                              }
                                              className="accent-shinme-primary"
                                            />
                                            <span className="font-mono text-xs font-black text-shinme-primary">
                                              {letters[optIdx]}
                                            </span>
                                            <input
                                              type="text"
                                              value={opt}
                                              onChange={(e) =>
                                                setFormQuestions((prev) =>
                                                  prev.map((item) => {
                                                    if (item.id !== q.id) return item;
                                                    const nextOpts = [...item.options] as [
                                                      string,
                                                      string,
                                                      string,
                                                      string,
                                                    ];
                                                    nextOpts[optIdx] = e.target.value;
                                                    return { ...item, options: nextOpts };
                                                  })
                                                )
                                              }
                                              className="min-w-0 flex-1 bg-transparent font-jp text-xs text-shinme-ink focus:outline-none"
                                            />
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}

                              <button
                                type="button"
                                onClick={() => handleAddQuestionToAudioBlock(block.id)}
                                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-purple-300 bg-purple-50/50 py-2 text-xs font-extrabold text-purple-900 transition hover:bg-purple-100"
                              >
                                <Plus className="size-3.5" />
                                {tr("Thêm câu hỏi cho file nghe này", "Add Question to This Audio Track", "この音声に問題を追加")}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                )}

                {/* MULTI-READING-BLOCK DOKKAI MONDAI EDITOR (only visible when category is Đọc hiểu) */}
                {(formType === "Đọc hiểu" || formReadingBlocks.length > 0) && (
                  <div className="sm:col-span-2 space-y-3 rounded-2xl border border-sky-200 bg-sky-50/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FileText className="size-4 text-sky-700" />
                        <div>
                          <p className="text-xs font-black text-sky-950">
                            {tr(
                              `Khối Bài Đọc Hiểu (${formReadingBlocks.length} bài đọc)`,
                              `Reading Passage Blocks (${formReadingBlocks.length} passages)`,
                              `読解ブロック（${formReadingBlocks.length}本）`
                            )}
                          </p>
                          <p className="text-xs text-sky-900/75">
                            {tr(
                              "Mỗi block là 1 bài đọc (Đoản / Trung / Trường văn / Tìm thông tin) — hỗ trợ gõ xuống dòng, Furigana 漢字[かんじ], gạch chân <u>...</u> hoặc tải ảnh bài đọc nhanh.",
                              "Each block is 1 reading passage (short/medium/long/info) with multi-line text, Furigana, underline, or quick image upload.",
                              "短文・中文・長文・情報検索ごとにブロックを作成し、ルビ・下線・画像添付に対応します。"
                            )}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleAddReadingBlock("short")}
                          className="inline-flex items-center gap-1 rounded-xl border border-sky-300 bg-white px-2.5 py-1.5 text-xs font-extrabold text-sky-900 hover:bg-sky-50"
                        >
                          <Plus className="size-3.5" />
                          {tr("Đoản văn", "Short", "短文")}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddReadingBlock("medium")}
                          className="inline-flex items-center gap-1 rounded-xl bg-sky-700 px-2.5 py-1.5 text-xs font-extrabold text-white hover:bg-sky-800"
                        >
                          <Plus className="size-3.5" />
                          {tr("Trung văn", "Medium", "中文")}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddReadingBlock("long")}
                          className="inline-flex items-center gap-1 rounded-xl bg-sky-800 px-2.5 py-1.5 text-xs font-extrabold text-white hover:bg-sky-900"
                        >
                          <Plus className="size-3.5" />
                          {tr("Trường văn", "Long", "長文")}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddReadingBlock("info")}
                          className="inline-flex items-center gap-1 rounded-xl border border-sky-300 bg-white px-2.5 py-1.5 text-xs font-extrabold text-sky-900 hover:bg-sky-50"
                        >
                          <Plus className="size-3.5" />
                          {tr("Tìm thông tin", "Info", "情報検索")}
                        </button>
                      </div>
                    </div>

                    {formReadingBlocks.length > 0 && (
                      <div className="space-y-4">
                        {formReadingBlocks.map((block, bIdx) => {
                          const blockQs = formQuestions.filter((q) => q.passageGroupId === block.id);
                          const isUploadingImg = uploadingReadingBlockId === block.id;
                          const letters = ["1", "2", "3", "4"];

                          return (
                            <div
                              key={block.id}
                              className="space-y-3 rounded-2xl border-2 border-sky-200 bg-white p-4 shadow-2xs"
                            >
                              {/* Reading Block Header */}
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-100 pb-3">
                                <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[220px]">
                                  <span className="rounded-lg bg-sky-700 px-2.5 py-1 font-mono text-xs font-extrabold text-white">
                                    #{bIdx + 1}
                                  </span>
                                  <input
                                    type="text"
                                    value={block.title}
                                    onChange={(e) =>
                                      setFormReadingBlocks((prev) =>
                                        prev.map((item) =>
                                          item.id === block.id ? { ...item, title: e.target.value } : item
                                        )
                                      )
                                    }
                                    placeholder={tr("Tiêu đề bài đọc (hỗ trợ 漢字[かんじ])", "Passage title...", "本文タイトル...")}
                                    className="min-w-0 flex-1 rounded-lg border border-sky-200 bg-sky-50/30 px-2.5 py-1.5 font-jp text-xs font-bold text-sky-950 focus:border-sky-500 focus:outline-none"
                                  />
                                  <select
                                    value={block.passageType || "medium"}
                                    onChange={(e) =>
                                      setFormReadingBlocks((prev) =>
                                        prev.map((item) =>
                                          item.id === block.id
                                            ? {
                                                ...item,
                                                passageType: e.target.value as AssignmentReadingBlock["passageType"],
                                              }
                                            : item
                                        )
                                      )
                                    }
                                    className="rounded-lg border border-sky-200 bg-white px-2 py-1.5 text-xs font-bold text-sky-900"
                                  >
                                    <option value="short">{tr("Đoản văn", "Short", "短文")}</option>
                                    <option value="medium">{tr("Trung văn", "Medium", "中文")}</option>
                                    <option value="long">{tr("Trường văn", "Long", "長文")}</option>
                                    <option value="info">{tr("Tìm thông tin", "Info", "情報検索")}</option>
                                  </select>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteReadingBlock(block.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100"
                                >
                                  <Trash2 className="size-3.5" />
                                  {tr("Xóa bài đọc", "Delete Block", "削除")}
                                </button>
                              </div>

                              {/* Quick Image Uploader (Upload / Drag-Drop / Ctrl+V) */}
                              <div
                                tabIndex={0}
                                onPaste={(e) => {
                                  const items = e.clipboardData?.items;
                                  if (!items) return;
                                  for (const item of Array.from(items)) {
                                    if (item.type.startsWith("image/")) {
                                      const f = item.getAsFile();
                                      if (f) {
                                        e.preventDefault();
                                        handleUploadReadingImage(block.id, f);
                                        break;
                                      }
                                    }
                                  }
                                }}
                                onDragOver={(e) => e.preventDefault()}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  const dropped = e.dataTransfer.files?.[0];
                                  if (dropped && dropped.type.startsWith("image/")) {
                                    handleUploadReadingImage(block.id, dropped);
                                  }
                                }}
                                className="rounded-xl border border-dashed border-sky-300 bg-sky-50/30 p-3 focus:border-sky-600 focus:outline-none"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-900">
                                    <ImageIcon className="size-3.5 text-sky-700" />
                                    {tr(
                                      "Ảnh bài đọc nhanh (tuỳ chọn — chọn ảnh, kéo thả hoặc bấm vào đây rồi Ctrl+V)",
                                      "Quick Passage Image (optional — upload, drop, or focus & Ctrl+V)",
                                      "読解画像（任意 — 選択・ドロップ・Ctrl+V対応）"
                                    )}
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-xs font-bold text-sky-800 hover:bg-sky-50">
                                      {isUploadingImg ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <Upload className="size-3.5" />
                                      )}
                                      {isUploadingImg
                                        ? tr("Đang tải...", "Uploading...", "アップロード中...")
                                        : block.passageImageUrl
                                          ? tr("Đổi ảnh", "Replace", "変更")
                                          : tr("Tải ảnh lên", "Upload Image", "画像を選択")}
                                      <input
                                        type="file"
                                        accept="image/*"
                                        disabled={isUploadingImg}
                                        onChange={(e) => {
                                          const picked = e.target.files?.[0];
                                          e.target.value = "";
                                          if (picked) handleUploadReadingImage(block.id, picked);
                                        }}
                                        className="hidden"
                                      />
                                    </label>
                                    {block.passageImageUrl && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setFormReadingBlocks((prev) =>
                                            prev.map((item) =>
                                              item.id === block.id
                                                ? { ...item, passageImageUrl: undefined }
                                                : item
                                            )
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100"
                                      >
                                        <X className="size-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {block.passageImageUrl && (
                                  <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 bg-white p-1.5">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={block.passageImageUrl}
                                      alt={block.title || "Passage preview"}
                                      className="max-h-56 w-full rounded object-contain"
                                    />
                                  </div>
                                )}
                              </div>

                              {/* Multi-line Passage Textarea + Underline Tool + Live Furigana Preview */}
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <label
                                    htmlFor={`rb-text-${block.id}`}
                                    className="text-xs font-bold text-slate-700"
                                  >
                                    {tr(
                                      "Nội dung đoạn văn (Hỗ trợ xuống dòng, 漢字[かんじ] và <u>gạch chân</u> — có thể để trống nếu chỉ dùng ảnh)",
                                      "Passage text (multi-line, Furigana & <u>underline</u> — optional if using image)",
                                      "本文（改行・漢字[かんじ]・<u>下線</u>対応 — 画像のみの場合は空欄可）"
                                    )}
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        applyFuriganaToInput(
                                          `rb-text-${block.id}`,
                                          block.passageText || "",
                                          (nextVal) =>
                                            setFormReadingBlocks((prev) =>
                                              prev.map((item) =>
                                                item.id === block.id ? { ...item, passageText: nextVal } : item
                                              )
                                            )
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-0.5 text-xs font-extrabold text-sky-900 hover:bg-sky-100"
                                    >
                                      <span className="font-jp">あ</span>
                                      Furigana
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        applyUnderlineToInput(
                                          `rb-text-${block.id}`,
                                          block.passageText || "",
                                          (nextVal) =>
                                            setFormReadingBlocks((prev) =>
                                              prev.map((item) =>
                                                item.id === block.id ? { ...item, passageText: nextVal } : item
                                              )
                                            )
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-xs font-extrabold text-[#135E36] hover:bg-emerald-100"
                                    >
                                      <span className="underline decoration-2 underline-offset-2">U</span>
                                      {tr("Gạch chân từ", "Underline", "下線")}
                                    </button>
                                  </div>
                                </div>
                                <textarea
                                  id={`rb-text-${block.id}`}
                                  rows={5}
                                  value={block.passageText || ""}
                                  onChange={(e) =>
                                    setFormReadingBlocks((prev) =>
                                      prev.map((item) =>
                                        item.id === block.id
                                          ? { ...item, passageText: e.target.value }
                                          : item
                                      )
                                    )
                                  }
                                  placeholder={tr(
                                    "Dán hoặc gõ đoạn văn tiếng Nhật tại đây (Enter để xuống dòng)...",
                                    "Paste or type Japanese reading passage here...",
                                    "日本語の本文を入力または貼り付けてください..."
                                  )}
                                  className="w-full rounded-xl border border-shinme-border bg-white p-3 font-jp text-xs leading-relaxed text-shinme-ink focus:border-sky-600 focus:outline-none"
                                />
                                {block.passageText && (
                                  <div className="rounded-xl border border-sky-200/80 bg-[#FAF8F2] p-3">
                                    <p className="mb-1 flex items-center gap-1 text-xs font-bold text-[#135E36]">
                                      <Eye className="size-3.5" />
                                      {tr("Xem trước bài đọc (Furigana & Gạch chân):", "Passage Preview:", "本文プレビュー:")}
                                    </p>
                                    <div className="whitespace-pre-line font-jp text-sm leading-loose text-slate-900">
                                      <FuriganaText text={block.passageText} />
                                    </div>
                                  </div>
                                )}
                              </div>

                              {/* Questions belonging to this Reading Block */}
                              <div className="space-y-2.5 pt-1">
                                {blockQs.map((q, localIdx) => {
                                  const missing = q.correctIndex < 0 || q.correctIndex > 3;
                                  return (
                                    <div
                                      key={q.id}
                                      className={`rounded-xl border p-3 space-y-2 bg-slate-50/50 ${
                                        missing ? "border-amber-300" : "border-sky-200/70"
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <span className="rounded-md bg-sky-700 px-2 py-0.5 font-mono text-xs font-bold text-white">
                                            {tr(`Câu ${localIdx + 1}`, `Q${localIdx + 1}`, `問${localIdx + 1}`)}
                                          </span>
                                          {missing && (
                                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                              {tr("Chưa chọn đáp án", "Pick answer", "正解未選択")}
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              applyFuriganaToInput(
                                                `rq-prompt-${q.id}`,
                                                q.prompt,
                                                (nextVal) =>
                                                  setFormQuestions((prev) =>
                                                    prev.map((item) =>
                                                      item.id === q.id ? { ...item, prompt: nextVal } : item
                                                    )
                                                  )
                                              )
                                            }
                                            className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-900 hover:bg-sky-100"
                                          >
                                            <span className="font-jp">あ</span>
                                            Furigana
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              applyUnderlineToInput(
                                                `rq-prompt-${q.id}`,
                                                q.prompt,
                                                (nextVal) =>
                                                  setFormQuestions((prev) =>
                                                    prev.map((item) =>
                                                      item.id === q.id ? { ...item, prompt: nextVal } : item
                                                    )
                                                  )
                                              )
                                            }
                                            className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-bold text-[#135E36] hover:bg-emerald-100"
                                          >
                                            <span className="underline">U</span>
                                            {tr("Gạch chân", "Underline", "下線")}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const next = formQuestions.filter((item) => item.id !== q.id);
                                              setFormQuestions(next);
                                              setFormQuestionsCount(next.length || 5);
                                              setFormMaxScore(next.length || 10);
                                            }}
                                            className="text-xs font-bold text-rose-600 hover:underline"
                                          >
                                            {tr("Xóa câu", "Delete", "削除")}
                                          </button>
                                        </div>
                                      </div>

                                      <input
                                        id={`rq-prompt-${q.id}`}
                                        type="text"
                                        value={q.prompt}
                                        onChange={(e) =>
                                          setFormQuestions((prev) =>
                                            prev.map((item) =>
                                              item.id === q.id ? { ...item, prompt: e.target.value } : item
                                            )
                                          )
                                        }
                                        placeholder={tr("Nội dung câu hỏi đọc hiểu (hỗ trợ 漢字[かんじ] và <u>gạch chân</u>)", "Reading question prompt...", "問題文...")}
                                        className="w-full rounded-lg border border-shinme-border bg-white px-2.5 py-1.5 font-jp text-xs font-bold text-shinme-ink"
                                      />
                                      {q.prompt && (
                                        <div className="rounded-lg bg-shinme-bg px-2.5 py-1 font-jp text-xs text-shinme-primary">
                                          <FuriganaText text={q.prompt} />
                                        </div>
                                      )}

                                      <div className="grid gap-2 sm:grid-cols-2">
                                        {q.options.map((opt, optIdx) => {
                                          const isRight = q.correctIndex === optIdx;
                                          return (
                                            <div
                                              key={optIdx}
                                              className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                                                isRight
                                                  ? "border-shinme-primary bg-emerald-50"
                                                  : "border-shinme-border bg-white"
                                              }`}
                                            >
                                              <input
                                                type="radio"
                                                name={`asg-correct-${q.id}`}
                                                checked={isRight}
                                                onChange={() =>
                                                  setFormQuestions((prev) =>
                                                    prev.map((item) =>
                                                      item.id === q.id
                                                        ? { ...item, correctIndex: optIdx }
                                                        : item
                                                    )
                                                  )
                                                }
                                                className="accent-shinme-primary"
                                              />
                                              <span className="font-mono text-xs font-black text-shinme-primary">
                                                {letters[optIdx]}
                                              </span>
                                              <input
                                                type="text"
                                                value={opt}
                                                onChange={(e) =>
                                                  setFormQuestions((prev) =>
                                                    prev.map((item) => {
                                                      if (item.id !== q.id) return item;
                                                      const nextOpts = [...item.options] as [
                                                        string,
                                                        string,
                                                        string,
                                                        string,
                                                      ];
                                                      nextOpts[optIdx] = e.target.value;
                                                      return { ...item, options: nextOpts };
                                                    })
                                                  )
                                                }
                                                className="min-w-0 flex-1 bg-transparent font-jp text-xs text-shinme-ink focus:outline-none"
                                              />
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  );
                                })}

                                <button
                                  type="button"
                                  onClick={() => handleAddQuestionToReadingBlock(block.id)}
                                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-sky-300 bg-sky-50/50 py-2 text-xs font-extrabold text-sky-900 transition hover:bg-sky-100"
                                >
                                  <Plus className="size-3.5" />
                                  {tr("Thêm câu hỏi cho bài đọc này", "Add Question to This Passage", "この本文に問題を追加")}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* QUIZ / PDF IMPORT SECTION FOR ASSIGNMENTS (1 PT PER QUESTION, NO MONDAI/SKILL) */}
                <div className="sm:col-span-2 space-y-3 rounded-2xl border border-shinme-border bg-shinme-bg/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-black text-shinme-ink">
                        {tr(
                          "Bộ câu hỏi trắc nghiệm (Tuỳ chọn · 1 điểm / câu)",
                          "Multiple-Choice Quiz Questions (Optional · 1 pt / question)",
                          "選択式問題セット（任意 · 1問1点）"
                        )}
                      </p>
                      <p className="text-xs text-shinme-muted">
                        {tr(
                          "Nhập từ file PDF hoặc thêm tay — không chia Mondai/kỹ năng, Sensei tự chọn đáp án đúng trước khi xuất bản.",
                          "Import from PDF or add manually — 1 point each, Sensei picks answer keys before publishing.",
                          "PDFインポートまたは手動追加が可能。公開前に正解を選択してください。"
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIsPdfImportOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-shinme-primary/40 bg-white px-3 py-1.5 text-xs font-extrabold text-shinme-primary shadow-2xs hover:bg-shinme-leaf/40"
                      >
                        <FileUp className="size-3.5" />
                        {tr("Nhập đề từ PDF (AI)", "Import PDF (AI)", "PDF取り込み (AI)")}
                      </button>
                      {formQuestions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setIsBatchAnswerOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-shinme-primary shadow-2xs hover:bg-emerald-100"
                        >
                          <ClipboardList className="size-3.5" />
                          {tr("Nhập đáp án nhanh", "Batch Answers", "一括解答入力")}
                        </button>
                      )}
                      {(formType === "Ngữ pháp" || formType === "Tổng hợp") && (
                        <button
                          type="button"
                          onClick={handleAddManualStarQuestion}
                          className="inline-flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-extrabold text-amber-900 hover:bg-amber-100"
                        >
                          <Star className="size-3.5 fill-amber-500 text-amber-600" />
                          {tr("+ Câu dấu sao ★", "+ Star ★ Question", "+ ★並べ替え問題")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleAddManualQuizQuestion}
                        className="inline-flex items-center gap-1 rounded-xl border border-shinme-border bg-white px-3 py-1.5 text-xs font-bold text-shinme-ink hover:bg-slate-50"
                      >
                        <Plus className="size-3.5" />
                        {tr("Thêm câu tay", "Add Question", "問題を追加")}
                      </button>
                    </div>
                  </div>

                  {formQuestions.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs font-bold text-amber-900">
                        <span className="inline-flex items-center gap-1.5">
                          <AlertTriangle className="size-3.5 text-amber-600" />
                          {tr(
                            `Tổng: ${formQuestions.length} câu (${formQuestions.length} điểm) · Chưa chọn đáp án: ${unansweredQuizCount} câu`,
                            `Total: ${formQuestions.length} questions (${formQuestions.length} pts) · Unanswered: ${unansweredQuizCount}`,
                            `合計：${formQuestions.length}問（${formQuestions.length}点）· 未設定：${unansweredQuizCount}問`
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => setFormQuestions([])}
                          className="text-rose-700 hover:underline"
                        >
                          {tr("Xóa tất cả câu hỏi", "Clear all", "すべて削除")}
                        </button>
                      </div>

                      <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
                        {formQuestions
                          .filter(
                            (q) =>
                              (!q.audioBlockId ||
                                !formAudioBlocks.some((b) => b.id === q.audioBlockId)) &&
                              (!q.passageGroupId ||
                                !formReadingBlocks.some((b) => b.id === q.passageGroupId))
                          )
                          .map((q) => {
                          const qIdx = formQuestions.findIndex((x) => x.id === q.id);
                          const missing = q.correctIndex < 0 || q.correctIndex > 3;
                          const letters = ["1", "2", "3", "4"];
                          return (
                            <div
                              key={q.id}
                              className={`rounded-xl border p-3 space-y-2.5 bg-white ${
                                missing ? "border-amber-300" : "border-shinme-border"
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="rounded-md bg-shinme-primary px-2 py-0.5 font-mono text-xs font-bold text-white">
                                    {tr(`Câu ${qIdx + 1}`, `Q${qIdx + 1}`, `問${qIdx + 1}`)}
                                  </span>
                                  <span className="text-xs font-bold text-shinme-muted">{tr("1đ", "1 pt", "1点")}</span>
                                  {(formType === "Ngữ pháp" || formType === "Tổng hợp" || q.type === "star") && (
                                    <select
                                      value={q.type === "star" ? "star" : "standard"}
                                      onChange={(e) => {
                                        const nextType = e.target.value as "standard" | "star";
                                        setFormQuestions((prev) =>
                                          prev.map((item) =>
                                            item.id === q.id
                                              ? {
                                                  ...item,
                                                  type: nextType,
                                                  ...(nextType === "star"
                                                    ? {
                                                        starPrefix: item.starPrefix || "",
                                                        starSuffix: item.starSuffix || "",
                                                        starSlotIndex: item.starSlotIndex ?? 2,
                                                        prompt:
                                                          item.prompt ||
                                                          "★ に入る最もよいものを1つ選びなさい。",
                                                      }
                                                    : {}),
                                                }
                                              : item
                                          )
                                        );
                                      }}
                                      className={`rounded-lg border px-2 py-0.5 text-xs font-bold ${
                                        q.type === "star"
                                          ? "border-amber-300 bg-amber-50 text-amber-900"
                                          : "border-slate-200 bg-slate-50 text-slate-700"
                                      }`}
                                    >
                                      <option value="standard">{tr("Trắc nghiệm chuẩn", "Standard", "標準選択")}</option>
                                      <option value="star">{tr("★ Câu dấu sao", "★ Star Question", "★ 並べ替え")}</option>
                                    </select>
                                  )}
                                  {missing && (
                                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                                      {tr("Chưa chọn đáp án", "Pick answer", "正解未選択")}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      applyFuriganaToInput(
                                        `sq-prompt-${q.id}`,
                                        q.prompt,
                                        (nextVal) =>
                                          setFormQuestions((prev) =>
                                            prev.map((item) =>
                                              item.id === q.id ? { ...item, prompt: nextVal } : item
                                            )
                                          )
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-900 hover:bg-sky-100"
                                    title={tr("Bôi đen Kanji rồi bấm để thêm Furigana", "Highlight Kanji and click to add Furigana", "漢字を選択してルビを追加")}
                                  >
                                    <span className="font-jp">あ</span>
                                    Furigana
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      applyUnderlineToInput(
                                        `sq-prompt-${q.id}`,
                                        q.prompt,
                                        (nextVal) =>
                                          setFormQuestions((prev) =>
                                            prev.map((item) =>
                                              item.id === q.id ? { ...item, prompt: nextVal } : item
                                            )
                                          )
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-bold text-[#135E36] hover:bg-emerald-100"
                                  >
                                    <span className="underline">U</span>
                                    {tr("Gạch chân", "Underline", "下線")}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next = formQuestions.filter((item) => item.id !== q.id);
                                      setFormQuestions(next);
                                      setFormQuestionsCount(next.length || 5);
                                      setFormMaxScore(next.length || 10);
                                    }}
                                    className="text-xs font-bold text-rose-600 hover:underline"
                                  >
                                    {tr("Xóa", "Delete", "削除")}
                                  </button>
                                </div>
                              </div>

                              {q.type === "star" && (
                                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/50 p-3">
                                  <div className="grid gap-2 sm:grid-cols-3">
                                    <input
                                      type="text"
                                      value={q.starPrefix || ""}
                                      onChange={(e) =>
                                        setFormQuestions((prev) =>
                                          prev.map((item) =>
                                            item.id === q.id ? { ...item, starPrefix: e.target.value } : item
                                          )
                                        )
                                      }
                                      placeholder={tr("Vế đầu (trước 4 ô trống)", "Prefix clause", "前半文")}
                                      className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 font-jp text-xs text-slate-900"
                                    />
                                    <select
                                      value={q.starSlotIndex ?? 2}
                                      onChange={(e) =>
                                        setFormQuestions((prev) =>
                                          prev.map((item) =>
                                            item.id === q.id
                                              ? { ...item, starSlotIndex: Number(e.target.value) }
                                              : item
                                          )
                                        )
                                      }
                                      className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-bold text-amber-900"
                                    >
                                      <option value={0}>★ ___ ___ ___ (Ô 1)</option>
                                      <option value={1}>___ ★ ___ ___ (Ô 2)</option>
                                      <option value={2}>___ ___ ★ ___ (Ô 3 · JLPT)</option>
                                      <option value={3}>___ ___ ___ ★ (Ô 4)</option>
                                    </select>
                                    <input
                                      type="text"
                                      value={q.starSuffix || ""}
                                      onChange={(e) =>
                                        setFormQuestions((prev) =>
                                          prev.map((item) =>
                                            item.id === q.id ? { ...item, starSuffix: e.target.value } : item
                                          )
                                        )
                                      }
                                      placeholder={tr("Vế cuối (sau 4 ô trống)", "Suffix clause", "後半文")}
                                      className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 font-jp text-xs text-slate-900"
                                    />
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-white px-3 py-2 font-jp text-xs text-slate-900">
                                    <FuriganaText text={q.starPrefix || ""} />
                                    {[0, 1, 2, 3].map((slotIdx) =>
                                      (q.starSlotIndex ?? 2) === slotIdx ? (
                                        <span
                                          key={slotIdx}
                                          className="rounded border border-amber-500 bg-amber-100 px-2 py-0.5 font-bold text-amber-900"
                                        >
                                          ★
                                        </span>
                                      ) : (
                                        <span key={slotIdx} className="border-b border-slate-500 px-3 text-transparent">
                                          __
                                        </span>
                                      )
                                    )}
                                    <FuriganaText text={q.starSuffix || ""} />
                                  </div>
                                </div>
                              )}

                              <input
                                id={`sq-prompt-${q.id}`}
                                type="text"
                                value={q.prompt}
                                onChange={(e) =>
                                  setFormQuestions((prev) =>
                                    prev.map((item) =>
                                      item.id === q.id ? { ...item, prompt: e.target.value } : item
                                    )
                                  )
                                }
                                placeholder={tr("Nội dung câu hỏi (hỗ trợ 漢字[かんじ] và <u>gạch chân</u>)", "Question prompt...", "問題文（漢字[かんじ]・<u>下線</u>対応）...")}
                                className="w-full rounded-lg border border-shinme-border px-2.5 py-1.5 font-jp text-xs font-bold text-shinme-ink"
                              />
                              {q.prompt && (
                                <div className="rounded-lg bg-shinme-bg px-2.5 py-1 font-jp text-xs text-shinme-primary">
                                  <FuriganaText text={q.prompt} />
                                </div>
                              )}

                              <div className="grid gap-2 sm:grid-cols-2">
                                {q.options.map((opt, optIdx) => {
                                  const isRight = q.correctIndex === optIdx;
                                  return (
                                    <div
                                      key={optIdx}
                                      className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                                        isRight
                                          ? "border-shinme-primary bg-emerald-50"
                                          : "border-shinme-border bg-white"
                                      }`}
                                    >
                                      <input
                                        type="radio"
                                        name={`asg-correct-${q.id}`}
                                        checked={isRight}
                                        onChange={() =>
                                          setFormQuestions((prev) =>
                                            prev.map((item) =>
                                              item.id === q.id
                                                ? { ...item, correctIndex: optIdx }
                                                : item
                                            )
                                          )
                                        }
                                        className="accent-shinme-primary"
                                      />
                                      <span className="font-mono text-xs font-black text-shinme-primary">
                                        {letters[optIdx]}
                                      </span>
                                      <input
                                        type="text"
                                        value={opt}
                                        onChange={(e) =>
                                          setFormQuestions((prev) =>
                                            prev.map((item) => {
                                              if (item.id !== q.id) return item;
                                              const nextOpts = [...item.options] as [
                                                string,
                                                string,
                                                string,
                                                string,
                                              ];
                                              nextOpts[optIdx] = e.target.value;
                                              return { ...item, options: nextOpts };
                                            })
                                          )
                                        }
                                        className="min-w-0 flex-1 bg-transparent font-jp text-xs text-shinme-ink focus:outline-none"
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-shinme-line">
                <Button variant="ghost" size="sm" onClick={() => setIsCreateOpen(false)}>
                  {tr("Hủy", "Cancel", "キャンセル")}
                </Button>
                <Button size="sm" onClick={handleCreateAssignment} disabled={isSubmittingNew}>
                  {isSubmittingNew ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> {tr("Đang tạo...", "Creating...", "作成中...")}
                    </>
                  ) : (
                    <>
                      <Save className="size-4" />{" "}
                      {formQuestions.length > 0
                        ? tr(
                            `Xuất bản bài tập (${formQuestions.length} câu · ${formQuestions.length}đ)`,
                            `Publish Quiz (${formQuestions.length} Qs)`,
                            `公開する（${formQuestions.length}問 · ${formQuestions.length}点）`
                          )
                        : tr("Tạo bài tập", "Create Assignment", "課題を作成")}
                    </>
                  )}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      <PdfImportDialog
        open={isPdfImportOpen}
        onOpenChange={setIsPdfImportOpen}
        defaultLevel={formLevel === "KAIWA" ? "N3" : formLevel}
        modeType="assignment"
        onImported={handleAssignmentPdfImported}
      />

      <BatchAnswerDialog
        open={isBatchAnswerOpen}
        onOpenChange={setIsBatchAnswerOpen}
        questions={formQuestions}
        showSections={false}
        onApply={(updates) => {
          const count = Object.keys(updates).length;
          if (count === 0) return;
          setFormQuestions((prev) =>
            prev.map((q) => (updates[q.id] !== undefined ? { ...q, correctIndex: updates[q.id] } : q))
          );
          toast.success(
            tr(
              `Đã áp dụng nhanh ${count} đáp án (1–4)!`,
              `Applied ${count} answer keys (1–4)!`,
              `${count}問の解答（1〜4）を一括適用しました！`
            )
          );
        }}
      />
    </div>
  );
}

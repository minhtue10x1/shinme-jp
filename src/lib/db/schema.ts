import type {
  ExamSectionId,
  MondaiType,
  AudioPlayLimit,
  TestQuestion,
  ChoukaiAudioMarker,
  ChoukaiScriptCue,
} from "@/lib/test-center-store";
import type { JLPTOfficialScores, SectionScoreResult } from "@/lib/jlpt-barem";
import type { RoleId } from "@/lib/role-context";

/* =====================================================================
 * 1. USERS & PROFILES COLLECTION: `users`
 * ===================================================================== */
export type UserProfileDoc = {
  uid: string;
  email: string;
  role: RoleId; // "student" | "sensei" | "admin"
  code: string; // e.g. "HV-202601", "SS-TANAKA"
  fullName: string;
  fullNameJa?: string;
  avatarText: string;
  avatarUrl?: string;
  phone?: string;
  classId?: string; // lớp học đang tham gia
  className?: string;
  targetJLPT?: "N5" | "N4" | "N3" | "N2" | "N1" | "KAIWA";
  createdAt: string;
  updatedAt?: string;
};

/* =====================================================================
 * 2. CLASSES COLLECTION: `classes`
 * ===================================================================== */
export type ClassDoc = {
  id: string;
  code: string;
  name: string;
  shortName: string;
  level: "N5" | "N4" | "N3" | "N2" | "N1" | "KAIWA";
  senseiId: string;
  senseiName: string;
  schedule: string; // "Thứ 2 · 4 · 6"
  time: string; // "19:00 – 21:00"
  room: string;
  totalSessions: number;
  completedSessions: number;
  studentsCount: number;
  currentLesson: string;
  currentLessonJa?: string;
  createdAt: string;
};

/* =====================================================================
 * 3. TESTS COLLECTION: `tests`
 * ===================================================================== */
export type JLPTTestDoc = {
  id: string;
  code: string;
  title: string;
  titleJa: string;
  classId: string;
  className: string;
  level: "N5" | "N4" | "N3" | "N2" | "N1" | "KAIWA";
  durationMinutes: number;
  /** Per-section time limits in minutes (official JLPT presets by level) */
  sectionTimers?: {
    goi: number;
    bunpou_dokkai: number;
    choukai: number;
  };
  /** Full-length JLPT Choukai audio track for the entire Listening section */
  choukaiAudioUrl?: string;
  choukaiAudioPath?: string;
  choukaiAudioName?: string;
  choukaiAudioDurationSec?: number;
  /** Authoring-only fields (stripped from `tests/` on save and stored in `test_answer_keys/`) */
  choukaiMarkers?: ChoukaiAudioMarker[];
  choukaiTranscript?: ChoukaiScriptCue[];
  deadline: string;
  maxAttempts: number;
  passScore: number;
  totalPoints: number;
  shuffleQuestions: boolean;
  createdBy: string;
  createdAt: string;
  questions: TestQuestion[];
};

/* =====================================================================
 * 3B. TEST ANSWER KEYS COLLECTION: `test_answer_keys` (Server & Sensei/Admin only)
 * ===================================================================== */
export type TestAnswerKeyEntry = {
  correctIndex: number;
  explanation: string;
  starCorrectOrder?: [number, number, number, number];
  audioScript?: { speaker: string; textJa: string; textVi: string }[];
};

export type TestAnswerKeyDoc = {
  testId: string;
  passScore: number;
  totalPoints: number;
  answers: Record<string, TestAnswerKeyEntry>;
  /** Secure Mondai/question jump markers & time-synced script for Sensei Live & post-submit review */
  choukaiMarkers?: ChoukaiAudioMarker[];
  choukaiTranscript?: ChoukaiScriptCue[];
  updatedAt: string;
};

/* =====================================================================
 * 4. TEST SUBMISSIONS COLLECTION: `test_submissions`
 * ===================================================================== */
export type TestSubmissionDoc = {
  id: string;
  testId: string;
  studentId: string;
  studentCode: string;
  studentName: string;
  score: number;
  totalPoints: number;
  passed: boolean;
  durationSeconds: number;
  answers: Record<string, number>;
  submittedAt: string;
  /** Independent per-section results (correct/total + Mondai breakdown) */
  sectionResults?: Partial<Record<ExamSectionId, SectionScoreResult>>;
  /** Official JLPT 3-bucket scaled scores (Goi+Bunpou /60, Dokkai /60, Choukai /60 -> Total /180) */
  jlptScores?: JLPTOfficialScores;
  /** Which sections have been submitted so far in this attempt */
  completedSections?: ExamSectionId[];
  /** True once all available sections in this exam have been submitted */
  isComplete?: boolean;
  /** Overall JLPT scaled total (0..180) once all sections are complete */
  scaledTotal?: number;
  /** Max overall JLPT scaled score (180 for 3-section JLPT exams) */
  scaledMax?: number;
};

/* =====================================================================
 * 5. ANNOUNCEMENTS COLLECTION: `announcements`
 * ===================================================================== */
export type AnnouncementDoc = {
  id: string;
  classId: string; // or "ALL"
  className: string;
  title: string;
  titleJa?: string;
  content: string;
  authorName: string;
  authorRole: "Sensei" | "Admin";
  category: "BTVN & Luyện thi" | "Lịch học & Phòng học" | "Tài liệu học tập" | "Thông báo chung";
  isPinned: boolean;
  createdAt: string;
};

/* =====================================================================
 * 6. LEADS COLLECTION: `leads`
 * ===================================================================== */
export type LeadDoc = {
  id: string;
  fullName: string;
  phone: string;
  email?: string;
  currentLevel: string;
  targetGoal: string;
  status: "Chưa liên hệ" | "Đang tư vấn" | "Đã đăng ký" | "Hủy";
  notes?: string;
  createdAt: string;
};

/* =====================================================================
 * 7. MATERIALS COLLECTION: `materials`
 * ===================================================================== */
export type MaterialDoc = {
  id: string;
  title: string;
  titleJa?: string;
  classId: string; // "ALL" hoặc ID lớp
  className: string;
  format: "PDF" | "Audio" | "Slide" | "Doc";
  category: "Giáo trình chính" | "Kanji & Từ vựng" | "Nghe hiểu Chokai" | "Ngữ pháp & Đề thi" | "Tài liệu bổ trợ";
  lesson: string;
  fileUrl: string;
  storagePath?: string; // Đường dẫn private trên Firebase Storage (dùng tạo Signed URL ngắn hạn)
  fileName: string;
  size?: string;
  uploadedBy: string;
  createdAt: string;
};

/* =====================================================================
 * 8. ASSIGNMENTS COLLECTION: `assignments`
 * ===================================================================== */
export type AssignmentSubmissionInfo = {
  score?: number;
  maxScore?: number;
  feedback?: string;
  studentAnswer?: string;
  answers?: Record<string, number>;
  studentName?: string;
  studentCode?: string;
  submittedAt?: string;
  gradedAt?: string;
  status: "todo" | "submitted" | "graded";
};

export type AssignmentAudioBlock = {
  id: string;
  title: string;
  audioUrl: string;
  audioPath?: string;
  audioName?: string;
};

export type AssignmentReadingBlock = {
  id: string;
  title: string;
  passageType?: "short" | "medium" | "long" | "info";
  passageText?: string;
  passageImageUrl?: string;
};

export type AssignmentDoc = {
  id: string;
  code: string;
  title: string;
  titleJa?: string;
  classId: string; // or "ALL"
  className: string;
  level: "N5" | "N4" | "N3" | "N2" | "N1" | "KAIWA";
  type: "Kanji" | "Ngữ pháp" | "Đọc hiểu" | "Nghe hiểu" | "Kaiwa" | "Tổng hợp";
  dueDate: string;
  questionsCount: number;
  maxScore: number;
  description?: string;
  /** Optional audio blocks for Listening Mondai (1 or many audio files, each with 1+ linked questions) */
  audioBlocks?: AssignmentAudioBlock[];
  /** Optional reading blocks for Reading Mondai (short/medium/long passages or images, each with 1+ linked questions) */
  readingBlocks?: AssignmentReadingBlock[];
  /** Optional multiple-choice quiz questions (1 pt each, imported from PDF or authored manually) */
  questions?: TestQuestion[];
  createdBy: string;
  createdAt: string;
  submissions?: Record<string, AssignmentSubmissionInfo>;
};


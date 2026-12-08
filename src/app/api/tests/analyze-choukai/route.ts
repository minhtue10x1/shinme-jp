import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import { getAdminAuth, getAdminDb, isFirebaseAdminConfigured } from "@/lib/firebase-admin";
import { resolveActiveGeminiModels } from "@/lib/gemini-models";
import type { ChoukaiAudioMarker, ChoukaiScriptCue } from "@/lib/test-center-store";

export const runtime = "nodejs";
export const maxDuration = 300;

type QuestionHint = {
  id: string;
  mondaiLabel: string;
  localNumber: number;
};

type AnalyzePayload = {
  audioUrl?: string;
  level?: string;
  audioDurationSec?: number;
  questions?: QuestionHint[];
};

function parseTimestampToSec(raw: string | number | undefined): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(":").map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return Math.round(parts[0] * 60 + parts[1]);
  }
  if (parts.length === 3) {
    return Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  if (parts.length === 1) {
    return Math.round(parts[0]);
  }
  return null;
}

function formatSecToMMSS(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    markers: {
      type: Type.ARRAY,
      description:
        "Ordered list of exact MM:SS timestamps for each JLPT Choukai Mondai / numbered question announcement (e.g. 問題1・1番 at '01:14', 問題1・2番 at '02:38').",
      items: {
        type: Type.OBJECT,
        properties: {
          label: {
            type: Type.STRING,
            description: "Concise Japanese marker label, e.g. '問題1・1番' or '問題2・3番'",
          },
          mondaiLabel: {
            type: Type.STRING,
            description: "Mondai group label, e.g. '問題1', '問題2', '問題3', '問題4', '問題5'",
          },
          questionNumber: {
            type: Type.INTEGER,
            description: "Question number within the Mondai (1, 2, 3...)",
          },
          questionId: {
            type: Type.STRING,
            description: "Matching question ID from the provided list if available, else empty string",
          },
          startTime: {
            type: Type.STRING,
            description: "EXACT wall-clock timestamp in MM:SS format (e.g. '01:14', '23:05') when this question begins (when the chime/number 'いちばん/にばん' is announced).",
          },
          endTime: {
            type: Type.STRING,
            description: "EXACT wall-clock timestamp in MM:SS format when this question finishes.",
          },
        },
        required: ["label", "mondaiLabel", "questionNumber", "startTime"],
      },
    },
    transcript: {
      type: Type.ARRAY,
      description:
        "Time-synced Japanese dialogue/monologue lines using EXACT MM:SS wall-clock timestamps matching the real audio playback timeline.",
      items: {
        type: Type.OBJECT,
        properties: {
          startTime: {
            type: Type.STRING,
            description: "EXACT wall-clock start timestamp in MM:SS format (e.g. '01:18', '14:32')",
          },
          endTime: {
            type: Type.STRING,
            description: "EXACT wall-clock end timestamp in MM:SS format (e.g. '01:24', '14:38')",
          },
          speaker: {
            type: Type.STRING,
            description: "Speaker label in Japanese: '男', '女', 'アナウンス', '質問'",
          },
          textJa: {
            type: Type.STRING,
            description: "Accurate Japanese transcript of this utterance",
          },
          textVi: {
            type: Type.STRING,
            description: "Concise natural Vietnamese translation for Sensei explanation",
          },
        },
        required: ["startTime", "endTime", "speaker", "textJa", "textVi"],
      },
    },
  },
  required: ["markers", "transcript"],
};

function guessMimeType(url: string, contentTypeHeader: string | null): string {
  const ct = (contentTypeHeader || "").split(";")[0].trim().toLowerCase();
  if (ct.startsWith("audio/")) return ct;
  const lower = url.toLowerCase();
  if (lower.includes(".m4a")) return "audio/mp4";
  if (lower.includes(".wav")) return "audio/wav";
  if (lower.includes(".ogg")) return "audio/ogg";
  return "audio/mpeg";
}

export async function POST(request: Request) {
  let uploadedGeminiFileName: string | null = null;
  let aiClient: GoogleGenAI | null = null;

  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        { error: "Chưa cấu hình GEMINI_API_KEY trên máy chủ." },
        { status: 503 }
      );
    }

    // Verify Admin/Sensei auth
    if (isFirebaseAdminConfigured()) {
      const adminAuth = getAdminAuth();
      const adminDb = getAdminDb();
      if (adminAuth && adminDb) {
        const authHeader = request.headers.get("authorization") || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
        if (!token) {
          return NextResponse.json({ error: "Thiếu token xác thực." }, { status: 401 });
        }
        const decoded = await adminAuth.verifyIdToken(token);
        const userSnap = await adminDb.collection("users").doc(decoded.uid).get();
        const role = userSnap.exists ? (userSnap.data()?.role as string | undefined) : "guest";
        if (role !== "admin" && role !== "sensei") {
          return NextResponse.json(
            { error: "Chỉ Admin hoặc Giáo viên (Sensei) mới có quyền phân tích file nghe." },
            { status: 403 }
          );
        }
      }
    }

    const body = (await request.json().catch(() => ({}))) as AnalyzePayload;
    const audioUrl = (body.audioUrl || "").trim();
    if (!audioUrl || !/^https:\/\//i.test(audioUrl)) {
      return NextResponse.json(
        { error: "URL file nghe không hợp lệ (cần link HTTPS hợp lệ)." },
        { status: 400 }
      );
    }

    // Download audio file
    const audioRes = await fetch(audioUrl);
    if (!audioRes.ok) {
      return NextResponse.json(
        { error: `Không thể tải file nghe từ link đã cung cấp (HTTP ${audioRes.status}).` },
        { status: 400 }
      );
    }

    const arrayBuf = await audioRes.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 100 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Dung lượng file nghe vượt quá giới hạn 100MB hoặc bị trống." },
        { status: 400 }
      );
    }

    const mimeType = guessMimeType(audioUrl, audioRes.headers.get("content-type"));
    const audioBlob = new Blob([arrayBuf], { type: mimeType });

    // Upload to Gemini Files API
    const ai = new GoogleGenAI({ apiKey });
    aiClient = ai;
    const uploaded = await ai.files.upload({
      file: audioBlob,
      config: { mimeType },
    });

    if (!uploaded.name || !uploaded.uri) {
      return NextResponse.json(
        { error: "Không thể tải file nghe lên Gemini Files API." },
        { status: 502 }
      );
    }
    uploadedGeminiFileName = uploaded.name;

    // Wait for Gemini file processing to become ACTIVE
    let fileState = uploaded.state;
    let fileUri = uploaded.uri;
    for (let attempt = 0; attempt < 30 && fileState === "PROCESSING"; attempt++) {
      await new Promise((r) => setTimeout(r, 2000));
      const check = await ai.files.get({ name: uploaded.name });
      fileState = check.state;
      if (check.uri) fileUri = check.uri;
    }

    if (fileState === "FAILED") {
      return NextResponse.json(
        { error: "Gemini không thể xử lý định dạng file nghe này." },
        { status: 502 }
      );
    }

    const questionHints = Array.isArray(body.questions) ? body.questions : [];
    const hintText =
      questionHints.length > 0
        ? [
            "Here are the exam's Choukai questions in order (match `questionId` when possible):",
            ...questionHints.map(
              (q) => `- id="${q.id}" | ${q.mondaiLabel} | #${q.localNumber}`
            ),
          ].join("\n")
        : "";

    const totalDurSec =
      typeof body.audioDurationSec === "number" && Number.isFinite(body.audioDurationSec) && body.audioDurationSec > 0
        ? Math.round(body.audioDurationSec)
        : 0;

    const prompt = [
      `You are an expert JLPT ${body.level || "N3"} Listening (聴解) audio indexer and transcriber for a Japanese language school.`,
      "Listen carefully to the ENTIRE audio track from 00:00 to the very end.",
      totalDurSec > 0
        ? `TOTAL AUDIO DURATION: ${formatSecToMMSS(totalDurSec)} (${totalDurSec} seconds). Every timestamp MUST align accurately with this exact wall-clock timeline (00:00 to ${formatSecToMMSS(totalDurSec)}).`
        : "",
      "",
      "CRITICAL TIMING ACCURACY RULES (VERY IMPORTANT):",
      "- ALWAYS use exact wall-clock `MM:SS` timestamps (e.g. '01:14', '15:42', '39:08') — NEVER omit or compress silent pauses!",
      "- JLPT Choukai audio contains long silent thinking pauses (5–15 seconds between questions, plus 10–20 seconds of reading-time silence before each question in 問題2, plus intro music/instructions). You MUST preserve the real elapsed time across ALL silences so timestamps do NOT drift earlier!",
      "- For `markers`: anchor each marker at the EXACT `MM:SS` when the announcer says the question number ('いちばん', 'にばん', 'さんばん'...) or chimes into that question. Include every numbered question across 問題1, 問題2, 問題3, 問題4, 問題5.",
      "- For `transcript`: break each dialogue/question into natural spoken turns (speaker: '男', '女', 'アナウンス', '質問') with exact `startTime` and `endTime` in `MM:SS` format, faithful Japanese (`textJa`), and concise Vietnamese (`textVi`).",
      "- Keep all timestamps strictly chronological and never exceed the audio duration.",
      hintText,
    ]
      .filter(Boolean)
      .join("\n");

    // For precise audio timestamping, prioritize full Flash & Pro models BEFORE flash-lite
    const allActive = await resolveActiveGeminiModels(ai);
    const fullFlash = allActive.filter((m) => m.includes("flash") && !m.includes("lite"));
    const proModels = allActive.filter((m) => m.includes("pro"));
    const liteModels = allActive.filter((m) => m.includes("lite"));
    const modelCandidates = Array.from(new Set([...fullFlash, ...proModels, ...liteModels]));

    let rawText = "";
    let lastError = "";
    let usedModel = "";
    for (const modelName of modelCandidates) {
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [
            {
              role: "user",
              parts: [
                { fileData: { fileUri, mimeType } },
                { text: prompt },
              ],
            },
          ],
          config: {
            responseMimeType: "application/json",
            responseSchema: RESPONSE_SCHEMA,
            temperature: 0,
          },
        });
        rawText = response.text || "";
        if (rawText) {
          usedModel = modelName;
          break;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    if (!rawText) {
      return NextResponse.json(
        { error: `AI không thể phân tích file nghe: ${lastError || "Empty response"}` },
        { status: 502 }
      );
    }

    const parsed = JSON.parse(rawText) as {
      markers?: Array<{
        label?: string;
        mondaiLabel?: string;
        questionNumber?: number;
        questionId?: string;
        startTime?: string;
        endTime?: string;
        startSec?: number;
        endSec?: number;
      }>;
      transcript?: Array<{
        startTime?: string;
        endTime?: string;
        startSec?: number;
        endSec?: number;
        speaker?: string;
        textJa?: string;
        textVi?: string;
      }>;
    };

    const clampSec = (s: number) => (totalDurSec > 0 ? Math.min(totalDurSec, Math.max(0, s)) : Math.max(0, s));

    const markers: ChoukaiAudioMarker[] = (parsed.markers || [])
      .map<ChoukaiAudioMarker | null>((m, i) => {
        const start = parseTimestampToSec(m.startTime ?? m.startSec);
        if (start === null) return null;
        const end = parseTimestampToSec(m.endTime ?? m.endSec);
        return {
          id: `mk-${i + 1}`,
          label: (m.label || `問題・${i + 1}番`).trim(),
          mondaiLabel: (m.mondaiLabel || "問題1").trim(),
          questionNumber: typeof m.questionNumber === "number" ? m.questionNumber : i + 1,
          ...(m.questionId?.trim() ? { questionId: m.questionId.trim() } : {}),
          startSec: clampSec(start),
          ...(end !== null && end > start ? { endSec: clampSec(end) } : {}),
        };
      })
      .filter((m): m is ChoukaiAudioMarker => m !== null)
      .sort((a, b) => a.startSec - b.startSec);

    const transcript: ChoukaiScriptCue[] = (parsed.transcript || [])
      .map<ChoukaiScriptCue | null>((c, i) => {
        const start = parseTimestampToSec(c.startTime ?? c.startSec);
        if (start === null || !c.textJa?.trim()) return null;
        const parsedEnd = parseTimestampToSec(c.endTime ?? c.endSec);
        const s = clampSec(start);
        const e = parsedEnd !== null && parsedEnd > s ? clampSec(parsedEnd) : clampSec(s + 4);
        return {
          id: `cue-${i + 1}`,
          startSec: s,
          endSec: e,
          speaker: (c.speaker || "アナウンス").trim(),
          textJa: c.textJa.trim(),
          textVi: (c.textVi || "").trim(),
        };
      })
      .filter((c): c is ChoukaiScriptCue => c !== null)
      .sort((a, b) => a.startSec - b.startSec);

    return NextResponse.json({
      markers,
      transcript,
      model: usedModel,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error analyzing Choukai audio";
    console.error("[api/tests/analyze-choukai] Error:", err);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    if (aiClient && uploadedGeminiFileName) {
      aiClient.files.delete({ name: uploadedGeminiFileName }).catch(() => undefined);
    }
  }
}

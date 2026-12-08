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
  questions?: QuestionHint[];
};

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    markers: {
      type: Type.ARRAY,
      description:
        "Ordered list of exact start timestamps (in seconds) for each JLPT Choukai Mondai / numbered question (e.g. 問題1・1番, 問題1・2番, 問題2・1番...).",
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
          startSec: {
            type: Type.NUMBER,
            description: "Start timestamp in seconds from beginning of audio (e.g. 74 for 01:14)",
          },
          endSec: {
            type: Type.NUMBER,
            description: "End timestamp in seconds for this question",
          },
        },
        required: ["label", "mondaiLabel", "questionNumber", "startSec"],
      },
    },
    transcript: {
      type: Type.ARRAY,
      description:
        "Time-synced Japanese dialogue/monologue lines for Sensei live teaching & karaoke highlight.",
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: {
            type: Type.NUMBER,
            description: "Exact start second of this spoken utterance",
          },
          endSec: {
            type: Type.NUMBER,
            description: "Exact end second of this spoken utterance",
          },
          speaker: {
            type: Type.STRING,
            description: "Speaker label in Japanese: '男', '女', 'アナウンス', '先生', etc.",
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
        required: ["startSec", "endSec", "speaker", "textJa", "textVi"],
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

    const prompt = [
      `You are an expert JLPT ${body.level || "N3"} Listening (聴解) audio indexer and transcriber for a Japanese language school.`,
      "Listen carefully to the ENTIRE audio track from start to end.",
      "",
      "TASKS:",
      "1. `markers`: Identify the EXACT start timestamp (in seconds, e.g. 74 for 01:14) for EVERY Mondai question announcement (e.g. '1番', '2番', ... inside 問題1, 問題2, 問題3, 問題4, 問題5). Use concise Japanese labels like '問題1・1番', '問題2・1番'. Skip the practice example ('例') or label it '問題1・例' if needed, and always include all numbered test questions.",
      "2. `transcript`: Provide an accurate, time-synced Japanese transcript of the spoken dialogues/questions with `startSec`, `endSec`, `speaker` ('男', '女', 'アナウンス', '質問'), `textJa` (natural Japanese), and `textVi` (concise Vietnamese translation).",
      "3. Ensure all `startSec` and `endSec` values are strictly non-negative numbers in chronological order and match the real audio timeline accurately so a teacher can click any line to seek the audio.",
      hintText,
    ]
      .filter(Boolean)
      .join("\n");

    const modelCandidates = await resolveActiveGeminiModels(ai);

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
            temperature: 0.1,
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
        startSec?: number;
        endSec?: number;
      }>;
      transcript?: Array<{
        startSec?: number;
        endSec?: number;
        speaker?: string;
        textJa?: string;
        textVi?: string;
      }>;
    };

    const markers: ChoukaiAudioMarker[] = (parsed.markers || [])
      .filter((m) => typeof m.startSec === "number" && Number.isFinite(m.startSec))
      .map((m, i) => ({
        id: `mk-${i + 1}`,
        label: (m.label || `問題・${i + 1}番`).trim(),
        mondaiLabel: (m.mondaiLabel || "問題1").trim(),
        questionNumber: typeof m.questionNumber === "number" ? m.questionNumber : i + 1,
        ...(m.questionId?.trim() ? { questionId: m.questionId.trim() } : {}),
        startSec: Math.max(0, Math.round(m.startSec!)),
        ...(typeof m.endSec === "number" && Number.isFinite(m.endSec)
          ? { endSec: Math.max(0, Math.round(m.endSec)) }
          : {}),
      }))
      .sort((a, b) => a.startSec - b.startSec);

    const transcript: ChoukaiScriptCue[] = (parsed.transcript || [])
      .filter(
        (c) =>
          typeof c.startSec === "number" &&
          Number.isFinite(c.startSec) &&
          Boolean(c.textJa?.trim())
      )
      .map((c, i) => {
        const s = Math.max(0, Math.round(c.startSec!));
        const e =
          typeof c.endSec === "number" && Number.isFinite(c.endSec) && c.endSec > s
            ? Math.round(c.endSec)
            : s + 4;
        return {
          id: `cue-${i + 1}`,
          startSec: s,
          endSec: e,
          speaker: (c.speaker || "アナウンス").trim(),
          textJa: c.textJa!.trim(),
          textVi: (c.textVi || "").trim(),
        };
      })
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

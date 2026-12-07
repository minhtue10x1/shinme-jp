import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import { getAdminAuth, getAdminDb, isFirebaseAdminConfigured } from "@/lib/firebase-admin";
import { normalizeUnderlinedFurigana } from "@/lib/furigana";
import { formatBaremForPrompt, resolveQuestionPoints } from "@/lib/jlpt-barem";
import type { ExamSectionId, MondaiType, TestQuestion } from "@/lib/test-center-store";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_PDF_BYTES = 15 * 1024 * 1024;

// Cache discovered active models for 10 minutes per serverless instance
let cachedModels: { names: string[]; fetchedAt: number } | null = null;
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

async function resolveActiveModels(ai: GoogleGenAI): Promise<string[]> {
  const customPrimary = process.env.GEMINI_MODEL?.trim();
  const now = Date.now();

  if (cachedModels && now - cachedModels.fetchedAt < MODEL_CACHE_TTL_MS) {
    return customPrimary
      ? Array.from(new Set([customPrimary, ...cachedModels.names]))
      : cachedModels.names;
  }

  const discovered: string[] = [];
  try {
    const pager = await ai.models.list();
    for await (const m of pager) {
      const rawName = (m.name || "").replace(/^models\//, "");
      if (!rawName.startsWith("gemini-")) continue;
      // Skip non-text/non-PDF specialized models (embeddings, image generation, video, tts, live, etc.)
      if (/(embed|image|veo|tts|audio|live|aqa|bisociat|robotics|computer-use|learnlm)/i.test(rawName)) {
        continue;
      }
      // Skip deprecated 1.x / 2.0 / 2.5 flash models that return 404 for new users
      if (/^gemini-(1\.|2\.0|2\.5-flash)/i.test(rawName)) {
        continue;
      }
      const actions = (m as { supportedActions?: string[] }).supportedActions;
      if (Array.isArray(actions) && actions.length > 0 && !actions.includes("generateContent")) {
        continue;
      }
      discovered.push(rawName);
    }
  } catch (err) {
    console.warn("[api/tests/import-pdf] ListModels failed, using defaults:", err);
  }

  // Sort preferred models first: flash-lite -> flash -> pro (newest versions first)
  const scoreModel = (name: string): number => {
    let score = 0;
    if (name.includes("flash-lite")) score += 30;
    else if (name.includes("flash")) score += 25;
    else if (name.includes("pro")) score += 15;
    if (name.includes("3.8")) score += 10;
    else if (name.includes("3.5")) score += 9;
    else if (name.includes("3.0") || name.includes("3-")) score += 8;
    else if (name.includes("2.5")) score += 5;
    if (name.includes("exp") || name.includes("preview")) score -= 3;
    return score;
  };

  // Pick a balanced mix of top Flash models AND top Pro models so if the Flash pool hits 503,
  // we immediately fall back to the separate Pro GPU pool (usually much less congested on Tier 1 Paid).
  const flashModels = discovered.filter((n) => n.includes("flash")).sort((a, b) => scoreModel(b) - scoreModel(a));
  const proModels = discovered.filter((n) => n.includes("pro")).sort((a, b) => scoreModel(b) - scoreModel(a));
  const mixedTop = [...flashModels.slice(0, 3), ...proModels.slice(0, 3)];

  const fallbackDefaults = [
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-2.5-pro",
  ];

  const finalList = Array.from(
    new Set([
      ...(customPrimary ? [customPrimary] : []),
      ...(mixedTop.length > 0 ? mixedTop : fallbackDefaults),
    ])
  );

  cachedModels = { names: finalList, fetchedAt: now };
  return finalList;
}

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    detectedLevel: {
      type: Type.STRING,
      enum: ["N5", "N4", "N3", "N2", "N1", "OTHER"],
      description: "Detected JLPT level from the PDF exam (N5, N4, N3, N2, N1, or OTHER for mini-tests)",
    },
    suggestedTitle: {
      type: Type.STRING,
      description: "Concise Vietnamese exam title inferred from the PDF header",
    },
    suggestedTitleJa: {
      type: Type.STRING,
      description: "Concise Japanese exam title from the PDF header",
    },
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          type: {
            type: Type.STRING,
            enum: ["standard", "star", "dokkai", "choukai"],
          },
          skill: {
            type: Type.STRING,
            enum: ["vocabulary", "grammar", "reading", "listening"],
            description: "JLPT skill category of this question",
          },
          mondaiNumber: {
            type: Type.INTEGER,
            description: "Numeric Mondai number from the PDF (e.g. 1 for 問題1, 4 for 問題4; 0 if non-standard mini-test)",
          },
          points: {
            type: Type.INTEGER,
            description: "Raw weight points per question assigned strictly from the JLPT Barem table or mini-test fallback rules",
          },
          mondaiLabel: { type: Type.STRING },
          instruction: { type: Type.STRING },
          prompt: {
            type: Type.STRING,
            description:
              "Exact Japanese question text. Wrap ONLY the visually underlined span (from exact left end to exact right end of the underline bar, including all underlined Kanji + okurigana/kana) in <u>...</u> (NEVER use square brackets 【...】). Preserve ONLY furigana printed on the PDF using Kanji[furigana] syntax (e.g. 会議[かいぎ]). NEVER wrap non-underlined furigana words in <u>...</u>.",
          },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Exactly 4 choices without leading numbers. Preserve any printed furigana using Kanji[furigana].",
          },
          grammarPoint: { type: Type.STRING },
          starPrefix: { type: Type.STRING },
          starSuffix: { type: Type.STRING },
          starSlotIndex: { type: Type.INTEGER },
          passageGroupId: { type: Type.STRING },
          passageTitle: { type: Type.STRING },
          passageText: { type: Type.STRING },
        },
        required: ["type", "skill", "mondaiNumber", "points", "mondaiLabel", "prompt", "options", "grammarPoint"],
      },
    },
  },
  required: ["questions"],
};

export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        {
          error: "Chưa cấu hình GEMINI_API_KEY trên máy chủ (Vercel / .env.local).",
          code: "GEMINI_NOT_CONFIGURED",
        },
        { status: 503 }
      );
    }

    // 1. Verify Sensei/Admin authentication via Firebase Admin SDK
    if (isFirebaseAdminConfigured()) {
      const adminAuth = getAdminAuth();
      const adminDb = getAdminDb();
      if (!adminAuth || !adminDb) {
        return NextResponse.json({ error: "Firebase Admin unavailable." }, { status: 503 });
      }

      const authHeader = request.headers.get("authorization") || "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!token) {
        return NextResponse.json({ error: "Unauthorized: Missing authentication token." }, { status: 401 });
      }

      let uid: string;
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        uid = decoded.uid;
      } catch {
        return NextResponse.json({ error: "Unauthorized: Invalid or expired token." }, { status: 401 });
      }

      const userSnap = await adminDb.collection("users").doc(uid).get();
      const role = userSnap.exists ? (userSnap.data()?.role as string | undefined) : undefined;
      if (role !== "sensei" && role !== "admin") {
        return NextResponse.json(
          { error: "Forbidden: Chỉ Sensei hoặc Admin mới được sử dụng tính năng nhập đề PDF." },
          { status: 403 }
        );
      }
    }

    // 2. Parse multipart/form-data
    const formData = await request.formData();
    const file = formData.get("file");
    const importModeType = String(formData.get("mode") || "jlpt").trim(); // "jlpt" | "assignment"
    const isAssignmentMode = importModeType === "assignment";
    const levelHint = String(formData.get("level") || "").trim();
    const chunkLabel = String(formData.get("chunkLabel") || "").trim();
    const includeChoukai = String(formData.get("includeChoukai") || "false") === "true";

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Vui lòng chọn một tệp PDF hợp lệ." }, { status: 400 });
    }

    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ error: "Chỉ hỗ trợ định dạng tệp PDF (.pdf)." }, { status: 400 });
    }

    if (file.size === 0 || file.size > MAX_PDF_BYTES) {
      return NextResponse.json({ error: "Dung lượng tệp PDF phải nhỏ hơn 15MB." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const base64Pdf = Buffer.from(arrayBuffer).toString("base64");

    // 3. Dynamically discover active Gemini models for this API key
    const ai = new GoogleGenAI({ apiKey });
    const modelCandidates = await resolveActiveModels(ai);

    const baremTableText = formatBaremForPrompt(levelHint);

    const systemPrompt = [
      "You are an expert Japanese JLPT exam digitizer for a Japanese language center (Shinme).",
      "Extract ALL multiple-choice exam questions accurately from the attached JLPT PDF pages (may be scanned paper, 2-column layout, or digital print).",
      "",
      "CRITICAL EXTRACTION RULES (READ VERY CAREFULLY):",
      "1. Preserve Japanese text (Kanji, Hiragana, Katakana) faithfully without translating the Japanese question or choices.",
      "2. VISUAL UNDERLINE RULE (<u>...</u>) — EXTREMELY IMPORTANT:",
      "   - Inspect the ACTUAL horizontal underline bar drawn beneath characters on the PDF image.",
      "   - Wrap the ENTIRE underlined span from the EXACT start to the EXACT end of the underline bar in <u>...</u> (NEVER use 【...】 brackets) — including ALL underlined Kanji AND any underlined okurigana/hiragana/katakana (e.g., if the underline covers all of 困って, output <u>困って</u>, NOT <u>困</u>って; if it covers 申し込む, output <u>申し込む</u>).",
      "   - MANDATORY FOR 問題1 (Kanji Reading), 問題2 (Kanji Writing), AND 問題4 (Synonyms / Paraphrase): EVERY question in these Mondai ALWAYS has an underlined target word in JLPT! NEVER omit <u>...</u> on these questions. If the underline bar is faint on a scan, cross-check the 4 choices to identify the exact target span: e.g. in 問題2 (kanji-writing), if the sentence is 'この町で子どもをそだてたいと思っている。' and the 4 options are Kanji forms of そだて (育て, etc.), you MUST output 'この町で子どもを<u>そだて</u>たいと思っている。'. In 問題1 (kanji-reading), wrap the exact Kanji word whose reading is tested by the 4 hiragana choices.",
      "   - ONLY wrap text that physically has an underline bar beneath it (or is the tested target word in 問題1/2/4). NEVER wrap a word in <u>...</u> just because it has furigana printed above it!",
      "   - If a question has NO underline bar (e.g. fill-in-the-blank ＿＿＿ or grammar choice), do NOT use <u>...</u>.",
      "3. PRINTED FURIGANA PRESERVATION RULE (漢字[かんじ]):",
      "   - Whenever a Kanji anywhere in the sentence, options, or reading passage has small furigana printed directly above it on the PDF page, PRESERVE that printed furigana using bracket syntax: 漢字[かんじ] (attach [reading] immediately after the Kanji only, NOT after okurigana, e.g. 会議[かいぎ], 遅[おく]れて).",
      "   - If an underlined span ALSO has furigana printed above it (e.g. in 問題4/問題5 synonym questions), ALWAYS put [reading] INSIDE <u>...</u> immediately after the Kanji: <u>毎日[まいにち]</u>, <u>予算[よさん]</u>, <u>困[こま]って</u>. NEVER put [reading] outside </u> (WRONG: <u>毎日</u>[まいにち]).",
      "   - Example: If 会議 has furigana かいぎ above it (NOT underlined) and 困って has an underline bar under all 3 characters (NO furigana above it), output: 会議[かいぎ]に 遅[おく]れて <u>困って</u> います。",
      "   - NEVER invent furigana that is NOT printed on the PDF (especially NEVER add furigana to Kanji being tested for reading in 問題1!).",
      "4. For fill-in-the-blank questions, use '＿＿＿' for the blank.",
      "5. For ★ star-ordering questions (文の組み立て / ___ ___ ★ ___): set type='star', put text before the 4 slots in starPrefix, text after the 4 slots in starSuffix, set starSlotIndex (0..3, usually 2), and put the 4 fragments in options.",
      "6. For Reading Comprehension (読解 / Dokkai): set type='dokkai'. If multiple questions share the same passage, give them the exact same passageGroupId (e.g. 'dokkai-1') and include the full passageText (preserving any printed furigana as 漢字[かんじ]) and passageTitle. For Information Retrieval (情報検索 — poster/flyer/schedule table at the end of Reading, typically the last 2 questions such as Q37-Q38), extract the questions & 4 options accurately and set passageGroupId='info-retrieval' so Sensei can attach the poster image once for the whole group.",
      includeChoukai
        ? "7. Include Listening (聴解 / Choukai) questions with type='choukai' if present."
        : "7. SKIP Listening (聴解 / Choukai) sections if present.",
      "8. Every question MUST have exactly 4 choices in `options`. Strip leading choice numbers like '1 ', '1.', 'A.', '①'.",
      "9. If a page is ONLY a cover page, instructions page, or answer sheet with NO multiple-choice questions, return an empty `questions: []` array.",
      "10. Do NOT invent answers or explanations.",
      isAssignmentMode
        ? "11. ASSIGNMENT MODE: This is a homework practice quiz, NOT a full JLPT exam. Do NOT classify Mondai 1/Mondai 2 labels or skills. Set `mondaiLabel` to empty string '', `grammarPoint` to empty string '', `mondaiNumber` to 0, and `points` to 1 for EVERY question."
        : [
            "11. SCORING ASSIGNMENT RULES (RAW WEIGHT `points` PER QUESTION):",
            "   - Identify `detectedLevel` (N5–N1 or OTHER), `skill` (vocabulary, grammar, reading, listening), and `mondaiNumber` (1..14) for every question.",
            "   - Assign `points` strictly using `points_per_question` from the JLPT Barem table below:",
            baremTableText,
            "   - If the PDF is a short quiz / mini-test NOT following standard JLPT Mondai structure, assign default raw points: vocabulary/grammar = 1, short reading = 2, medium/long reading = 3, listening = 2.",
            "   - Do NOT round or rescale individual question points to force section totals to 60 or 120; the backend handles section normalization using (userRawScore / totalRawScore) * max_score.",
          ].join("\n"),
      levelHint ? `12. Exam level hint: JLPT ${levelHint}.` : "",
      chunkLabel ? `13. Current PDF slice: ${chunkLabel}.` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const filePart = {
      inlineData: {
        mimeType: "application/pdf",
        data: base64Pdf,
      },
    };

    type RawParsedPayload = {
      detectedLevel?: string;
      suggestedTitle?: string;
      suggestedTitleJa?: string;
      questions?: Array<{
        type?: string;
        skill?: string;
        mondaiNumber?: number;
        points?: number;
        mondaiLabel?: string;
        instruction?: string;
        prompt?: string;
        options?: string[];
        grammarPoint?: string;
        starPrefix?: string;
        starSuffix?: string;
        starSlotIndex?: number;
        passageGroupId?: string;
        passageTitle?: string;
        passageText?: string;
      }>;
    };

    let parsed: RawParsedPayload | null = null;
    const attemptLogs: string[] = [];
    let usedModel = modelCandidates[0] || "gemini-3.5-flash-lite";

    for (const candidateModel of modelCandidates) {
      try {
        const response = await ai.models.generateContent({
          model: candidateModel,
          contents: [
            {
              role: "user",
              parts: [
                filePart,
                {
                  text: "Hãy bóc tách toàn bộ câu hỏi trắc nghiệm JLPT có trong các trang PDF đính kèm theo đúng JSON schema.",
                },
              ],
            },
          ],
          config: {
            systemInstruction: systemPrompt,
            responseMimeType: "application/json",
            responseSchema: RESPONSE_SCHEMA,
            temperature: 0.1,
            maxOutputTokens: 65536,
          },
        });

        const rawText = response.text?.trim() || "";
        if (!rawText) {
          parsed = { questions: [] };
          usedModel = candidateModel;
          break;
        }

        // Strip accidental markdown fences if any model wraps JSON in ```json ... ```
        const cleanedJson = rawText
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/i, "")
          .trim();

        try {
          parsed = JSON.parse(cleanedJson) as RawParsedPayload;
          usedModel = candidateModel;
          break;
        } catch (parseErr) {
          const finishReason = response.candidates?.[0]?.finishReason || "UNKNOWN";
          const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
          attemptLogs.push(`${candidateModel}: JSON parse error (${finishReason}) - ${parseMsg.slice(0, 80)}`);
          console.warn(
            `[api/tests/import-pdf] ${candidateModel} returned invalid/truncated JSON (finishReason=${finishReason}, len=${rawText.length})`
          );
          await new Promise((r) => setTimeout(r, 500));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        attemptLogs.push(`${candidateModel}: ${msg.slice(0, 120)}`);
        console.warn(`[api/tests/import-pdf] ${candidateModel} failed:`, msg.slice(0, 200));

        // Brief pause before trying next discovered model
        await new Promise((r) => setTimeout(r, 800));
      }
    }

    if (!parsed) {
      const summary = attemptLogs.join(" | ");
      const isOverloaded =
        summary.includes("503") || summary.includes("UNAVAILABLE") || summary.includes("high demand");
      return NextResponse.json(
        {
          error: isOverloaded
            ? `Toàn bộ các model Gemini đang bận (503). Đã thử: ${modelCandidates.join(", ")}. Vui lòng thử lại sau ít phút.`
            : `Không thể bóc đề qua Gemini (${modelCandidates.join(", ")}): ${summary}`,
        },
        { status: isOverloaded ? 503 : 502 }
      );
    }

    console.info(`[api/tests/import-pdf] Parsed ${chunkLabel || "PDF"} with ${usedModel}`);

    const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
    const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const validTypes: MondaiType[] = ["standard", "star", "dokkai", "choukai"];

    const resolvedLevel =
      parsed.detectedLevel && parsed.detectedLevel !== "OTHER"
        ? parsed.detectedLevel
        : levelHint;

    const normalizedQuestions: TestQuestion[] = rawQuestions.map((q, idx) => {
      const qType: MondaiType = validTypes.includes(q.type as MondaiType)
        ? (q.type as MondaiType)
        : "standard";

      const opts = Array.isArray(q.options)
        ? q.options.map((o) => normalizeUnderlinedFurigana(String(o || "").trim()))
        : [];
      while (opts.length < 4) opts.push("");
      const fixedOptions: [string, string, string, string] = [
        opts[0] || "",
        opts[1] || "",
        opts[2] || "",
        opts[3] || "",
      ];

      const points = isAssignmentMode
        ? 1
        : resolveQuestionPoints({
            level: resolvedLevel,
            skill: q.skill,
            mondaiNumber: q.mondaiNumber,
            qType,
            passageText: q.passageText,
            aiPoints: q.points,
          });

      const section: ExamSectionId | undefined = isAssignmentMode
        ? undefined
        : qType === "choukai" || q.skill === "listening"
          ? "choukai"
          : qType === "dokkai" || qType === "star" || q.skill === "grammar" || q.skill === "reading"
            ? "bunpou_dokkai"
            : "goi";

      const base: TestQuestion = {
        id: `q-pdf-${batchId}-${idx + 1}`,
        type: qType,
        ...(section ? { section } : {}),
        mondaiLabel: isAssignmentMode ? "" : (q.mondaiLabel || `問題${idx + 1}`).trim(),
        points,
        instruction: normalizeUnderlinedFurigana((q.instruction || "").trim()),
        prompt: normalizeUnderlinedFurigana((q.prompt || "").trim()),
        options: fixedOptions,
        correctIndex: -1,
        explanation: "",
        grammarPoint: isAssignmentMode
          ? ""
          : (q.grammarPoint || (resolvedLevel ? `JLPT ${resolvedLevel}` : "JLPT")).trim(),
      };

      if (qType === "star") {
        base.starPrefix = normalizeUnderlinedFurigana((q.starPrefix || "").trim());
        base.starSuffix = normalizeUnderlinedFurigana((q.starSuffix || "").trim());
        const slotIdx =
          typeof q.starSlotIndex === "number" && q.starSlotIndex >= 0 && q.starSlotIndex <= 3
            ? q.starSlotIndex
            : 2;
        base.starSlotIndex = slotIdx;
      }

      if (qType === "dokkai") {
        base.passageGroupId = (q.passageGroupId || `dokkai-${batchId}-${idx + 1}`).trim();
        base.passageTitle = normalizeUnderlinedFurigana((q.passageTitle || "読解 (Bài đọc hiểu)").trim());
        base.passageText = normalizeUnderlinedFurigana((q.passageText || "").trim());
      }

      if (qType === "choukai") {
        base.audioTitle = "Choukai Audio (Sensei đính kèm sau)";
        base.audioPlayLimit = 2;
      }

      return base;
    });

    return NextResponse.json({
      suggestedTitle: parsed.suggestedTitle?.trim() || "",
      suggestedTitleJa: parsed.suggestedTitleJa?.trim() || "",
      questions: normalizedQuestions,
      count: normalizedQuestions.length,
      usedModel,
    });
  } catch (err) {
    console.error("[api/tests/import-pdf] Error:", err);
    const message = err instanceof Error ? err.message : "Unexpected server error while reading PDF.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

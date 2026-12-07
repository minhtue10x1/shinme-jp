/**
 * Furigana parser for Shinme.
 *
 * Syntax
 *   日本語[にほんご]で未来[みらい]をひらく
 *     → the reading in brackets attaches to the run of kanji immediately before it.
 *   ｜お茶[おちゃ]  or  |お茶[おちゃ]
 *     → an explicit pipe marks where the base starts, for bases that mix kana/kanji.
 *
 * Full-width brackets ［］ are accepted as well. Text with brackets but no
 * preceding kanji (e.g. "[note]") is kept verbatim.
 */

export type FuriganaLeafSegment =
  | { type: "text"; text: string }
  | { type: "ruby"; base: string; reading: string };

export type FuriganaSegment =
  | FuriganaLeafSegment
  | { type: "underline"; children: FuriganaLeafSegment[] };

const KANJI = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF々〆ヶ]/;
const PIPES = ["|", "｜"];
const BRACKETS: Record<string, string> = { "[": "]", "［": "］" };

/**
 * Normalizes accidental out-of-tag furigana around underlined words:
 *   `<u>毎日</u>[まいにち]`   -> `<u>毎日[まいにち]</u>`
 *   `<u>申し込む</u>[もうしこむ]` -> `<u>|申し込む[もうしこむ]</u>`
 *   `【毎日】[まいにち]`     -> `<u>毎日[まいにち]</u>`
 */
export function normalizeUnderlinedFurigana(input: string): string {
  if (!input) return input;
  let out = input;

  if (out.includes("</u>")) {
    out = out
      .replace(
        /<u>([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF々〆ヶ]+)<\/u>[\[［]([^\]］]+)[\]］]/g,
        "<u>$1[$2]</u>"
      )
      .replace(
        /<u>([^<\[]*[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF々〆ヶ][^<\[]*)<\/u>[\[［]([^\]］]+)[\]］]/g,
        "<u>|$1[$2]</u>"
      );
  }

  if (out.includes("】")) {
    out = out
      .replace(
        /【([\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF々〆ヶ]+)】[\[［]([^\]］]+)[\]］]/g,
        "<u>$1[$2]</u>"
      )
      .replace(
        /【([^】\[]*[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF々〆ヶ][^】\[]*)】[\[［]([^\]］]+)[\]］]/g,
        "<u>|$1[$2]</u>"
      );
  }

  return out;
}

function parseLeafFurigana(input: string): FuriganaLeafSegment[] {
  const segments: FuriganaLeafSegment[] = [];
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer) segments.push({ type: "text", text: buffer });
    buffer = "";
  };

  while (i < input.length) {
    const ch = input[i];
    const closeChar = BRACKETS[ch];

    if (!closeChar) {
      buffer += ch;
      i += 1;
      continue;
    }

    const close = input.indexOf(closeChar, i + 1);
    if (close === -1) {
      buffer += input.slice(i);
      break;
    }

    const reading = input.slice(i + 1, close).trim();
    let base = "";
    const pipeAt = Math.max(...PIPES.map((p) => buffer.lastIndexOf(p)));

    if (pipeAt !== -1) {
      base = buffer.slice(pipeAt + 1);
      buffer = buffer.slice(0, pipeAt);
    } else {
      let j = buffer.length;
      while (j > 0 && KANJI.test(buffer[j - 1])) j -= 1;
      base = buffer.slice(j);
      buffer = buffer.slice(0, j);
    }

    if (!base || !reading) {
      // Not a furigana annotation: keep the original characters.
      buffer += base + input.slice(i, close + 1);
    } else {
      flush();
      segments.push({ type: "ruby", base, reading });
    }
    i = close + 1;
  }

  flush();
  return segments;
}

const UNDERLINE_TOKEN = /<u>([\s\S]*?)<\/u>|【([^【】]+)】/g;

export function parseFurigana(rawInput: string): FuriganaSegment[] {
  const input = normalizeUnderlinedFurigana(rawInput);
  if (!input.includes("<u>") && !input.includes("【")) {
    return parseLeafFurigana(input);
  }

  const segments: FuriganaSegment[] = [];
  let lastIndex = 0;
  UNDERLINE_TOKEN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = UNDERLINE_TOKEN.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push(...parseLeafFurigana(input.slice(lastIndex, match.index)));
    }
    const inner = match[1] ?? match[2] ?? "";
    if (inner) {
      segments.push({
        type: "underline",
        children: parseLeafFurigana(inner),
      });
    }
    lastIndex = UNDERLINE_TOKEN.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push(...parseLeafFurigana(input.slice(lastIndex)));
  }

  return segments;
}

/** Plain text without readings or underline markup, e.g. for aria-labels or search. */
export function stripFurigana(input: string): string {
  return parseFurigana(input)
    .map((s) => {
      if (s.type === "underline") {
        return s.children.map((c) => (c.type === "ruby" ? c.base : c.text)).join("");
      }
      return s.type === "ruby" ? s.base : s.text;
    })
    .join("");
}


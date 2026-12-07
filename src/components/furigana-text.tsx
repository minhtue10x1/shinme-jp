import { parseFurigana, type FuriganaLeafSegment } from "@/lib/furigana";
import { cn } from "@/lib/utils";

type FuriganaTextProps = {
  /** Source string using bracket syntax, e.g. `日本語[にほんご]で<u>未来[みらい]</u>をひらく`. */
  text: string;
  /** Hide readings while keeping the base text (e.g. a "hide furigana" practice toggle). */
  showFurigana?: boolean;
  className?: string;
  /** Classes applied to every `<rt>` element. */
  rtClassName?: string;
  as?: "span" | "p" | "div" | "h1" | "h2" | "h3" | "strong";
  /**
   * Language of the whole string. Defaults to `ja`; pass `vi` for Vietnamese
   * sentences that embed Japanese words — each `<ruby>` keeps `lang="ja"`.
   */
  lang?: string;
};

function renderLeaf(
  seg: FuriganaLeafSegment,
  key: number | string,
  showFurigana: boolean,
  rtClassName?: string,
) {
  if (seg.type === "text") {
    return <span key={key}>{seg.text}</span>;
  }
  if (showFurigana) {
    return (
      <ruby key={key} lang="ja">
        {seg.base}
        <rp>(</rp>
        <rt className={rtClassName}>{seg.reading}</rt>
        <rp>)</rp>
      </ruby>
    );
  }
  return (
    <span key={key} lang="ja">
      {seg.base}
    </span>
  );
}

/**
 * Renders Japanese text with furigana as semantic `<ruby>` markup and authentic
 * JLPT underlines (`<u>...</u>` or legacy `【...】`, rendered without brackets).
 * Pure and hook-free, so it works in Server and Client Components alike.
 */
export function FuriganaText({
  text,
  showFurigana = true,
  className,
  rtClassName,
  as: Tag = "span",
  lang = "ja",
}: FuriganaTextProps) {
  const segments = parseFurigana(text);

  return (
    <Tag lang={lang} className={cn(lang === "ja" && "font-jp", className)}>
      {segments.map((seg, i) =>
        seg.type === "underline" ? (
          <u
            key={i}
            className="decoration-current decoration-[1.5px] underline-offset-[5px] [text-decoration-skip-ink:none]"
          >
            {seg.children.map((child, j) =>
              renderLeaf(child, `${i}-${j}`, showFurigana, rtClassName),
            )}
          </u>
        ) : (
          renderLeaf(seg, i, showFurigana, rtClassName)
        ),
      )}
    </Tag>
  );
}

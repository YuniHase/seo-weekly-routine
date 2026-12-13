/**
 * 週次レポート: 検索とページの食い違い（ブランド名・商品名）。
 * 検出の考え方は src/analyze/entityGaps.ts を参照。候補を出すだけで、下書きは作らない。
 */
import type { EntityGap } from "../analyze/entityGaps.ts";

const pct = (n: number) => `${Math.round(n * 100)}%`;
const name = (g: EntityGap) => (g.forms.length > 1 ? `${g.token}（${g.forms.join("・")}）` : g.token);
const landing = (g: EntityGap) => g.landing.map((l) => `\`${l.path}\`(${pct(l.share)})`).join(" ");
const queries = (g: EntityGap) => g.topQueries.map((q) => `${q.query}(${q.impressions})`).join(" / ");

export function entityGapSection(gaps: EntityGap[], minImpressions: number): string {
  const none = gaps.filter((g) => !g.dedicated);
  const misplaced = gaps.filter((g) => g.dedicated);
  return [
    "## 🧭 検索とページの食い違い（ブランド名・商品名）",
    "> 新規記事のルール（N1）は、検索がトップやカテゴリに着地したときしか候補を出さない。このサイトではどの検索も",
    "> どこかの記事に着地するので、内容の合わない記事に着地していても見落とす。ここでは、ブランド名・商品名を含む",
    `> 検索（28日の表示${minImpressions}以上）で、いちばん多く着地している記事のタイトルにその名前が無いものを出す。`,
    "> **下書きは自動で作らない。** 商品の記事は本人が使った体験が要るため。",
    "",
    ...(gaps.length === 0
      ? ["_該当なし_", ""]
      : [
          ...(none.length
            ? [
                "### 専用の記事が無い → 新規記事の候補",
                "| 名前 | 表示 | クリック | CTR | 主な着地 | 多い検索 | 状態 |",
                "|---|---|---|---|---|---|---|",
                ...none.map(
                  (g) =>
                    `| **${name(g)}** | ${g.impressions} | ${g.clicks} | ${g.impressions ? ((g.clicks / g.impressions) * 100).toFixed(1) : "0.0"}% | ${landing(g)} | ${queries(g)} | ${g.draft ? `下書き${g.draft.id}で準備中` : "未着手"} |`,
                ),
                "",
              ]
            : []),
          ...(misplaced.length
            ? [
                "### 専用の記事はあるのに、検索が別の記事に着地 → 既存記事の強化・内部リンクの候補",
                "| 名前 | 表示 | クリック | 専用記事 | 主な着地 | 多い検索 |",
                "|---|---|---|---|---|---|",
                ...misplaced.map((g) => `| **${name(g)}** | ${g.impressions} | ${g.clicks} | \`${g.dedicated!.path}\` | ${landing(g)} | ${queries(g)} |`),
                "",
              ]
            : []),
        ]),
  ].join("\n");
}

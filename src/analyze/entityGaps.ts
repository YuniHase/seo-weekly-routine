/**
 * 検索とページの食い違い（ブランド名・商品名）。
 *
 * 新規記事のルール N1 は「検索がトップやカテゴリに着地している」ときしか候補を出さない。
 * このサイトではどの検索もどこかの記事に着地するので、内容の合わない記事に着地していても
 * 「受け皿あり」と判定され、N1 は実質発火しない。実例（2026-09-10〜12-09）: 「ワークマン」を含む
 * 検索は157種類・表示1,566・クリック11で、96%が「着てはいけない人」の記事に着地していた。
 *
 * そこで、検索語に含まれるブランド名・商品名ごとに表示をまとめ、いちばん多く着地している記事の
 * タイトルにその名前が無いものを出す。結果は2種類:
 *   - 専用記事が無い → 新規記事の候補
 *   - 専用記事はあるのに別の記事に着地 → 既存記事の強化・内部リンクの候補（例: バクネ）
 *
 * 名前として扱うのは、「リカバリーウェア」などの一般語を除いた残りのカタカナ・英字の連なりだけ。
 * 「暑い」のような普通の語まで比べると、タイトルが「暑がり」の記事を取り違えと判定してしまう。
 *
 * 候補は週次レポートに出すだけで、自動では下書きを作らない。商品の記事は本人が使った体験が
 * 要り、生成すると体験を創作することになる（CLAUDE.md）。
 */
import { aggregateByUrl } from "./aggregate.ts";
import type { GscRow, WpSnapshot } from "./types.ts";

export interface EntityGap {
  /** ブランド名・商品名（表記ゆれをまとめたものは代表の名前） */
  token: string;
  /** この名前として数えた表記（小文字） */
  forms: string[];
  impressions: number;
  clicks: number;
  /** 着地している記事と、その表示の割合（多い順） */
  landing: Array<{ path: string; share: number }>;
  topQueries: Array<{ query: string; impressions: number; position: number }>;
  /** タイトルかスラッグにその名前を含む公開記事（あれば「取り違え」） */
  dedicated: { path: string; title: string } | null;
  /** タイトルにその名前を含む下書き（準備中） */
  draft: { id: number; title: string } | null;
}

/** 名前を取り出す前に消す一般語（表記ゆれを含む） */
const STRIP = /リカバリーウェア|リカバリーウエア|リカバリウェア|リカバリー|リカバリ|ウェア|ウエア|recovery|wear/g;
/** カタカナ・英字でも、ブランド名・商品名ではない語 */
const GENERIC = new Set([
  "レディース", "メンズ", "サイズ", "セット", "セットアップ", "パンツ", "インナー", "エアコン", "ブランド",
  "ランキング", "タイミング", "デメリット", "メリット", "コスパ", "レビュー", "アマゾン", "amazon",
  "おすすめ", "ネット", "ショップ", "ストア", "スポーツ", "マッサージ", "ストレッチ",
]);

/**
 * 同じ名前の表記ゆれ（カタカナと英字）。新しい名前の発見は自動のままで、ここはサイトが既に扱う名前の
 * 書き分けだけを束ねる。束ねないと、/bakune-review のタイトルが「BAKUNEは…」に変わった時点で
 * 「バクネ」の専用記事が見つからなくなり、「サイズ選び…バクネ実例で解説」を専用記事と取り違えた。
 * 「パジャマ」は実際の検索が「バクネ パジャマ 寿命」などで、BAKUNE の Pajamas シリーズを指している。
 */
const ALIASES: Array<{ label: string; forms: string[] }> = [
  { label: "BAKUNE", forms: ["bakune", "バクネ"] },
  { label: "VENEX", forms: ["venex", "ベネクス"] },
  { label: "TENTIAL", forms: ["tential", "テンシャル"] },
  { label: "SIXPAD", forms: ["sixpad", "シックスパッド"] },
  { label: "ワークマン", forms: ["ワークマン", "workman"] },
  { label: "パジャマ", forms: ["パジャマ", "pajamas", "pajama"] },
];
const labelOf = new Map(ALIASES.flatMap((a) => a.forms.map((f) => [f, a] as const)));

/** 検索語からブランド名・商品名の候補を取り出す */
export function entityTokens(query: string): string[] {
  const q = query.toLowerCase().replace(STRIP, " ");
  const found = q.match(/[ァ-ヶー]{3,}|[a-z][a-z0-9]{2,}/g) ?? [];
  return [...new Set(found.filter((t) => !GENERIC.has(t) && !/^ー+$/.test(t)))];
}

const pathOf = (u: string) => {
  try {
    return new URL(u).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return u;
  }
};

export function findEntityGaps(rows: GscRow[], pageRows: GscRow[] | undefined, wp: WpSnapshot, minImpressions: number): EntityGap[] {
  // aggregateByUrl は見出しアンカー付きURLの重複を（URL, クエリ）ごとの最大値で畳む。
  // 足し合わせると同じ表示を何度も数えてしまう（実測で約2.5倍）
  const byUrl = aggregateByUrl(rows, pageRows);
  type Acc = { forms: string[]; imp: number; clk: number; pages: Map<string, number>; queries: EntityGap["topQueries"] };
  const acc = new Map<string, Acc>();
  for (const [url, a] of byUrl) {
    const path = pathOf(url);
    for (const q of a.queries) {
      // 表記ゆれは代表の名前に寄せ、1つの検索を同じ名前で2回数えない
      const names = new Set(entityTokens(q.query).map((t) => labelOf.get(t)?.label ?? t));
      for (const t of names) {
        const cur: Acc = acc.get(t) ?? { forms: ALIASES.find((x) => x.label === t)?.forms ?? [t], imp: 0, clk: 0, pages: new Map(), queries: [] };
        cur.imp += q.impressions;
        cur.clk += q.clicks;
        cur.pages.set(path, (cur.pages.get(path) ?? 0) + q.impressions);
        cur.queries.push({ query: q.query, impressions: q.impressions, position: q.position });
        acc.set(t, cur);
      }
    }
  }

  const titleOf = new Map(wp.publish.map((p) => [pathOf(p.link), p.title]));
  const gaps: EntityGap[] = [];
  for (const [token, v] of acc) {
    if (v.imp < minImpressions) continue;
    const has = (text: string) => v.forms.some((f) => text.toLowerCase().includes(f));
    const landing = [...v.pages.entries()].sort((a, b) => b[1] - a[1]).map(([path, n]) => ({ path, share: n / v.imp }));
    // いちばん多く着地している記事がその名前を扱っているなら、食い違いではない
    if (has(titleOf.get(landing[0].path) ?? "")) continue;
    // 名前を含む記事が複数あるときは、タイトルの前のほうで名前を出している記事を専用記事とみなす
    // （「サイズ選び…バクネ実例で解説」より「BAKUNEは効果なしと…」）。同じならスラッグが名前で始まる短いもの
    const rank = (p: { title: string; slug: string }) => {
      const ats = v.forms.map((f) => p.title.toLowerCase().indexOf(f)).filter((i) => i >= 0);
      return [ats.length ? Math.min(...ats) : 999, v.forms.some((f) => p.slug.toLowerCase().startsWith(f)) ? 0 : 1, p.slug.length];
    };
    const dedicatedPost = wp.publish
      .filter((p) => has(p.title) || has(p.slug))
      .sort((a, b) => {
        const [x, y] = [rank(a), rank(b)];
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
      })[0];
    const draftPost = wp.draft.find((p) => has(p.title));
    gaps.push({
      token,
      forms: v.forms,
      impressions: v.imp,
      clicks: v.clk,
      landing: landing.slice(0, 3),
      topQueries: v.queries.sort((a, b) => b.impressions - a.impressions).slice(0, 3),
      dedicated: dedicatedPost ? { path: pathOf(dedicatedPost.link), title: dedicatedPost.title } : null,
      draft: draftPost ? { id: draftPost.id, title: draftPost.title } : null,
    });
  }
  return gaps.sort((a, b) => b.impressions - a.impressions);
}

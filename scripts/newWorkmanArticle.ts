/**
 * 新規記事「ワークマンのリカバリーウェア」の下書きを作る。本人が着て、空欄を埋める前提の骨組み。
 *
 * 週次の新規ルール（N1）は、検索がトップやカテゴリに着地したときしか候補を出さないので、
 * 内容の合わない記事に着地している検索を見つけられない。ワークマンはその典型だった
 * （2026-09-10〜12-09: 157種類の検索で表示1,566・クリック11。96%が /recoverywear-suitable
 * 「着てはいけない人」に着地し、「ワークマン リカバリーウェア」は順位3.4なのにクリック4）。
 *
 * 見出しは実際の検索語から決めた: 語なし（何なのか・どうなのか）が8割、ほかに
 * メディヒール・効果/効果ない・評判/口コミ・パジャマ・乾燥機・冬/寒い・一般医療機器・レディース・かゆい。
 * BAKUNE・VENEX との違いの節は、/recommendation で既に書いている位置づけ
 * （まず安く試したい → ワークマン）に揃え、比較・レビュー記事へつなぐ。
 *
 * 商品の事実と着た感想はこちらで書かない（CLAUDE.md: 事実・スペックを創作しない）。
 *   【体験を記入: …】 本人の体験で埋める
 *   【要確認: …】     商品・タグ・公式サイトで確かめて埋める（分からなければ行ごと消す）
 *   【写真: …】       本人が撮影した写真だけ
 *
 *   npx tsx scripts/newWorkmanArticle.ts         # 生成して検証のみ
 *   npx tsx scripts/newWorkmanArticle.ts --post  # 新規下書きとして投稿
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { createDraft } from "../src/fetch/wp.ts";
import { buildProposalComment, today } from "../src/history/proposalMeta.ts";
import { CONFIG } from "../src/config.ts";

const POST = process.argv.includes("--post");

const TITLES = [
  "ワークマンのリカバリーウェアを着てみた本音｜効果・口コミ・BAKUNEとの違い",
  "ワークマンのリカバリーウェアは効果ある？実際に着て分かった良い点・気になる点",
  "ワークマン「メディヒール」本音レビュー｜安く試したい人に合う？合わない？（商品名は実物で確認してから）",
];

const MEMO = `<!-- 書き方メモ（コメントなので記事には表示されません）:
・【体験を記入】はご自身の体験で埋める。【要確認】は商品・タグ・公式サイトで確かめて埋める（分からなければその行ごと消す）。【写真】は本人が撮影したものだけ。
・価格は書かない（「最新価格は公式サイトでご確認ください」のまま）。
・効果は言い切らない（「〜と感じた」まで）。一般医療機器の表記が確認できない場合、血行促進・疲労回復などの効能は書かない。
・公開後: /recoverywear-suitable と /recommendation からこの記事へのリンクを足す。Search Console でインデックス登録をリクエストする。
-->`;

const p = (s: string) => `<!-- wp:paragraph -->\n<p>${s}</p>\n<!-- /wp:paragraph -->`;
const h2 = (s: string) => `<!-- wp:heading -->\n<h2 class="wp-block-heading">${s}</h2>\n<!-- /wp:heading -->`;
const h3 = (s: string) => `<!-- wp:heading {"level":3} -->\n<h3 class="wp-block-heading">${s}</h3>\n<!-- /wp:heading -->`;
const ul = (items: string[]) =>
  `<!-- wp:list -->\n<ul class="wp-block-list">${items.map((i) => `<!-- wp:list-item -->\n<li>${i}</li>\n<!-- /wp:list-item -->`).join("")}</ul>\n<!-- /wp:list -->`;
const table = (rows: string[][]) =>
  `<!-- wp:table -->\n<figure class="wp-block-table"><table><thead><tr>${rows[0].map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows
    .slice(1)
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></figure>\n<!-- /wp:table -->`;
const mark = (s: string) => `<strong><span class="marker-under-blue">${s}</span></strong>`;

// {{link:/path}} は公開記事の今のタイトルで、{{link:/path|表示}} は指定の表示でリンクにする
const BODY = [
  p("「ワークマンにもリカバリーウェアがあるって聞いたけど、実際どうなの？」「手に取りやすいぶん、ちゃんと違いを感じられるの？」"),
  p("BAKUNEやVENEXと比べて気軽に試せるワークマンのリカバリーウェア。気になってはいるけれど、買って後悔しないか迷っている方も多いと思います。"),
  p(`この記事では、私が実際にワークマンのリカバリーウェアを着て感じたことを、${mark("良かった点も気になった点も正直に")}まとめます。BAKUNE・VENEXとの違いや、どんな人に向いているかもあわせて紹介します。`),
  ul([
    "<strong>【検証条件】</strong><br>着た商品：【要確認: 商品名・シリーズ名（パッケージやタグの表記どおり）】<br>サイズ：【体験を記入: 普段のサイズと、選んだサイズ】<br>着用期間：【体験を記入: 約○週間】<br>着用シーン：【体験を記入: 就寝時・部屋着など】<br>環境：【体験を記入: 季節・室温】<br>購入方法：【体験を記入: 店舗か公式オンラインストアか・自分で購入したか】",
  ]),

  h2("【結論】ワークマンのリカバリーウェアはこんな人に合う"),
  p("【体験を記入: 着てみた結論を2〜3文で。合うと感じた人・合わないと感じた人】"),
  p("【写真: 本人が撮影した、着ているところか商品全体の写真】"),

  h2("ワークマンのリカバリーウェアとは？"),
  p("【要確認: シリーズ名とどんな商品か。検索では「メディヒール」という名前と一緒に調べられています】"),
  ul([
    "種類：【要確認: 上下・パジャマ・インナー・レディースなどの展開】",
    "素材：【要確認: タグの表記】",
    "一般医療機器かどうか：【要確認: パッケージや公式サイトの表記。表記が確認できなければこの行を消す】",
    "価格：最新価格は公式サイトでご確認ください",
  ]),

  h2("実際に着てみた感想"),
  h3("着心地・肌ざわり"),
  p("【体験を記入: 生地の厚さ、肌ざわり、締めつけの有無】"),
  p("【写真: 本人が撮影した生地のアップ】"),
  h3("寝ているとき"),
  p("【体験を記入: 寝返りのしやすさ、暑さ・寒さ】"),
  h3("翌朝の感覚"),
  p("【体験を記入: 感じたことをそのまま。「疲れが取れた」と言い切らず「〜と感じた」の書き方で】"),

  h2("気になった点・合わないと感じた人"),
  p("【体験を記入: 気になった点を正直に。検索では「かゆい」「効果ない」も調べられているので、肌ざわりや期待との差について書けるとよい】"),

  h2("洗濯・乾燥機は使える？"),
  p("洗濯方法は、商品についている洗濯表示タグが基準になります。"),
  p("【要確認: 洗濯表示タグの内容（洗濯機・乾燥機・アイロンの可否）】"),
  p("リカバリーウェア全般の洗い方や、乾燥機を使うときの注意点は、{{link:/howtowash-recoverywear}}でまとめています。"),

  h2("冬に使える？寒い日の着方"),
  p("【体験を記入: 冬に着てみて寒くなかったか、重ね着をしたか】"),
  p("冬の選び方や重ね着のコツは、{{link:/recoverywear-winter}}で詳しく解説しています。"),

  h2("BAKUNE・VENEXとの違いは？どれを選ぶ？"),
  p("迷ったときの目安は、次のように考えると選びやすくなります。"),
  ul([
    "慢性的な疲れ・朝スッキリしない → BAKUNE",
    "夏も冬も年中使いたい・暑がり → VENEX",
    "まず安く試したい → ワークマン",
  ]),
  table([
    ["", "ワークマン", "BAKUNE", "VENEX"],
    ["着心地", "【体験を記入】", "【要確認: レビュー記事と同じ内容で】", "【要確認: レビュー記事と同じ内容で】"],
    ["生地の厚さ", "【体験を記入】", "【要確認: レビュー記事と同じ内容で】", "【要確認: レビュー記事と同じ内容で】"],
    ["向いている人", "まず安く試したい人", "慢性的な疲れ・朝スッキリしない人", "年中使いたい・暑がりの人"],
    ["価格", "公式サイトでご確認ください", "公式サイトでご確認ください", "公式サイトでご確認ください"],
  ]),
  p(`ワークマンで試してみて「もう少し本格的に選びたい」と感じたら、${mark("BAKUNEとVENEXの違いを先に知っておくと選びやすくなります。")}`),
  p("比較・レビューを見る↓<br>&#x25b6;{{link:/bakune-or-venex|BAKUNEとVENEXの違いとどっちがおすすめか}}<br>&#x25b6;{{link:/bakune-review|BAKUNE（バクネ）の正直レビュー}}<br>&#x25b6;{{link:/venex-review|VENEX（ベネクス）の口コミを検証}}"),

  h2("ワークマンのリカバリーウェアでよくある質問"),
  h3("ワークマンのリカバリーウェアは効果がない？"),
  p("【体験を記入: 自分が感じたこと】リカバリーウェアに「効果がない」と感じやすい人の特徴は、{{link:/recoverywear-suitable}}でまとめています。"),
  h3("パジャマとして使える？"),
  p("【体験を記入: 寝るときに着てみてどうだったか】"),
  h3("レディースはある？"),
  p("【要確認: レディースの展開。確認できなければこの質問ごと消す】"),
  h3("どれくらい持つ？買い替えの目安は？"),
  p("【体験を記入: 何回くらい洗ってどうだったか（分かる範囲で）】リカバリーウェア全般の寿命の目安は、{{link:/recoverywear_lifespan}}で解説しています。"),

  h2("まとめ：ワークマンのリカバリーウェアは「まず試したい人」の入り口に"),
  p("【体験を記入: 結論をもう一度。どんな人におすすめか、次にどう選ぶとよいか】"),
].join("\n\n");

// リンク先は公開記事として実在するものだけ。表示を省いたときは今のタイトルを使う
const posts = (await (await fetch(`${CONFIG.wp.baseUrl}/wp-json/wp/v2/posts?per_page=100&status=publish&_fields=link,title`)).json()) as Array<{
  link: string;
  title: { rendered: string };
}>;
const byPath = new Map(posts.map((x) => [new URL(x.link).pathname.replace(/\/+$/, ""), x]));
const links: string[] = [];
const body = BODY.replace(/\{\{link:([^|}]+)(?:\|([^}]+))?\}\}/g, (_, path: string, label?: string) => {
  const post = byPath.get(path);
  if (!post) throw new Error(`リンク先 ${path} が公開記事にありません`);
  links.push(path);
  return `<a href="${post.link}">${label ?? post.title.rendered}</a>`;
});

const html = [
  buildProposalComment({
    runDate: today(),
    typeLabel: "新規",
    queries: ["ワークマン リカバリーウェア", "ワークマン メディヒール", "ワークマン リカバリーウェア 効果", "ワークマン リカバリーウェア 評判", "ワークマン リカバリーウェア パジャマ"],
    metrics: { impressions: 1566 },
  }),
  `<!-- タイトル案:\n${TITLES.map((t, i) => `  ${i + 1}. ${t}`).join("\n")}\n-->`,
  MEMO,
  body,
].join("\n");

// 検証
const text = body.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "");
const prices = text.match(/[0-9０-９,，]+\s*円|[0-9０-９一二三四五六七八九十.]+\s*万[数0-9]*千?円|[数一二三四五六七八九十]+千円/g) ?? [];
const claims = text.replace(/【[^】]*】/g, "").match(/治る|治療|必ず痩せ|効きます|改善します|完治|疲れが取れます|血行が良くなります|疲労回復します/g) ?? [];
const blocks = ["paragraph", "heading", "list", "list-item", "table"].map((b) => {
  // 名前の直後は必ず空白（wp:list と wp:list-item を取り違えない）
  const open = (body.match(new RegExp(`<!-- wp:${b} `, "g")) ?? []).length;
  const close = (body.match(new RegExp(`<!-- /wp:${b} -->`, "g")) ?? []).length;
  return { b, ok: open === close, open, close };
});
const count = (re: RegExp) => (body.match(re) ?? []).length;
console.log(`見出し: h2 ${count(/<h2/g)}本 / h3 ${count(/<h3/g)}本`);
console.log(`記入欄: 体験を記入 ${count(/【体験を記入/g)} / 要確認 ${count(/【要確認/g)} / 写真 ${count(/【写真/g)}`);
console.log(`内部リンク: ${links.length}本（すべて公開記事に実在） ${[...new Set(links)].join(" ")}`);
console.log(`価格金額: ${JSON.stringify(prices)}`);
console.log(`断定的効能表現（記入欄を除く本文）: ${JSON.stringify(claims)}`);
console.log(`ショートコード: ${JSON.stringify(body.match(/\[affi[^\]]*\]/g) ?? [])}（入れていない。商品が決まってから）`);
console.log(`ブロックの開閉: ${blocks.every((x) => x.ok) ? "✅ すべて対応" : JSON.stringify(blocks.filter((x) => !x.ok))}`);

if (prices.length || claims.length || !blocks.every((x) => x.ok)) process.exit(1);
writeFileSync("workman-draft.html", html);
console.log("\nworkman-draft.html に保存しました。");

if (!POST) {
  console.log("※ 投稿はしていません。--post を付けると新規下書きとして投稿します。");
  process.exit(0);
}
const created = await createDraft({ title: "【AI提案/新規】ワークマンのリカバリーウェア（タイトルは冒頭の案から選定）", contentHtml: html });
console.log(`\n新規下書きとして投稿しました: id=${created.id}`);
console.log(created.editLink ?? "");

/**
 * エントリポイント（1回実行して終了する設計）。
 * GitHub Actions（.github/workflows/weekly.yml）が週1回 `npm start` で叩く。アプリ内cronは持たない。
 *
 * パイプライン（§0）:
 *   1. GSC取得（直近28日 + 前期比較）
 *   2. GA4取得（補助）
 *   3. WP記事取得（publish/draft/trash）→ 候補抽出（リライト / 新規）＋ 重複・却下スキップ
 *   4. スコア上位から MAX_DRAFTS_PER_RUN 件を選定
 *   5. Claude（Batch API・50%オフ）でドラフト生成
 *   6. WP下書き投稿（新規POST。元記事は変更しない）。DRY_RUN=true なら生成・投稿せず対象一覧のみ
 *   7. 実行サマリーをログ出力
 *
 * 状態管理に外部DBは持たない。提案履歴・重複・却下判定は WordPress 自身のデータで行う。
 * タイトル選定と公開は人間が手動（WP管理画面の下書きをレビュー）。
 */
import { CONFIG } from "./config.ts";
import { log } from "./util/logger.ts";
import { fetchGscData } from "./fetch/gsc.ts";
import { fetchGa4Data, fetchAffiliateClicks, fetchOrganicByEngine } from "./fetch/ga4.ts";
import { bingDependence } from "./analyze/searchEngines.ts";
import { fetchWpSnapshot, fetchProposalRecords, proposalTargetsFromRecords, fetchAffiliateShortcodes, insertableShortcodes, withExtraShortcodes, lastArticleAffiliateCounts, lastInternalLinks, fetchPostContent, createDraft } from "./fetch/wp.ts";
import { resolveShortcodeProducts, attachProducts } from "./fetch/shortcodeProducts.ts";
import { buildCandidates, sensitivity } from "./analyze/pipeline.ts";
import { DEFAULT_THRESHOLDS } from "./analyze/thresholds.ts";
import { findEntityGaps } from "./analyze/entityGaps.ts";
import { findOrphans, suggestOrphanLinks } from "./analyze/internalLinks.ts";
import { generateDraftsBatch, type GenItem } from "./generate/batch.ts";
import { generateDraftSync, type GeneratedDraft } from "./generate/draft.ts";
import { buildWeeklyReport, writeReport } from "./report/summary.ts";
import { fetchMediaLibrary } from "./fetch/media.ts";
import { buildPhotoCatalog, insertablePhotos } from "./generate/photoCatalog.ts";
import { loadHistory, saveHistory, mergeHistory, type HistoryEntry } from "./history/store.ts";
import type { AnalyzeInput, Candidate, WpStatus } from "./analyze/types.ts";

/** URL → 末尾スラッシュを除いたパス（内部リンク照合用） */
function pathOfUrl(u: string): string {
  try {
    return new URL(u).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function line(c: Candidate, i: number): string {
  const m = c.metrics;
  const met = [
    m.position !== undefined ? `pos${m.position.toFixed(1)}` : null,
    m.ctr !== undefined ? `CTR${(m.ctr * 100).toFixed(1)}%` : null,
    m.impressions !== undefined ? `Imp${m.impressions}` : null,
    m.clicks !== undefined ? `clk${m.clicks}` : null,
  ].filter(Boolean).join(" ");
  const tgt = c.targetUrl ?? "(新規)";
  return `  ${String(i + 1).padStart(2)}. [${c.rule}] score=${c.score}  ${tgt}\n      ${met}  クエリ: ${c.queries.map((q) => `"${q}"`).join(", ")}`;
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  log.info("SEO週次ルーチン開始", {
    dryRun: CONFIG.run.dryRun,
    useBatch: CONFIG.batch.useBatch,
    maxDrafts: CONFIG.run.maxDraftsPerRun,
    lookbackDays: CONFIG.run.lookbackDays,
  });

  const [gsc, ga4, wp, affiliate, organicByEngine] = await Promise.all([
    fetchGscData(), fetchGa4Data(), fetchWpSnapshot(), fetchAffiliateClicks(), fetchOrganicByEngine(),
  ]);
  log.info("WP記事数", { publish: wp.publish.length, draft: wp.draft.length, trash: wp.trash.length });

  // 提案記録（対象URL・実行日・提案時メトリクス）を本文コメントから抽出。
  // 重複・却下判定（タイトル変更に強い）と週次レポートの両方に使う。
  const proposalRecords = await fetchProposalRecords(wp);
  const proposalTargets = proposalTargetsFromRecords(proposalRecords);
  log.info("既提案/却下の対象URL", { records: proposalRecords.length, drafted: proposalTargets.drafted.size, rejected: proposalTargets.rejected.size });

  // 提案履歴（恒久台帳）を読み、WP上に残っている提案記録を取り込む。
  // WPのゴミ箱は約30日で消えるため、消える前にJSONへ写しておくことで効果測定の履歴が残る。
  const history0 = loadHistory();
  const fromWp: HistoryEntry[] = proposalRecords
    .filter((r) => r.targetUrl && r.runDate)
    .map((r) => ({ runDate: r.runDate!, targetUrl: r.targetUrl!, wpDraftId: r.id, title: r.title, before: r.before }));
  const { merged: history1, added: addedFromWp } = mergeHistory(history0, fromWp);
  if (addedFromWp > 0) log.info("WPの提案記録を履歴に取り込みました", { added: addedFromWp });
  // 同じ記事に提案が複数あるとき、1本でも下書きで残っていれば「未レビュー」と表示する
  const statusByUrl = new Map<string, WpStatus>();
  for (const r of proposalRecords) {
    if (r.targetUrl && statusByUrl.get(r.targetUrl) !== "draft") statusByUrl.set(r.targetUrl, r.status);
  }

  const input: AnalyzeInput = {
    gscCurrent: gsc.current,
    gscPrevious: gsc.previous,
    gscCurrentPages: gsc.currentPages,
    gscPreviousPages: gsc.previousPages,
    ga4, wp, proposalTargets, affiliate,
    // 反映済み記事のクールダウン判定に使う（URL→最終提案日）
    lastProposedByUrl: new Map(
      [...history1]
        .sort((a, b) => (a.runDate ?? "").localeCompare(b.runDate ?? ""))
        .map((h) => [h.targetUrl, h.runDate] as const),
    ),
  };
  const { counts, allSorted, dedup, n2Excluded } = buildCandidates(input);

  console.log("\n========== 候補抽出サマリー ==========");
  console.log(`分析期間: current ${gsc.currentPeriod.startDate}〜${gsc.currentPeriod.endDate} / previous ${gsc.previousPeriod.startDate}〜${gsc.previousPeriod.endDate}`);
  console.log(`データ規模: GSC current=${gsc.current.length}行 previous=${gsc.previous.length}行 / GA4 ${ga4.length}行 / WP publish=${wp.publish.length} draft=${wp.draft.length} trash=${wp.trash.length}`);
  console.log("\n■ 各ルールの閾値通過件数（重複カウント可・dedup前）");
  console.log(`  リライト: R1=${counts.R1}  R2=${counts.R2}  R3=${counts.R3}  R4=${counts.R4}`);
  console.log(`  新規:     N1=${counts.N1}  N2=${counts.N2}（N2は要Claude判断）`);
  if (n2Excluded.length > 0) {
    console.log(`  ※ N2追加フィルタ(Option B)で除外: ${n2Excluded.length}件（カニバリ回避）`);
    for (const x of n2Excluded) {
      const basis = x.basis === "per-query" ? "クエリ単位順位" : "記事全体順位";
      console.log(`     - "${x.query}" Imp${x.impressions} … ${x.publishedUrl} が ${basis} pos${x.publishedPosition.toFixed(1)}`);
    }
  }

  console.log(`\n■ 候補（dedup前 ${allSorted.length}件 → WP照合後 kept ${dedup.kept.length}件 / skip ${dedup.skipped.length}件）`);
  const selected = dedup.kept.slice(0, CONFIG.run.maxDraftsPerRun);
  if (dedup.kept.length === 0) {
    console.log("  採用候補は0件。下の感度分析を参照。");
  } else {
    console.log(`  【今週の生成対象（上位${CONFIG.run.maxDraftsPerRun}件）】`);
    selected.forEach((c, i) => {
      console.log(line(c, i));
      const dep = c.type === "rewrite" ? bingDependence(organicByEngine, pathOfUrl(c.targetUrl ?? "")) : null;
      if (dep) console.log(`      ⚠️ ${dep.note}`);
    });
    if (dedup.kept.length > selected.length) {
      console.log(`  （対象外の残り候補: ${dedup.kept.length - selected.length}件）`);
    }
  }
  if (dedup.skipped.length > 0) {
    console.log("\n  【スキップ（重複/却下）】");
    dedup.skipped.forEach(({ candidate, reason }) => console.log(`   - [${candidate.rule}] ${candidate.targetUrl ?? candidate.queries[0]} … ${reason}`));
  }

  console.log("\n■ 閾値感度分析");
  for (const row of sensitivity(input)) {
    console.log(`  ${row.label}:  ${row.variants.map((v) => `${v.value}→${v.count}件`).join("  ")}`);
  }

  // 検索とページの食い違い（ブランド名・商品名）。N1 が拾えない新規記事の候補。レポートに出すだけで生成しない
  const entityMin = DEFAULT_THRESHOLDS.entityGap.minImpressions;
  const entityGaps = findEntityGaps(gsc.current, gsc.currentPages, wp, entityMin);
  console.log(`\n■ 検索とページの食い違い（ブランド名・商品名・表示${entityMin}以上）: 専用記事なし ${entityGaps.filter((g) => !g.dedicated).length}件 / 取り違え ${entityGaps.filter((g) => g.dedicated).length}件（レポート参照。下書きは作らない）`);
  for (const g of entityGaps) {
    console.log(`  - ${g.token} 表示${g.impressions} … ${g.dedicated ? `専用記事 ${g.dedicated.path} あり・着地は ${g.landing[0].path}` : `専用記事なし・着地は ${g.landing[0].path}`}${g.draft ? `（下書き${g.draft.id}で準備中）` : ""}`);
  }

  // 全公開記事を1度走査して、実在ショートコードのカタログと記事ごとの導線本数を得る。
  // レポートの監査セクションと生成の両方で使うため、レポートより前に実行する。
  const fullCatalog = await fetchAffiliateShortcodes(wp);
  const articleAffiliateCounts = lastArticleAffiliateCounts;
  // 新規挿入に使うのは、商品が文脈から特定できる（＝繰り返し使われている）コードのみ
  // 商品名は公開ページのレンダリング結果から解決する（推測させない）
  const products = await resolveShortcodeProducts(fullCatalog, CONFIG.wp.baseUrl);
  const affiliateCatalog = insertableShortcodes(withExtraShortcodes(attachProducts(fullCatalog, products)));
  // 他記事からリンクされていない記事（Googleに発見されない原因）
  const linkNodes = lastInternalLinks;
  const orphans = findOrphans(linkNodes);
  if (orphans.length) log.info("孤立記事（被リンク0）", { count: orphans.length, total: linkNodes.length });

  // ── 週次レポート（SEOダイジェスト + リライト効果測定）を Job Summary へ ──
  try {
    const report = buildWeeklyReport(
      gsc.current,
      gsc.previous,
      { current: gsc.currentPeriod, previous: gsc.previousPeriod },
      history1,
      statusByUrl,
      ga4,
      affiliate,
      gsc.currentPages,
      gsc.previousPages,
      articleAffiliateCounts,
      linkNodes,
      gsc.baselineDaily,
      organicByEngine,
      { gaps: entityGaps, minImpressions: entityMin },
    );
    writeReport(report);
    log.info("週次レポートを出力しました", { to: process.env.GITHUB_STEP_SUMMARY ? "GITHUB_STEP_SUMMARY" : "stdout" });
  } catch (e) {
    log.warn("週次レポート生成に失敗（本処理は継続）", e instanceof Error ? e.message : String(e));
  }

  // ── DRY_RUN: ここで停止（生成・投稿しない） ──
  if (CONFIG.run.dryRun) {
    saveHistory(history1);
    console.log(`\n[DRY_RUN] 生成・投稿はスキップ。上記 ${selected.length} 件が今週の生成対象です。`);
    console.log("========== DRY_RUN 終了 ==========\n");
    log.info("SEO週次ルーチン終了（DRY_RUN）", { durationSec: Math.round((Date.now() - startedAt) / 1000), wouldCreate: selected.length });
    return;
  }

  // ── 本番: 生成 → 新規下書き投稿 ──
  if (selected.length === 0) {
    saveHistory(history1);
    log.info("生成対象なし。終了。");
    return;
  }

  // 本文に挿入できる実物写真のカタログ（新規アップロード分だけ画像認識にかける）
  const media = await fetchMediaLibrary();
  const photos = insertablePhotos(await buildPhotoCatalog(media));
  if (photos.length) log.info("挿入候補の実物写真", { count: photos.length });

  // リライトは元記事本文を取得（元記事はGETのみ・変更しない）
  const items: GenItem[] = [];
  for (const c of selected) {
    if (c.type === "rewrite") {
      if (!c.wpPostId) { log.warn("wpPostId未解決のためスキップ", { url: c.targetUrl }); continue; }
      const orig = await fetchPostContent(c.wpPostId);
      // この記事から自然に張れる孤立記事を関連度で選ぶ
      const selfPath = pathOfUrl(c.targetUrl ?? "");
      // 既に張っているリンク先と自分自身は提案から除く
      const already = [...(linkNodes.find((n) => n.path === selfPath)?.outbound ?? []), selfPath];
      const orphanLinks = suggestOrphanLinks([orig.title, ...c.queries].join(" "), orphans, already, CONFIG.wp.baseUrl);
      if (orphanLinks.length) log.info("孤立記事へのリンク候補", { from: selfPath, to: orphanLinks.map((o) => o.path) });
      items.push({ candidate: c, ctx: { originalTitle: orig.title, originalHtml: orig.contentHtml, affiliateCatalog, photos, media, orphanLinks } });
    } else {
      items.push({
        candidate: c,
        ctx: {
          internalLinks: wp.publish.map((p) => ({ title: p.title, url: p.link })),
          affiliateCatalog,
          photos,
          media,
        },
      });
    }
  }

  // 生成（本番=Batch・50%オフ / USE_BATCH=false=同期）。
  // Batchが失敗・タイムアウト（Anthropic側のキュー遅延など）した場合、または個別リクエストが
  // errored/expired だった場合は、未生成分を同期生成でフォールバックして週次実行を落とさない。
  const drafts = new Map<number, GeneratedDraft>();
  if (CONFIG.batch.useBatch) {
    try {
      for (const [i, d] of await generateDraftsBatch(items)) drafts.set(i, d);
    } catch (e) {
      log.warn("Batch生成が失敗（同期生成にフォールバックします）", e instanceof Error ? e.message : String(e));
    }
  }
  for (let i = 0; i < items.length; i++) {
    if (drafts.has(i)) continue;
    if (CONFIG.batch.useBatch) log.info(`未生成分を同期生成でフォールバック idx=${i}`);
    try { drafts.set(i, await generateDraftSync(items[i].candidate, items[i].ctx)); }
    catch (e) { log.error(`同期生成失敗 idx=${i}`, e instanceof Error ? e.message : String(e)); }
  }

  // 投稿（新規下書きPOST。元記事は上書きしない）
  let created = 0, failed = 0;
  let inTok = 0, outTok = 0;
  const newEntries: HistoryEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const d = drafts.get(i);
    const c = items[i].candidate;
    if (!d) { failed++; log.warn("生成結果なし（スキップ）", { url: c.targetUrl ?? c.queries[0] }); continue; }
    inTok += d.usage.inputTokens; outTok += d.usage.outputTokens;
    try {
      // Google 以外の検索に流入を頼っている記事なら、レビューする人の目に入るよう冒頭コメントの直後に書く
      const dep = c.type === "rewrite" ? bingDependence(organicByEngine, pathOfUrl(c.targetUrl ?? "")) : null;
      const warned = dep
        ? d.contentHtml.replace(/(<!--\s*SEOルーチン提案[\s\S]*?-->)/, `$1\n<!-- ⚠️ ${dep.note} -->`)
        : d.contentHtml;
      const res = await createDraft({ title: d.title, contentHtml: warned });
      created++;
      newEntries.push({
        runDate: new Date().toISOString().slice(0, 10),
        targetUrl: c.targetUrl ?? "",
        rule: c.rule,
        wpDraftId: res.id,
        title: d.title,
        before: { position: c.metrics.position, ctr: c.metrics.ctr, impressions: c.metrics.impressions },
      });
      log.info("下書き投稿", { id: res.id, rule: c.rule, title: d.title, editLink: res.editLink });
    } catch (e) {
      failed++;
      log.error("下書き投稿失敗", { url: c.targetUrl ?? c.queries[0], error: e instanceof Error ? e.message : String(e) });
    }
  }

  // 今回作成した下書きを恒久履歴に追記（WPのゴミ箱30日削除に影響されない台帳）
  const { merged: history2, added } = mergeHistory(history1, newEntries);
  saveHistory(history2);
  if (added > 0) log.info("提案履歴を更新しました", { file: "data/proposals.json", added, total: history2.length });

  const durationSec = Math.round((Date.now() - startedAt) / 1000);
  log.info("実行サマリー", {
    selected: selected.length, created, failed,
    tokens: { input: inTok, output: outTok },
    durationSec,
  });
  console.log(`\n========== 完了: 下書き ${created}件作成 / 失敗 ${failed}件（人間が管理画面でレビュー→タイトル選定→公開） ==========\n`);
}

main().catch((e) => {
  log.error("ルーチンが異常終了しました", e instanceof Error ? e.stack ?? e.message : String(e));
  process.exitCode = 1;
});

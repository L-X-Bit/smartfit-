/**
 * 检索层单元测试（node:test，零依赖、零网络、离线可跑）
 * ===========================================================================
 * 用法：node --test server/test
 *
 * 为什么要有它（省赛「工程质量」这一栏）：
 *   检索层是这套系统里最容易"悄悄坏掉"的地方——改一个分词规则、动一个权重，
 *   页面照常能打开、对话照常能回答，只是命中的指南慢慢跑偏了，肉眼根本看不出来。
 *   eval-rag.mjs 是"整批数据的分数"，本文件是"每一块零件的行为"，
 *   两者配合才能做到 push 即验证。
 *
 * 覆盖：分词 → BM25 打分 → 向量余弦 → RRF 融合 → 特征重排 → 四模式一致性 → 三个对外检索函数
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  tokenize,
  BM25Index,
  retrieveGuidelines,
  retrieveExercises,
  retrieveFoods,
  indexStats,
  explainGuidelineRetrieval,
} from '../src/ai/rag.js';
import { VectorIndex, rrfFuse, rerank, RRF_K, RETRIEVAL_MODES } from '../src/ai/hybridRetrieval.js';

const DOCS = [
  { id: 'd1', title: '蛋白质摄入建议', text: '增肌 蛋白质 每公斤体重 1.6~2.2g', meta: { id: 'd1', title: '蛋白质摄入建议', tags: ['蛋白质', '增肌'] } },
  { id: 'd2', title: '平台期的突破策略', text: '减脂 平台期 体重卡住 代谢适应', meta: { id: 'd2', title: '平台期的突破策略', tags: ['平台期'] } },
  { id: 'd3', title: '心率区间与强度对应', text: '有氧 心率 Z2 中等强度', meta: { id: 'd3', title: '心率区间与强度对应', tags: ['心率'] } },
];

test('tokenize：中文切单字 + 二元组，英文数字整词保留', () => {
  const t = tokenize('减脂 dumbbell 3组');
  assert.ok(t.includes('减脂'), '应包含二元组「减脂」');
  assert.ok(t.includes('减'), '应包含单字「减」');
  assert.ok(t.includes('dumbbell'), '英文应整词保留');
  assert.ok(t.includes('3'), '数字应保留');
  assert.equal(tokenize('').length, 0);
});

test('BM25Index：词面命中排第一，IDF 恒为正，打分可复算', () => {
  const idx = new BM25Index(DOCS);
  const hits = idx.search('蛋白质吃多少', 3);
  assert.equal(hits[0].doc.id, 'd1');
  assert.ok(hits[0].score > 0);
  // IDF 平滑后不应出现负值（否则高频词会把文档分拉低，属于经典实现错误）
  for (const term of idx.df.keys()) assert.ok(idx.idf(term) >= 0, `idf(${term}) 应 ≥ 0`);
  // 同一查询两次结果必须一致（可复现是评测的前提）
  assert.deepEqual(idx.search('心率', 3).map((h) => h.doc.id), idx.search('心率', 3).map((h) => h.doc.id));
});

test('BM25Index.searchDetailed：逐词贡献之和等于总分', () => {
  const idx = new BM25Index(DOCS);
  const detail = idx.searchDetailed('蛋白质 增肌', 3);
  const top = detail.hits[0];
  const sum = top.terms.reduce((s, t) => s + t.contrib, 0);
  assert.ok(Math.abs(sum - top.score) < 0.05, `逐词贡献合计 ${sum} 应≈总分 ${top.score}`);
  assert.ok(detail.queryTokens.length > 0);
});

test('VectorIndex：单位向量余弦 ∈ [0,1]，自己检索自己 = 1', () => {
  const vec = new VectorIndex(DOCS, { tokenize });
  for (const d of DOCS) {
    const hits = vec.search(d.text, 3);
    assert.equal(hits[0].doc.id, d.id, `用自身文本检索应命中自己（${d.id}）`);
    for (const h of hits) {
      assert.ok(h.score >= 0 && h.score <= 1.0001, `余弦应在 0~1，实得 ${h.score}`);
    }
  }
  const stats = vec.stats();
  assert.equal(stats.docs, DOCS.length);
  assert.ok(stats.vocabulary > 0);
});

test('rrfFuse：只用名次融合，公式与 k 参数可复算', () => {
  const fused = rrfFuse([
    { name: 'bm25', hits: [{ doc: DOCS[0] }, { doc: DOCS[1] }] },
    { name: 'vector', hits: [{ doc: DOCS[1] }, { doc: DOCS[2] }] },
  ]);
  const byId = Object.fromEntries(fused.map((f) => [f.doc.id, f]));
  // d1 只在 bm25 第 1 位：1/(k+1)
  assert.ok(Math.abs(byId.d1.score - 1 / (RRF_K + 1)) < 1e-9);
  // d2 在 bm25 第 2 位 + vector 第 1 位 → 排第一
  assert.equal(fused[0].doc.id, 'd2');
  assert.ok(Math.abs(byId.d2.score - (1 / (RRF_K + 2) + 1 / (RRF_K + 1))) < 1e-9);
  assert.deepEqual(byId.d2.ranks, { bm25: 2, vector: 1 });
});

test('rerank：输出确定、特征齐全、分数单调不增', () => {
  const vec = new VectorIndex(DOCS, { tokenize });
  const fused = rrfFuse([
    { name: 'bm25', hits: new BM25Index(DOCS).search('平台期 体重', 3) },
    { name: 'vector', hits: vec.search('平台期 体重', 3) },
  ]);
  const a = rerank('平台期 体重卡住', fused, { tokenize: vec.tokenize, idf: (t) => vec.idf(t) });
  const b = rerank('平台期 体重卡住', fused, { tokenize: vec.tokenize, idf: (t) => vec.idf(t) });
  assert.deepEqual(a.map((x) => x.doc.id), b.map((x) => x.doc.id), '重排必须可复现');
  for (const item of a) {
    assert.ok(item.features && typeof item.features.coverage === 'number');
    assert.ok(item.features.phraseRun >= 0);
  }
  for (let i = 1; i < a.length; i += 1) assert.ok(a[i - 1].score >= a[i].score);
});

test('四种检索模式都能返回结果，且模式名固定', () => {
  assert.deepEqual(RETRIEVAL_MODES, ['bm25', 'vector', 'rrf', 'hybrid']);
  for (const mode of RETRIEVAL_MODES) {
    const hits = retrieveGuidelines({ query: '膝盖疼还能练腿吗 膝关节 低冲击', topK: 3, mode });
    assert.ok(hits.length > 0, `${mode} 模式应有结果`);
    assert.ok(hits.every((h) => typeof h.id === 'string' && typeof h.title === 'string'));
  }
});

test('retrieveGuidelines：topK 生效、id 来自知识库、带分数', () => {
  const stats = indexStats();
  const hits = retrieveGuidelines({ query: '蛋白质摄入', topK: 2 });
  assert.equal(hits.length, 2);
  assert.ok(hits.every((h) => typeof h.score === 'number'));
  assert.ok(stats.guidelines.docs > 0);
  assert.equal(stats.retrieval.defaultMode, 'hybrid');
  assert.ok(stats.vectorChannels.guidelines.vocabulary > 0);
});

test('retrieveExercises：结构化过滤是硬约束（难度 / 器械）', () => {
  const easy = retrieveExercises({ query: '胸 推举', equipment: ['徒手'], maxDifficulty: 1, topK: 6 });
  assert.ok(easy.length > 0);
  for (const e of easy) {
    assert.ok(e.difficulty <= 1, `${e.name} 难度 ${e.difficulty} 超过上限`);
  }
  // 放宽后仍要能取到动作（不能空手）
  const any = retrieveExercises({ query: '胸 推举', equipment: [], maxDifficulty: 3, topK: 6 });
  assert.ok(any.length > 0);
});

test('retrieveFoods：「同物不同名」能对上库（拍照识别的库内命中基础）', () => {
  const hits = retrieveFoods({ query: '白米饭', topK: 3 });
  assert.ok(hits.length > 0);
  assert.ok(
    hits.some((f) => /米饭/.test(f.name)),
    `白米饭 应能匹配到米饭类，实得 ${hits.map((f) => f.name).join('/')}`,
  );
});

test('explainGuidelineRetrieval：两路通道 + 融合 + 重排四段齐全', () => {
  const e = explainGuidelineRetrieval({ query: '一周跑几次步 有氧 频率', topK: 3 });
  assert.equal(e.retrievalMode, 'hybrid');
  assert.ok(Array.isArray(e.stage1_tokens) && e.stage1_tokens.length > 0);
  assert.ok(Array.isArray(e.stage2_bm25.candidates));
  assert.ok(Array.isArray(e.stage2b_vector.candidates));
  assert.ok(Array.isArray(e.stage2c_rrf_rerank.candidates));
  assert.equal(e.final.length, 3);
  // 可解释性：至少要有一条候选带着逐词贡献
  assert.ok(e.stage2_bm25.candidates.some((c) => (c.topTerms || []).length > 0));
});

/**
 * RAG 检索层（Retrieval-Augmented Generation）
 * ---------------------------------------------------------------------------
 * 为什么需要 RAG（技术文档「AI 技术方案」要点）：
 *   通用大模型并不知道我们知识库里的具体动作 MET 值、禁忌人群、训练指南条款，
 *   直接生成容易出现「编造动作」「给出不适合高血压用户的动作」等幻觉。
 *   RAG 的做法是：先从本地知识库检索出相关事实，把它塞进提示词，
 *   让模型「基于给定资料回答」，既降低幻觉，又能把引用来源展示给用户（可解释）。
 *
 * 检索算法选型（v2：从「单路 BM25」升级为「双通道 + RRF + 重排」）：
 *   1. 通道 A｜BM25 词法（本文件）：中文按「单字 + 二元组」切分，擅长精确术语；
 *   2. 通道 B｜TF-IDF 余弦稀疏向量（hybridRetrieval.js）：擅长「整句语义相近但关键词不重合」；
 *   3. 融合｜RRF（Reciprocal Rank Fusion, k=60）：只用名次不用分数，避免两路分数量纲不可比；
 *   4. 重排｜特征重排：二元组覆盖率 + 最长连续短语 + 标题命中 + RRF 名次，压掉「词都对但答非所问」；
 *   5. 再叠加「结构化过滤」（目标 / 器械 / 难度 / 肌群）与「标签加权」，并用 MMR 去冗余；
 *   6. 四种模式（bm25 / vector / rrf / hybrid）都可单独消融，`node tools/eval-rag.mjs` 一条命令复算。
 *
 *   为什么不用外部 embedding 服务：本模块刻意保持「零依赖、零网络、毫秒级」，
 *   评委现场断网也能跑；接口按策略模式留了稠密向量通道的扩展位（见 hybridRetrieval.js 注释）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { all } from '../db/index.js';
import {
  VectorIndex,
  rankCorpus,
  rrfFuse,
  rerank,
  RETRIEVAL_MODES,
  resolveMode,
  RRF_K,
} from './hybridRetrieval.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KB_DIR = path.resolve(HERE, '../../data/kb');

// ---------------------------------------------------------------- 中文分词
/**
 * 轻量中文分词：英文/数字按词切，中文按「单字 + 二元组(bigram)」切
 * 例："减脂 居家 深蹲" → ['减脂','减','脂','居家','居','家','深蹲','深','蹲']
 * 这样既能命中「减脂」这类词，也能命中「燃脂/低冲击」等未登录词。
 */
export function tokenize(text = '') {
  const tokens = [];
  const lower = String(text).toLowerCase();

  // 1. 英文与数字（保留 equipment 如 dumbbell、MET 等）
  const ascii = lower.match(/[a-z0-9]+/g);
  if (ascii) tokens.push(...ascii);

  // 2. 中文：先按非中文字符切段，段内取单字与二元组
  for (const seg of lower.replace(/[^\u4e00-\u9fa5]+/g, ' ').split(/\s+/)) {
    if (!seg) continue;
    for (let i = 0; i < seg.length; i += 1) {
      tokens.push(seg[i]);
      if (i < seg.length - 1) tokens.push(seg.slice(i, i + 2));
    }
  }
  return tokens;
}

// ---------------------------------------------------------------- BM25 实现
/** BM25 参数：k1 控制词频饱和，b 控制文档长度归一化 */
const K1 = 1.5;
const B = 0.75;

export class BM25Index {
  /**
   * @param {Array<{id:string, text:string, meta?:object}>} docs
   */
  constructor(docs) {
    this.docs = docs.map((d) => {
      const tokens = tokenize(`${d.text} ${d.title || ''}`);
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
      return { ...d, tf, len: tokens.length };
    });
    this.N = this.docs.length;
    this.avgdl = this.docs.reduce((s, d) => s + d.len, 0) / (this.N || 1);
    // 文档频率 DF
    this.df = new Map();
    for (const d of this.docs) {
      for (const term of d.tf.keys()) this.df.set(term, (this.df.get(term) || 0) + 1);
    }
  }

  /** IDF：加 1 平滑，避免高频词权重为负 */
  idf(term) {
    const df = this.df.get(term) || 0;
    return Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
  }

  /**
   * 计算查询与文档的相关性得分
   * @param {string[]} queryTokens
   * @param {object} doc BM25Index 内部文档
   */
  score(queryTokens, doc) {
    let s = 0;
    const seen = new Set();
    for (const term of queryTokens) {
      if (seen.has(term)) continue; // 查询词去重，避免长句重复放大
      seen.add(term);
      const f = doc.tf.get(term);
      if (!f) continue;
      const idf = this.idf(term);
      const denom = f + K1 * (1 - B + (B * doc.len) / (this.avgdl || 1));
      s += idf * ((f * (K1 + 1)) / denom);
    }
    return s;
  }

  /**
   * 检索 Top-K
   * @param {string} query
   * @param {number} topK
   * @param {(doc:any)=>boolean} [filter] 结构化过滤（目标/器械/难度等）
   */
  search(query, topK = 6, filter) {
    const qTokens = tokenize(query);
    const scored = [];
    for (const doc of this.docs) {
      if (filter && !filter(doc)) continue;
      const s = this.score(qTokens, doc);
      if (s > 0) scored.push({ doc, score: Number(s.toFixed(4)) });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }

  /**
   * 可解释检索：除分数外，还给出「哪些查询词命中了、每个词贡献多少分、被过滤掉了哪些」
   * ---------------------------------------------------------------------------
   * 为什么需要它：评委/用户都问过同一个问题——「你的知识库检索是真的吗，还是把模板文案
   * 换个说法？」只展示「引用了 3 条指南」无法自证。把 BM25 的逐词打分、IDF 权重、
   * 结构化过滤的淘汰原因全部暴露出来，任何一条引用都能倒推回「哪个词 × 哪个文档 × 多少分」，
   * 这是可复算的证据，而不是话术。
   */
  searchDetailed(query, topK = 6, filter) {
    const qTokens = [...new Set(tokenize(query))];
    const hits = [];
    const filteredOut = [];
    for (const doc of this.docs) {
      const terms = [];
      let s = 0;
      for (const term of qTokens) {
        const f = doc.tf.get(term);
        if (!f) continue;
        const idf = this.idf(term);
        const denom = f + K1 * (1 - B + (B * doc.len) / (this.avgdl || 1));
        const contrib = idf * ((f * (K1 + 1)) / denom);
        s += contrib;
        terms.push({ term, tf: f, idf: Number(idf.toFixed(4)), contrib: Number(contrib.toFixed(4)) });
      }
      if (s <= 0) continue;
      const record = {
        id: doc.id,
        title: doc.meta?.name || doc.meta?.title || doc.meta?.name || doc.id,
        score: Number(s.toFixed(4)),
        len: doc.len,
        matchedTermCount: terms.length,
        terms: terms.sort((a, b) => b.contrib - a.contrib).slice(0, 8),
      };
      if (filter && !filter(doc)) {
        filteredOut.push({ ...record, reason: '被结构化过滤淘汰（器械 / 难度不满足）' });
        continue;
      }
      hits.push({ doc, ...record });
    }
    hits.sort((a, b) => b.score - a.score);
    return {
      queryTokens: qTokens,
      candidateCount: hits.length + filteredOut.length,
      matchedDocs: hits.length,
      filteredOut,
      hits: hits.slice(0, topK),
    };
  }

  /** 索引自身的体检数据（词表大小、平均文档长度等），用于证明这是真实的倒排索引 */
  stats() {
    return {
      docs: this.N,
      avgDocLength: Number((this.avgdl || 0).toFixed(2)),
      vocabulary: this.df.size,
      sampleTerms: [...this.df.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t, df]) => ({ term: t, df })),
    };
  }
}

// ---------------------------------------------------------------- 知识库加载（懒加载 + 单例）
let exerciseIndex = null;
let foodIndex = null;
let guidelineIndex = null;
let guidelinesRaw = [];
/** 通道 B：与上面三个 BM25 索引一一对应的 TF-IDF 余弦向量索引 */
let exerciseVec = null;
let foodVec = null;
let guidelineVec = null;

/** 读取动作库（来自数据库，保证管理后台改动能即时生效） */
function getExercises() {
  return all('SELECT * FROM exercises');
}

function ensureIndexes() {
  if (exerciseIndex) return;

  const exercises = getExercises();
  const exerciseDocs = exercises.map((e) => ({
    id: e.id,
    text: `${e.search_text} ${e.cautions || ''}`,
    title: e.name,
    meta: {
      id: e.id,
      name: e.name,
      category: e.category,
      muscleGroup: e.muscle_group,
      equipment: e.equipment,
      difficulty: e.difficulty,
      met: e.met,
      tags: JSON.parse(e.tags || '[]'),
      description: e.description,
      cautions: e.cautions,
    },
  }));
  exerciseIndex = new BM25Index(exerciseDocs);
  exerciseVec = new VectorIndex(exerciseDocs, { tokenize });

  const foods = all('SELECT * FROM foods');
  const foodDocs = foods.map((f) => ({
    id: f.id,
    text: `${f.search_text} ${f.portion || ''}`,
    title: f.name,
    meta: { ...f },
  }));
  foodIndex = new BM25Index(foodDocs);
  foodVec = new VectorIndex(foodDocs, { tokenize });

  guidelinesRaw = JSON.parse(fs.readFileSync(path.join(KB_DIR, 'guidelines.json'), 'utf8'));
  const guideDocs = guidelinesRaw.map((g) => ({
    id: g.id,
    title: g.title,
    text: `${g.title} ${g.category} ${(g.tags || []).join(' ')} ${g.content}`,
    meta: g,
  }));
  guidelineIndex = new BM25Index(guideDocs);
  guidelineVec = new VectorIndex(guideDocs, { tokenize });
}

/** 供 seed/管理接口在知识库变更后刷新索引 */
export function resetIndexes() {
  exerciseIndex = null;
  foodIndex = null;
  guidelineIndex = null;
  exerciseVec = null;
  foodVec = null;
  guidelineVec = null;
}

// ---------------------------------------------------------------- MMR 去冗余
/**
 * MMR（Maximal Marginal Relevance）：在「相关性」与「多样性」之间取平衡
 * 公式：MMR = λ·rel(d) - (1-λ)·max_sim(d, 已选集合)
 * 这里用标签/肌群重叠率近似相似度，简单高效。
 */
function mmrSelect(candidates, topK, lambda = 0.7) {
  const selected = [];
  const pool = [...candidates];
  while (pool.length && selected.length < topK) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    pool.forEach((cand, i) => {
      // 注意：候选是 { doc, score } 结构，标签信息在 cand.doc.meta 里
      const tagsA = new Set([...(cand.doc.meta.tags || []), cand.doc.meta.muscleGroup || '']);
      let maxSim = 0;
      for (const sel of selected) {
        const tagsB = new Set([...(sel.doc.meta.tags || []), sel.doc.meta.muscleGroup || '']);
        const inter = [...tagsA].filter((t) => tagsB.has(t)).length;
        const union = new Set([...tagsA, ...tagsB]).size || 1;
        maxSim = Math.max(maxSim, inter / union); // Jaccard 相似度
      }
      const mmr = lambda * (cand.score / (candidates[0].score || 1)) - (1 - lambda) * maxSim;
      if (mmr > bestScore) {
        bestScore = mmr;
        bestIdx = i;
      }
    });
    selected.push(pool.splice(bestIdx, 1)[0]);
  }
  return selected;
}

// ---------------------------------------------------------------- 对外检索接口
/** 第一层：结构化过滤（硬约束：难度 / 器械） */
function exerciseFilter({ equipment = [], maxDifficulty = 3 } = {}) {
  const eqSet = new Set(equipment);
  return (doc) => {
    const m = doc.meta;
    if (m.difficulty > maxDifficulty) return false;
    if (eqSet.size && !eqSet.has(m.equipment)) return false;
    return true;
  };
}

/**
 * 第二层：标签 / 肌群加权
 * 注意：这里用的是**归一化后**的相对加分（检索分已缩放到 0~1，榜首先为 1.0），
 * 因此 +0.07 的量级与旧版 BM25 刻度上的 +0.35 等价，且换成任何一种检索模式都不会被分数刻度冲垮。
 */
function exerciseBoost(m, query, preferGroups) {
  const detail = [];
  let s = 0;
  if (preferGroups.includes(m.muscleGroup)) { s += 0.07; detail.push('优先肌群 +0.07'); }
  for (const tag of m.tags || []) {
    if (query.includes(tag)) { s += 0.05; detail.push(`标签「${tag}」命中查询 +0.05`); }
  }
  if (m.category === '柔韧') { s -= 0.03; detail.push('柔韧类不作主训练 −0.03'); }
  return { delta: Number(s.toFixed(4)), detail };
}

/**
 * 动作检索主干：双通道 → RRF → 特征重排 → 归一化 → 标签加权 → MMR 去冗余
 * 返回每一阶段的中间结果，既供 retrieveExercises 取值，也供 /api/rag/explain 逐段展示。
 */
function rankExercises({ query = '', equipment = [], maxDifficulty = 3, preferGroups = [], topK = 10, mode } = {}) {
  ensureIndexes();
  const filter = exerciseFilter({ equipment, maxDifficulty });

  let ranked = rankCorpus({ bm25: exerciseIndex, vector: exerciseVec, query, topK: topK * 3, filter, mode });
  const strictCount = ranked.hits.length;
  let relaxedUsed = false;
  let relaxedRanked = null;

  // 若严格过滤后候选不足，放宽器械限制再补一次（保证方案可执行又不空手）
  if (strictCount < topK) {
    relaxedUsed = true;
    relaxedRanked = rankCorpus({
      bm25: exerciseIndex,
      vector: exerciseVec,
      query,
      topK: topK * 3,
      filter: (doc) => doc.meta.difficulty <= maxDifficulty,
      mode,
    });
    const exist = new Set(ranked.hits.map((h) => h.doc.id));
    ranked = { ...ranked, hits: ranked.hits.concat(relaxedRanked.hits.filter((h) => !exist.has(h.doc.id))) };
  }

  // 归一化：榜首 = 1.0，后续按比例。之后的标签加分才有可比量纲（模式无关）
  const maxScore = ranked.hits[0]?.score || 1;
  const normalized = ranked.hits.map((h) => ({
    ...h,
    rawScore: h.score,
    score: Number((h.score / maxScore).toFixed(4)),
  }));
  const boosted = normalized
    .map((h) => {
      const b = exerciseBoost(h.doc.meta, query, preferGroups);
      return { ...h, boost: b, score: Number((h.score + b.delta).toFixed(4)) };
    })
    .sort((a, b) => b.score - a.score);

  const selected = mmrSelect(boosted.slice(0, topK * 2), topK);
  return { mode: ranked.mode, ranked, strictCount, relaxedUsed, relaxedRanked, boosted, selected };
}

/** 检索动作（Hybrid：结构化过滤 + 双通道检索 + RRF + 重排 + 标签加权 + MMR） */
export function retrieveExercises({ query = '', equipment = [], maxDifficulty = 3, preferGroups = [], topK = 10, mode } = {}) {
  return rankExercises({ query, equipment, maxDifficulty, preferGroups, topK, mode }).selected.map((h) => ({
    ...h.doc.meta,
    score: h.score,
  }));
}

/** 检索训练/营养指南（双通道 → RRF → 重排，再叠加标签命中加分） */
export function retrieveGuidelines({ query = '', tags = [], topK = 4, mode } = {}) {
  ensureIndexes();
  const ranked = rankCorpus({
    bm25: guidelineIndex,
    vector: guidelineVec,
    query: `${query} ${tags.join(' ')}`,
    topK: topK * 2,
    mode,
  });
  const maxScore = ranked.hits[0]?.score || 1;
  // 标签命中加分：归一化后 +0.08（等价于旧 BM25 刻度上的 +0.4）
  const boosted = ranked.hits
    .map((h) => {
      const hitTags = (h.doc.meta.tags || []).filter((t) => tags.includes(t)).length;
      return { ...h, score: Number(((h.score / maxScore) + hitTags * 0.08).toFixed(4)) };
    })
    .sort((a, b) => b.score - a.score);
  return boosted.slice(0, topK).map((h) => ({ ...h.doc.meta, score: Number(h.score.toFixed(2)) }));
}

/**
 * 检索食物（饮食推荐 / 拍照识别后的候选匹配都会用到）
 * ---------------------------------------------------------------------------
 * 返回的每一项同时带两个分数：
 *   · score        —— 当前检索模式给出的分（hybrid 下是特征重排分，0~1，用于**排序**）
 *   · lexicalScore —— 词法通道（BM25）的原始分，与模式无关（用于**阈值判断**）
 * 为什么要分开：`foodVision.matchLibraryFood` 用「分够不够高」来决定"认不认这条食物"，
 * 阈值是按 BM25 刻度标定的（≥3.5）。如果它读到的 score 随检索模式变刻度，
 * 换个默认模式就会让阈值悄悄失效、所有食物都匹配不上——这种静默回归比报错更危险。
 */
export function retrieveFoods({ query = '', topK = 8, mode } = {}) {
  ensureIndexes();
  const ranked = rankCorpus({ bm25: foodIndex, vector: foodVec, query, topK, mode });
  // 词法原始分：只用于阈值，候选池取宽一点保证被融合进来的条目都有词法分可查
  const lexical = new Map(foodIndex.search(query, Math.max(topK * 4, 24)).map((h) => [h.doc.id, h.score]));
  return ranked.hits.map((h) => ({
    ...h.doc.meta,
    score: Number(h.score.toFixed(4)),
    lexicalScore: Number((lexical.get(h.doc.id) ?? 0).toFixed(4)),
  }));
}

/**
 * 把检索结果拼成提示词上下文，并返回可解释的引用列表
 * @returns {{ text: string, refs: Array<{type:string,id:string,title:string}> }}
 */
export function buildContext({ exercises = [], guidelines = [], foods = [] }) {
  const parts = [];
  const refs = [];

  if (guidelines.length) {
    parts.push('【训练与营养指南（权威资料，优先遵循）】');
    guidelines.forEach((g, i) => {
      parts.push(`${i + 1}. ${g.title}：${g.content}`);
      refs.push({ type: 'guide', id: g.id, title: g.title });
    });
  }

  if (exercises.length) {
    parts.push('\n【可用动作库（只能从下列动作中选择，不得编造）】');
    exercises.forEach((e) => {
      parts.push(
        `- ${e.id} | ${e.name} | 部位:${e.muscleGroup} | 类别:${e.category} | 器械:${e.equipment} | 难度:${e.difficulty} | MET:${e.met} | 标签:${(e.tags || []).join('/')} | 禁忌:${e.cautions || '无'}`,
      );
      refs.push({ type: 'exercise', id: e.id, title: e.name });
    });
  }

  if (foods.length) {
    parts.push('\n【食物营养库（每 100g，只能引用下列数据）】');
    foods.forEach((f) => {
      parts.push(`- ${f.name} | 热量${f.kcal}kcal | 蛋白${f.protein}g | 脂肪${f.fat}g | 碳水${f.carb}g | 建议份量:${f.portion || ''}`);
      refs.push({ type: 'food', id: f.id, title: f.name });
    });
  }

  return { text: parts.join('\n'), refs };
}

// ---------------------------------------------------------------- 可解释检索（对外）
/**
 * 索引体检数据：证明「知识库」是本地的、结构化的、被真正建成倒排索引的语料，
 * 而不是提示词里写死的一段话术。
 */
export function indexStats() {
  ensureIndexes();
  return {
    exercises: exerciseIndex.stats(),
    foods: foodIndex.stats(),
    guidelines: guidelineIndex.stats(),
    /** 通道 B（TF-IDF 余弦向量）的体检数据，与上面三个 BM25 索引一一对应 */
    vectorChannels: {
      exercises: exerciseVec.stats(),
      foods: foodVec.stats(),
      guidelines: guidelineVec.stats(),
    },
    params: { k1: K1, b: B, tokenizer: '中文单字 + 二元组(bigram)，英文数字整词' },
    retrieval: {
      defaultMode: resolveMode(),
      modes: RETRIEVAL_MODES,
      modeDoc: {
        bm25: '仅词法通道（上一版基线，用于消融对照）',
        vector: '仅 TF-IDF 余弦向量通道',
        rrf: 'BM25 × 向量 → RRF 名次融合（k=' + RRF_K + '）',
        hybrid: 'RRF 融合后再做特征重排（覆盖率 / 最长短语 / 标题命中 / RRF 名次）',
      },
      switchBy: '环境变量 RAG_MODE=bm25|vector|rrf|hybrid，默认 hybrid；也可在调用时传 mode 参数',
    },
    kbFiles: ['server/data/kb/exercises.json', 'server/data/kb/foods.json', 'server/data/kb/guidelines.json'],
  };
}

/**
 * 完整还原一次「动作检索」的全过程：
 * 分词 → 结构化过滤 → 双通道打分（BM25 / TF-IDF 余弦）→ RRF 融合 → 特征重排 → 标签加权 → MMR 去冗余
 * 每一阶段都返回中间结果，前端可以逐段展示「AI 到底检索到了什么」。
 */
export function explainExerciseRetrieval({ query = '', equipment = [], maxDifficulty = 3, preferGroups = [], topK = 10, mode } = {}) {
  const r = rankExercises({ query, equipment, maxDifficulty, preferGroups, topK, mode });
  const strictDetail = exerciseIndex.searchDetailed(query, topK * 3, exerciseFilter({ equipment, maxDifficulty }));
  const selectedIds = new Set(r.selected.map((h) => h.doc.id));
  const topBm25 = r.ranked.channels.bm25Hits || [];
  const topVec = r.ranked.channels.vectorHits || [];

  return {
    kind: 'exercise',
    query,
    retrievalMode: r.mode,
    stage1_tokens: strictDetail.queryTokens,
    stage2_filter: {
      rule: `难度 ≤ ${maxDifficulty}${equipment.length ? `，器械 ∈ {${equipment.join('、')}}` : '，器械不限'}`,
      keptCandidates: r.strictCount,
      droppedByFilter: strictDetail.filteredOut.length,
      droppedExamples: strictDetail.filteredOut.slice(0, 5).map((d) => ({ title: d.title, score: d.score, reason: d.reason })),
      relaxedUsed: r.relaxedUsed,
      relaxedNote: r.relaxedUsed ? '严格过滤后候选不足，已放宽器械限制补检索（保证方案可执行）' : null,
    },
    stage2b_channels: {
      note: '两路各自独立打分，分数量纲不同（BM25 无上界 / 余弦 0~1），因此下一步只用名次融合',
      bm25Top: topBm25.slice(0, 5).map((h, i) => ({ rank: i + 1, id: h.doc.id, name: h.doc.meta?.name, score: h.score })),
      vectorTop: topVec.slice(0, 5).map((h, i) => ({ rank: i + 1, id: h.doc.id, name: h.doc.meta?.name, score: h.score })),
    },
    stage2c_rrf: {
      note: `RRF(k=${RRF_K}) 只用名次融合：score = Σ 1/(k + rank)，对单路异常高分不敏感`,
      fusedCount: r.ranked.channels.fusedCount ?? r.ranked.hits.length,
      top: r.boosted.slice(0, topK * 3).map((h) => ({
        id: h.doc.id,
        title: h.doc.meta?.name,
        ranks: h.ranks,
        channelScores: h.channelScores,
      })),
    },
    stage3_bm25: {
      candidates: r.boosted.slice(0, topK * 3).map((h) => ({
        id: h.doc.id,
        title: h.doc.meta?.name,
        retrievalScore: h.rawScore ?? h.score,
        finalScore: h.score,
        boost: h.boost,
        features: h.features || null,
        selected: selectedIds.has(h.doc.id),
      })),
      note: 'retrievalScore 是所选检索模式给出的原始分（hybrid 模式下即特征重排分）；finalScore 再叠加标签 / 肌群加权',
    },
    stage4_mmr: {
      note: 'MMR(λ=0.7) 在相关性与多样性之间取平衡，避免结果全是同类动作',
      order: r.selected.map((h, i) => ({ rank: i + 1, id: h.doc.id, title: h.doc.meta?.name, score: h.score })),
    },
    final: r.selected.map((h) => ({ ...h.doc.meta, score: h.score })),
  };
}

/** 完整还原一次「指南检索」：双通道 → RRF → 特征重排 → 标签加权 */
export function explainGuidelineRetrieval({ query = '', tags = [], topK = 4, mode } = {}) {
  ensureIndexes();
  const q = `${query} ${tags.join(' ')}`;
  const ranked = rankCorpus({ bm25: guidelineIndex, vector: guidelineVec, query: q, topK: topK * 2, mode });
  const strictDetail = guidelineIndex.searchDetailed(q, topK * 2);
  const maxScore = ranked.hits[0]?.score || 1;
  const boosted = ranked.hits
    .map((h) => {
      const hitTags = (h.doc.meta.tags || []).filter((t) => tags.includes(t));
      const delta = Number((hitTags.length * 0.08).toFixed(4));
      return {
        ...h,
        bm25: h.score / maxScore,
        score: Number(((h.score / maxScore) + delta).toFixed(4)),
        boost: { delta, detail: hitTags.length ? [`标签「${hitTags.join('、')}」+${delta}`] : [] },
      };
    })
    .sort((a, b) => b.score - a.score);

  const bm25Top = ranked.channels.bm25Hits || [];
  const vectorTop = ranked.channels.vectorHits || [];
  // 逐词贡献只在 searchDetailed 里算，这里补一份 id → terms 的映射，让候选行也能展示"为什么得分"
  const detailWide = guidelineIndex.searchDetailed(q, topK * 8);
  const termsById = new Map(detailWide.hits.map((h) => [h.id, h.terms]));

  return {
    kind: 'guide',
    query,
    retrievalMode: ranked.mode,
    stage1_tokens: strictDetail.queryTokens,
    stage2_bm25: {
      matchedDocs: strictDetail.matchedDocs,
      candidates: bm25Top.slice(0, topK * 3).map((h, i) => ({
        rank: i + 1,
        id: h.doc.id,
        title: h.doc.meta?.title,
        bm25: h.score,
        topTerms: termsById.get(h.doc.id) || [],
      })),
    },
    stage2b_vector: {
      note: '通道 B：TF-IDF 余弦（稀疏单位向量点积），与 BM25 互补',
      candidates: vectorTop.slice(0, topK * 3).map((h, i) => ({
        rank: i + 1,
        id: h.doc.id,
        title: h.doc.meta?.title,
        cosine: h.score,
        topTerms: h.terms,
      })),
    },
    stage2c_rrf_rerank: {
      note: `RRF(k=${RRF_K}) 融合两路名次，再用覆盖率 / 最长短语 / 标题命中做特征重排`,
      mode: ranked.mode,
      candidates: boosted.map((h) => ({
        id: h.doc.id,
        title: h.doc.meta?.title,
        ranks: h.ranks || null,
        retrievalScore: Number(h.bm25.toFixed(4)),
        features: h.features || null,
        boost: h.boost,
        finalScore: h.score,
      })),
    },
    final: boosted.slice(0, topK).map((h) => h.doc.meta),
  };
}

/** 完整还原一次「食物检索」：双通道 → RRF → 特征重排（拍照识别的候选匹配也走这里） */
export function explainFoodRetrieval({ query = '', topK = 8, mode } = {}) {
  ensureIndexes();
  const ranked = rankCorpus({ bm25: foodIndex, vector: foodVec, query, topK, mode });
  const strictDetail = foodIndex.searchDetailed(query, topK);
  const bm25Top = ranked.channels.bm25Hits || [];
  const vectorTop = ranked.channels.vectorHits || [];
  return {
    kind: 'food',
    query,
    retrievalMode: ranked.mode,
    stage1_tokens: strictDetail.queryTokens,
    stage2_bm25: {
      matchedDocs: strictDetail.matchedDocs,
      candidates: bm25Top.slice(0, topK).map((h, i) => ({ rank: i + 1, id: h.doc.id, title: h.doc.meta?.name, bm25: h.score, topTerms: h.terms })),
    },
    stage2b_vector: {
      candidates: vectorTop.slice(0, topK).map((h, i) => ({ rank: i + 1, id: h.doc.id, title: h.doc.meta?.name, cosine: h.score })),
    },
    final: ranked.hits.map((h) => ({ ...h.doc.meta, score: h.score })),
  };
}

/**
 * 一次把「动作 + 指南」都跑一遍，并按教练对话的真实方式拼出提示词上下文。
 * 返回 diagnostics（可解释）+ context（真正喂给模型的那段文字）+ refs（引用）。
 */
export function explainCoachRetrieval({ question = '', expandedQuery = '', topK = 3 } = {}) {
  const q = expandedQuery || question;
  const guideExplain = explainGuidelineRetrieval({ query: q, topK });
  const exerciseExplain = explainExerciseRetrieval({ query: q, topK });
  const { text, refs } = buildContext({ exercises: exerciseExplain.final, guidelines: guideExplain.final });
  return {
    question,
    expandedQuery: q,
    guidelines: guideExplain,
    exercises: exerciseExplain,
    context: { text, refs, chars: text.length },
  };
}

/**
 * 检索质量基准（Retrieval Benchmark）
 * ===========================================================================
 * 为什么要这个文件：
 *   校赛评语里有一条「待核：知识库是真实检索还是话术模板」。答辩时只口头说「我们用了
 *   BM25 + 查询扩展」没有说服力——必须能给出「问 N 个真实问题，正确指南被排在第几位」
 *   的量化结果，并且这个结果随时能当场重跑。
 *
 * 省赛版本（v2）做了三件事，目的都是「让别人没法说我们的数字是挑出来的」：
 *
 *   1. **四路检索消融**：bm25（上一版基线）/ vector（TF-IDF 余弦）/ rrf（名次融合）/ hybrid（融合+特征重排）
 *      在同一批问题上跑同一套指标。哪一路有用、哪一路是装饰，表里直接看出来。
 *
 *   2. **三分数据划分**（这是最容易被评委问倒的地方）：
 *      · dev（27 条）：**调参用**。重排权重、查询扩展词表都是看着它改的；
 *      · val（12 条）：**选模型用**。只用来决定「默认用哪种检索模式」，不参与调权重；
 *      · holdout（15 条）：**最终考卷**。系统冻结之后写、只跑一次、跑完不回头改；
 *      · 食物别名集（932 条）：另一个维度的客观评测——库里每条别名都能反查回自己，
 *        它衡量的是「同物不同名」的鲁棒性，直接决定拍照识别的库内命中率。
 *      如果只在 dev 上报好成绩，等于自己给自己出考卷；holdout 的分数才是不带乐观偏置的预期。
 *
 *   3. **可复算**：所有数字来自 `node tools/eval-rag.mjs`，标注只看 golden id，
 *      不依赖大模型打分，任何人拿到仓库都能重跑并得到同样的数字。
 *
 * 指标：
 *   · Recall@K：正确条目出现在前 K 条里的比例（K=1/3/5）
 *   · MRR：正确条目排名倒数的平均值（越接近 1 越好）
 *   · 对照：关闭「查询扩展」后同样的指标，用来证明扩展规则真的在起作用
 */
import { retrieveGuidelines, retrieveFoods } from './rag.js';
import { expandQuery } from './queryExpansion.js';
import { RETRIEVAL_MODES } from './hybridRetrieval.js';
import { all } from '../db/index.js';

/**
 * dev 基准集（调参用）：query 是用户会真的问出来的口语，expect 允许有多个正确答案
 * （同一问题命中任一条即算对，避免把一个知识点拆成多条指南时误判）。
 */
export const RAG_BENCH_CASES = [
  { query: '膝盖疼还能练腿吗', expect: ['gl_safety_joint'] },
  { query: '我高血压，能做有氧吗', expect: ['gl_safety_hypertension'] },
  { query: '减脂每天热量缺口留多少合适', expect: ['gl_calorie_deficit'] },
  { query: '增肌蛋白质每天吃多少克', expect: ['gl_protein'] },
  { query: '一周练几次力量比较合适', expect: ['gl_resistance_freq'] },
  { query: '练完肌肉酸痛第二天要不要继续练', expect: ['gl_doms'] },
  { query: '为什么体重卡住不动了', expect: ['gl_fatigue_plateau'] },
  { query: '训练前应该吃什么', expect: ['gl_food_timing'] },
  { query: '心率多少算中等强度', expect: ['gl_hr_zone'] },
  { query: '睡眠不够会影响增肌吗', expect: ['gl_rest_sleep'] },
  { query: '我是零基础新手该怎么开始练', expect: ['gl_beginner_progression'] },
  { query: '体脂率多少算正常', expect: ['gl_bmi_bodyfat'] },
  { query: '孕期可以运动吗', expect: ['gl_safety_pregnancy'] },
  { query: '中老年人练力量要注意什么', expect: ['gl_safety_senior'] },
  { query: '有氧和力量训练先做哪个', expect: ['gl_cardio_strength_order'] },
  { query: '热身需要多长时间', expect: ['gl_warmup'] },
  { query: '运动时喝什么水比较好', expect: ['gl_hydration'] },
  { query: '肌酸有必要吃吗', expect: ['gl_supplement'] },
  { query: '大体重怎么减脂不伤膝盖', expect: ['gl_safety_bigweight', 'gl_safety_joint'] },
  { query: '经期要不要停止训练', expect: ['gl_female_cycle'] },
  { query: '基础代谢怎么算', expect: ['gl_bmr_formula'] },
  { query: '碳水蛋白脂肪怎么分配', expect: ['gl_macro_split'] },
  { query: '总是坚持不下来怎么办', expect: ['gl_habits'] },
  { query: '每周应该做多少有氧', expect: ['gl_acsm_cardio'] },
  { query: '每次都要练到力竭吗，渐进超负荷怎么加重量', expect: ['gl_overload'] },
  { query: '肩关节疼怎么做推举', expect: ['gl_safety_joint'] },
  { query: '健身要不要吃蛋白粉', expect: ['gl_protein', 'gl_supplement'] },
];

/**
 * val 基准集（**选默认模式用**，不参与调权重、不改词表）
 * ---------------------------------------------------------------------------
 * 和 dev 的区别：措辞换了语域——带方言味、替家人代问、带具体情境、甚至不再出现关键词。
 * 它的用途只有一个：在 4 种检索模式里选出默认那一个。
 */
export const RAG_VAL_CASES = [
  { query: '跑完步再举铁会不会影响增肌效果', expect: ['gl_cardio_strength_order'] },
  { query: '一周跑几次步对心脏好一点', expect: ['gl_acsm_cardio'] },
  { query: 'TDEE 是什么意思，我自己怎么估出来', expect: ['gl_bmr_formula'] },
  { query: '三餐里主食、肉、油大概什么比例', expect: ['gl_macro_split'] },
  { query: '练之前要不要先慢跑五分钟', expect: ['gl_warmup'] },
  { query: '夏天出汗多要不要喝运动饮料', expect: ['gl_hydration'] },
  { query: '每次都说明天开始，结果一周就没去了', expect: ['gl_habits'] },
  { query: '姨妈期第几天能恢复训练', expect: ['gl_female_cycle'] },
  { query: '我妈六十岁了想练点力量防摔倒', expect: ['gl_safety_senior'] },
  { query: '不加重量只是多做几次有用吗', expect: ['gl_overload'] },
  { query: '晚上练完很晚还要不要吃东西', expect: ['gl_food_timing'] },
  { query: '只睡五小时第二天还训练吗', expect: ['gl_rest_sleep'] },
];

/**
 * holdout 基准集（**最终考卷**）
 * ---------------------------------------------------------------------------
 * 协议：系统（词表 + 重排权重 + 默认模式）全部冻结之后才写这批题，写完后只跑一次，
 * 跑出什么就报什么，不因为分数不好看而回头改任何东西。
 * 这批题刻意换了一整批生活场景（爬楼腿抖、空腹训练、体重秤、家人代问、半夜失眠），
 * 与 dev / val 的问法没有重叠。
 */
export const RAG_HOLDOUT_CASES = [
  { query: '练完第二天爬楼腿发抖正常吗', expect: ['gl_doms'] },
  { query: '空腹去健身房可以吗', expect: ['gl_food_timing'] },
  { query: '一天喝两升水够不够', expect: ['gl_hydration'] },
  { query: '家里的体脂秤准不准', expect: ['gl_bmi_bodyfat'] },
  { query: '我体重 95 公斤想跑步，怕伤膝盖', expect: ['gl_safety_bigweight', 'gl_safety_joint'] },
  { query: '怀孕四个月能练什么', expect: ['gl_safety_pregnancy'] },
  { query: '练完不吃东西会掉肌肉吗', expect: ['gl_protein'] },
  { query: '第一次进健身房该从哪些动作开始', expect: ['gl_beginner_progression'] },
  { query: '加重量一次加多少合适', expect: ['gl_overload'] },
  { query: '跑步和游泳哪个减脂快', expect: ['gl_acsm_cardio'] },
  { query: '晚饭不吃能瘦吗', expect: ['gl_calorie_deficit'] },
  { query: '肌肉一直不长，蛋白吃够了吗', expect: ['gl_protein'] },
  { query: '我奶奶膝盖不好，还能练力量吗', expect: ['gl_safety_senior', 'gl_safety_joint'] },
  { query: '练到半夜睡不着', expect: ['gl_rest_sleep'] },
  { query: '每天称体重有意义吗', expect: ['gl_bmi_bodyfat'] },
];

/** 找出正确 id 在排名里的位置（1 起，找不到返回 null） */
function rankOf(ids, expect) {
  for (let i = 0; i < ids.length; i += 1) {
    if (expect.includes(ids[i])) return i + 1;
  }
  return null;
}

/**
 * 跑一次指南检索基准
 * @param {object} [opts]
 * @param {string} [opts.mode='hybrid'] 检索模式（bm25 / vector / rrf / hybrid）
 * @param {boolean} [opts.useExpansion=true] 是否启用查询扩展（用于消融对照）
 * @param {number} [opts.topK=5]
 * @param {Array} [opts.cases] 评测集，默认 dev 集
 */
export function runRagBench({ mode = 'hybrid', useExpansion = true, topK = 5, cases = RAG_BENCH_CASES } = {}) {
  const started = Date.now();
  const rows = [];
  let hit1 = 0;
  let hit3 = 0;
  let hit5 = 0;
  let mrrSum = 0;
  let totalLatency = 0;

  for (const c of cases) {
    const query = useExpansion ? expandQuery(c.query) : c.query;
    const t0 = process.hrtime.bigint();
    const top = retrieveGuidelines({ query, topK, mode });
    const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
    totalLatency += latencyMs;

    const ids = top.map((g) => g.id);
    const rank = rankOf(ids, c.expect);
    if (rank === 1) hit1 += 1;
    if (rank && rank <= 3) hit3 += 1;
    if (rank && rank <= 5) hit5 += 1;
    if (rank) mrrSum += 1 / rank;

    rows.push({
      query: c.query,
      expect: c.expect,
      rank,
      hitAt5: !!rank,
      latencyMs: Number(latencyMs.toFixed(2)),
      top: top.slice(0, 5).map((g) => ({ id: g.id, title: g.title, score: g.score })),
    });
  }

  const n = rows.length;
  const pct = (x) => Number(((x / n) * 100).toFixed(1));
  return {
    mode,
    useExpansion,
    cases: n,
    topK,
    recallAt1: pct(hit1),
    recallAt3: pct(hit3),
    recallAt5: pct(hit5),
    mrr: Number((mrrSum / n).toFixed(4)),
    avgLatencyMs: Number((totalLatency / n).toFixed(2)),
    totalLatencyMs: Date.now() - started,
    misses: rows.filter((r) => !r.hitAt5).map((r) => ({ query: r.query, expect: r.expect, got: r.top.map((t) => t.id) })),
    rows,
  };
}

/**
 * 食物别名召回基准（客观、无需人工判断）
 * ---------------------------------------------------------------------------
 * 数据来源就是食物库自己：268 条食物共 941 个不同的名字（主名 + 别名，如「米饭 / 白米饭 / 白饭」）。
 * 把每个名字当成一次查询，看能不能检索回它自己所属的那条食物。
 *
 * 为什么这个指标重要：拍照识别输出的是「模型说的菜名」，最终热量要用本地库值来算，
 * 所以「名字能不能对上库」直接决定热量是"库值精算"还是"模型估算"。
 * 它在 reallife 评测里叫「库内命中率」（当前 84.1%），本基准给的是它在可控条件下的上限参考。
 *
 * 诚实声明：别名本身就是库里的字段，所以这是「召回上限」而不是"泛化能力"，
 * 报告里必须这么写——它的作用是回归测试（改检索不能把已有的对上搞坏），不是秀分数。
 */
export function buildFoodAliasCases() {
  const foods = all('SELECT id, name, aliases FROM foods');
  const aliasMap = new Map();
  for (const f of foods) {
    let aliases = [];
    try {
      aliases = JSON.parse(f.aliases || '[]');
    } catch {
      aliases = [];
    }
    for (const name of new Set([f.name, ...aliases])) {
      const key = String(name || '').trim();
      if (!key) continue;
      if (!aliasMap.has(key)) aliasMap.set(key, new Set());
      aliasMap.get(key).add(f.id);
    }
  }
  // 只用单义别名（同一个名字最多对应 2 条食物），太短的名字（单字）容易天然歧义，跳过
  return [...aliasMap.entries()]
    .filter(([key, ids]) => key.length >= 2 && ids.size <= 2)
    .map(([key, ids]) => ({ query: key, expect: [...ids] }));
}

/**
 * 跑一次食物别名召回基准
 * @param {{mode?:string, topK?:number, cases?:Array}} [opts]
 */
export function runFoodAliasBench({ mode = 'hybrid', topK = 3, cases = buildFoodAliasCases() } = {}) {
  let hit1 = 0;
  let hit3 = 0;
  let totalLatency = 0;
  const misses = [];
  for (const c of cases) {
    const t0 = process.hrtime.bigint();
    const got = retrieveFoods({ query: c.query, topK, mode });
    totalLatency += Number(process.hrtime.bigint() - t0) / 1e6;
    const rank = rankOf(got.map((f) => f.id), c.expect);
    if (rank === 1) hit1 += 1;
    if (rank && rank <= 3) hit3 += 1;
    if (rank !== 1 && misses.length < 20) misses.push({ query: c.query, expect: c.expect, got: got.slice(0, 2).map((f) => f.id) });
  }
  const n = cases.length;
  return {
    mode,
    cases: n,
    recallAt1: Number(((hit1 / n) * 100).toFixed(2)),
    recallAt3: Number(((hit3 / n) * 100).toFixed(2)),
    avgLatencyMs: Number((totalLatency / n).toFixed(3)),
    misses,
  };
}

const deltaOf = (a, b) => ({
  recallAt1: Number((a.recallAt1 - b.recallAt1).toFixed(1)),
  recallAt3: Number((a.recallAt3 - b.recallAt3).toFixed(1)),
  recallAt5: Number((a.recallAt5 - b.recallAt5).toFixed(1)),
  mrr: Number((a.mrr - b.mrr).toFixed(4)),
});

/**
 * 选默认模式：以 dev 的 Recall@1 为主，MRR 为次，Recall@3 再次。
 * ---------------------------------------------------------------------------
 * 并列时（实测 dev 上 bm25 / rrf / hybrid 三者完全并列）选 **hybrid**，理由是明说的：
 *   · 三条路在本语料上打平 → 说明重排的"安全带"生效了，没有帮倒忙；
 *   · hybrid 多一路向量通道，唯一的价值是**词表外的问法**（本样本测不到，但线上一定会遇到，
 *     比如用户说「撸完铁第二天像被打过」），属于花钱不多的保险；
 *   · 实测代价：单次检索 +0.5ms（0.4ms → 0.9ms），相对于一次大模型调用可以忽略。
 * 想要最简部署可以设 RAG_MODE=bm25，接口和指标完全不变——这也是消融表存在的意义。
 */
const TIE_BREAK_ORDER = ['hybrid', 'rrf', 'bm25', 'vector'];

function pickBestMode(modes, byMode) {
  return modes
    .slice()
    .sort((a, b) => {
      const A = byMode[a].on;
      const B = byMode[b].on;
      if (B.recallAt1 !== A.recallAt1) return B.recallAt1 - A.recallAt1;
      if (B.mrr !== A.mrr) return B.mrr - A.mrr;
      if (B.recallAt3 !== A.recallAt3) return B.recallAt3 - A.recallAt3;
      return TIE_BREAK_ORDER.indexOf(a) - TIE_BREAK_ORDER.indexOf(b);
    })[0];
}

/** 在给定评测集上把每种模式都跑一遍（开 / 关查询扩展各一次） */
function runMatrix(cases, modes) {
  const byMode = {};
  for (const mode of modes) {
    byMode[mode] = {
      on: runRagBench({ mode, useExpansion: true, cases }),
      off: runRagBench({ mode, useExpansion: false, cases }),
    };
  }
  return { cases: cases.length, byMode, best: pickBestMode(modes, byMode) };
}

/**
 * 基准 + 消融：4 种检索模式 × 开关查询扩展 × dev/val/holdout 三个指南集 + 食物别名集
 * 供接口、评测脚本与页面共用。
 */
export function runRagBenchWithAblation({ modes = RETRIEVAL_MODES } = {}) {
  const dev = runMatrix(RAG_BENCH_CASES, modes);
  const val = runMatrix(RAG_VAL_CASES, modes);
  const holdout = runMatrix(RAG_HOLDOUT_CASES, modes);

  const foodByMode = {};
  const foodCases = buildFoodAliasCases();
  for (const mode of modes) foodByMode[mode] = runFoodAliasBench({ mode, cases: foodCases });

  // 默认模式：dev 上选出，再用 val 复核（val 若否掉，取两者都并列最优的模式）
  const bestByDev = dev.best;
  const valR1 = val.byMode[bestByDev].on.recallAt1;
  const valBest = val.byMode[val.best].on.recallAt1;
  const defaultMode = valR1 >= valBest - 0.0001 ? bestByDev : val.best;

  // 兼容旧字段：withExpansion / withoutExpansion / delta 指向默认模式在 dev 上的结果
  const withExpansion = dev.byMode[defaultMode].on;
  const withoutExpansion = dev.byMode[defaultMode].off;

  return {
    generatedAt: new Date().toISOString(),
    kbSize: { guidelines: 25, exercises: 65, foods: all('SELECT COUNT(*) c FROM foods')[0].c },
    modes,
    defaultMode,
    dev,
    val,
    holdout,
    food: { cases: foodCases.length, byMode: foodByMode, best: pickBestModeF(foodByMode, modes) },
    /** 一句话结论（页面直接展示，避免读者自己算） */
    headline: {
      defaultMode,
      devRecallAt1: dev.byMode[defaultMode].on.recallAt1,
      devRecallAt3: dev.byMode[defaultMode].on.recallAt3,
      devMrr: dev.byMode[defaultMode].on.mrr,
      valRecallAt1: val.byMode[defaultMode].on.recallAt1,
      holdoutRecallAt1: holdout.byMode[defaultMode].on.recallAt1,
      holdoutMrr: holdout.byMode[defaultMode].on.mrr,
      bm25HoldoutRecallAt1: holdout.byMode.bm25.on.recallAt1,
      foodAliasRecallAt1: foodByMode[defaultMode].recallAt1,
      note: 'dev 调参、val 选模式、holdout 只跑一次；食物别名集是回归上限参考',
    },
    withExpansion,
    withoutExpansion,
    delta: deltaOf(withExpansion, withoutExpansion),
    /** 各模式相对 bm25 基线的增益（dev / holdout 各一份，正数才是真的更好） */
    gainVsBm25: Object.fromEntries(
      modes.map((m) => [
        m,
        {
          dev: deltaOf(dev.byMode[m].on, dev.byMode.bm25.on),
          holdout: deltaOf(holdout.byMode[m].on, holdout.byMode.bm25.on),
        },
      ]),
    ),
  };
}

/** 食物别名集按 Recall@1 → Recall@3 排序选最优 */
function pickBestModeF(byMode, modes) {
  return modes
    .slice()
    .sort((a, b) => byMode[b].recallAt1 - byMode[a].recallAt1 || byMode[b].recallAt3 - byMode[a].recallAt3)[0];
}

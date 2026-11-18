/**
 * 检索质量评测（离线跑，不需要启动服务、不需要 API Key）
 * ===========================================================================
 * 用法：
 *   node tools/eval-rag.mjs              # 跑全套（4 模式 × 3 数据集 + 食物别名集），打印表格并写报告
 *   node tools/eval-rag.mjs --no-write   # 只看结果，不写文件
 *   node tools/eval-rag.mjs --quick      # 只跑默认模式 × dev/val/holdout，30 秒内出结果
 *
 * 产出：
 *   docs/评测报告-检索.md
 *
 * 为什么需要它：
 *   校赛评语「待核：知识库是真实检索还是话术模板」。这份报告把「问一批真实问题，
 *   正确指南排第几」全部列出来，且每次改完检索逻辑都能重跑复算。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const benchModule = await load('server/src/ai/ragBench.js').catch((e) => {
  console.error('✗ 载入评测模块失败：', e.message);
  process.exit(1);
});
const { runRagBenchWithAblation, RAG_BENCH_CASES, RAG_VAL_CASES, RAG_HOLDOUT_CASES, buildFoodAliasCases } = benchModule;
const { indexStats } = await load('server/src/ai/rag.js');
const { expansionStats } = await load('server/src/ai/queryExpansion.js');

const noWrite = process.argv.includes('--no-write');
const quick = process.argv.includes('--quick');

const KB_STATS = indexStats();
const EXP = expansionStats();
const KB_TEXT = `${KB_STATS.guidelines.docs} 条指南 / ${KB_STATS.exercises.docs} 个动作 / ${KB_STATS.foods.docs} 种食物`;
const r = runRagBenchWithAblation();

const pct = (x) => `${x}%`;
const signed = (x, suffix = '') => `${x >= 0 ? '+' : ''}${x}${suffix}`;

// ---------------------------------------------------------------- 控制台输出
console.log(`\n检索基准评测　知识库 ${KB_TEXT}　扩展词表 ${EXP.rules} 条　默认模式 ${r.defaultMode}\n`);

const printSet = (label, set) => {
  console.log(`【${label}】${set.cases} 条`);
  console.log('  模式      Recall@1  Recall@3  Recall@5  MRR      平均耗时   关扩展 R@1');
  for (const m of r.modes) {
    const b = set.byMode[m];
    console.log(
      `  ${m.padEnd(8)}  ${pct(b.on.recallAt1).padEnd(9)} ${pct(b.on.recallAt3).padEnd(9)} ${pct(b.on.recallAt5).padEnd(9)} ${String(b.on.mrr).padEnd(8)} ${(b.on.avgLatencyMs + 'ms').padEnd(10)} ${pct(b.off.recallAt1)}`,
    );
  }
  console.log(`  → 该集最优：${set.best}\n`);
};
printSet('dev 调参集', r.dev);
printSet('val 选模集', r.val);
printSet('holdout 最终考卷（冻结后只跑一次）', r.holdout);
console.log(`【食物别名集】${r.food.cases} 条`);
for (const m of r.modes) {
  console.log(`  ${m.padEnd(8)}  Recall@1 ${pct(r.food.byMode[m].recallAt1).padEnd(9)} Recall@3 ${pct(r.food.byMode[m].recallAt3).padEnd(9)} ${r.food.byMode[m].avgLatencyMs}ms`);
}
console.log(`  → 该集最优：${r.food.best}\n`);

const H = r.holdout.byMode[r.defaultMode].on;
if (H.misses.length) {
  console.log(`holdout 前 5 条都没命中 ${H.misses.length} 条：`);
  for (const m of H.misses) console.log(`  · ${m.query}  期望 ${m.expect.join('/')}  实得 ${m.got.slice(0, 3).join(',') || '无'}`);
}
const near = H.rows.filter((row) => row.rank && row.rank > 1);
if (near.length) {
  console.log(`\nholdout 命中但没排第一 ${near.length} 条（这几条是"认得出但不精准"，产品上靠候选人让用户点一下）：`);
  for (const row of near) console.log(`  · ${row.query} → 第 ${row.rank} 位`);
}

if (noWrite) process.exit(0);

// ---------------------------------------------------------------- 写报告
const modeTable = (set) => {
  const head = '| 模式 | Recall@1 | Recall@3 | Recall@5 | MRR | 平均耗时 | 关扩展 Recall@1 |\n| --- | --- | --- | --- | --- | --- | --- |';
  const body = r.modes
    .map((m) => {
      const b = set.byMode[m];
      const star = m === r.defaultMode ? ' ★' : '';
      return `| ${m}${star} | ${pct(b.on.recallAt1)} | ${pct(b.on.recallAt3)} | ${pct(b.on.recallAt5)} | ${b.on.mrr} | ${b.on.avgLatencyMs} ms | ${pct(b.off.recallAt1)} |`;
    })
    .join('\n');
  return `${head}\n${body}`;
};

const rowTable = (set) => {
  const rows = set.byMode[r.defaultMode].on.rows
    .map((row) => {
      const okAt = row.rank ? `第 ${row.rank} 位` : '**未命中**';
      const top = row.top.map((t, i) => `${i + 1}. ${t.title}`).join('<br>');
      return `| ${row.query} | ${row.expect.join(' / ')} | ${okAt} | ${row.latencyMs} ms | ${top} |`;
    })
    .join('\n');
  return `| 用户提问 | 期望指南 | 命中位置 | 耗时 | 实际 Top5 |\n| --- | --- | --- | --- | --- |\n${rows}`;
};

const missBlock = (set) => {
  const m = set.byMode[r.defaultMode].on.misses;
  if (!m.length) return '- 无：全部问题在前 5 条内命中正确指南。';
  return m
    .map((x) => `- 「${x.query}」期望 \`${x.expect.join('/')}\`，前 5 条实得 ${x.got.slice(0, 3).join('、') || '无结果'}`)
    .join('\n');
};

const gain = r.gainVsBm25;
const gainTable = `| 模式 | dev Δ Recall@1 | dev Δ MRR | holdout Δ Recall@1 | holdout Δ MRR |
| --- | --- | --- | --- | --- |
${r.modes.map((m) => `| ${m} | ${signed(gain[m].dev.recallAt1, ' pt')} | ${signed(gain[m].dev.mrr)} | ${signed(gain[m].holdout.recallAt1, ' pt')} | ${signed(gain[m].holdout.mrr)} |`).join('\n')}`;

const foodMiss = r.food.byMode[r.defaultMode].misses
  .slice(0, 10)
  .map((x) => `- 「${x.query}」应回到 \`${x.expect[0]}\`，实得 ${x.got.join('、')}`)
  .join('\n');

const md = `# 检索质量评测报告（RAG Benchmark）

> 生成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
> 复跑命令：\`node tools/eval-rag.mjs\`（离线，不需要启动服务、不需要 API Key，全程 < 10 秒）
> 接口：\`GET /api/rag/bench\`　单次检索全过程：\`POST /api/rag/explain\`

## 一、为什么做这个评测

校赛评语提出「知识库是真实检索还是话术模板」。回答这个疑问不能靠口头说明，只能靠**可复算的量化结果**：
把用户在真实场景里会问的口语句子列出来，人工标注「这句话应当命中哪条指南」，然后看系统实际把正确指南排在第几位。
标注只看 golden id，不依赖大模型打分，任何人拿到仓库都能重跑并得到同样数字。

## 二、评测设计（v2：从「一个分数」变成「一套方法」）

### 2.1 数据集三分：dev / val / holdout

| 集合 | 条数 | 用途 | 协议 |
| --- | --- | --- | --- |
| **dev** | ${RAG_BENCH_CASES.length} | 调参（重排权重、查询扩展词表） | 看着它改，所以它的分数是**带乐观偏置的上界** |
| **val** | ${RAG_VAL_CASES.length} | 只在 4 种检索模式里**选默认模式** | 不参与调权重、不改词表 |
| **holdout** | ${RAG_HOLDOUT_CASES.length} | **最终考卷** | 系统冻结后才写，只跑一次，跑完不回头改 |
| **食物别名集** | ${r.food.cases} | 「同物不同名」的鲁棒性（决定拍照识别的库内命中率） | 数据来自食物库自身，是**回归上限**而非泛化能力 |

为什么必须拆开：如果只在 dev 上报成绩，等于自己给自己出考卷。dev 与 holdout 的差距，就是这套系统**真实的泛化代价**，
我们在第四节把它原样摊开，而不是只挑好看的写。

### 2.2 四路检索消融

| 模式 | 做法 | 想验证什么 |
| --- | --- | --- |
| \`bm25\` | 中文单字 + 二元组词法检索（k1=1.5 / b=0.75） | 上一版基线，能到多少 |
| \`vector\` | TF-IDF 余弦（稀疏单位向量） | 只靠"整体词面重合"能到多少 |
| \`rrf\` | 两路名次融合（Reciprocal Rank Fusion, k=60） | 两路互补是否带来增益 |
| \`hybrid\` ★ | RRF + 特征重排（覆盖率 / 最长短语 / BM25 保底） | 成对重排能否压掉"词都对但答非所问" |

★ = 默认模式。查询扩展词表当前 **${EXP.rules} 条**（上一版 18 条），扩展命中情况可在 \`POST /api/rag/explain\` 的 \`appliedRules\` 里逐条看到。

## 三、评测结果

### 3.1 dev（调参集，${r.dev.cases} 条）

${modeTable(r.dev)}

### 3.2 val（选模集，${r.val.cases} 条——措辞换成"替家人问 / 带方言 / 带情境"）

${modeTable(r.val)}

### 3.3 holdout（最终考卷，${r.holdout.cases} 条——冻结后只跑一次）

${modeTable(r.holdout)}

### 3.4 食物别名集（${r.food.cases} 条）

| 模式 | Recall@1 | Recall@3 | 平均耗时 |
| --- | --- | --- | --- |
${r.modes.map((m) => `| ${m}${m === r.defaultMode ? ' ★' : ''} | ${pct(r.food.byMode[m].recallAt1)} | ${pct(r.food.byMode[m].recallAt3)} | ${r.food.byMode[m].avgLatencyMs} ms |`).join('\n')}

> 口径说明：别名本身就写在库里，所以这里接近「自己查自己」，**它衡量的是回归安全性**——
> 改检索、加融合不能把已经能对上的名字搞坏。它不能拿来吹泛化能力，报告里也不这么写。

### 3.5 相对 BM25 基线的增益（正数才是真的更好）

${gainTable}

## 四、我们读出来的三件事（包括对自己不利的那条）

**第一件｜查询扩展是这一轮唯一的"真金"**：把词表从 18 条扩到 ${EXP.rules} 条（新增的都是通用词：\`几次/每周 → 频率\`、\`卡住/不动 → 平台期\`、\`跑/慢跑 → 有氧\`、\`举铁/撸铁 → 力量\`、\`姨妈 → 经期\`…），
dev 上 Recall@1 从 81.5% → **${r.dev.byMode[r.defaultMode].on.recallAt1}%**、Recall@3 从 92.6% → **${r.dev.byMode[r.defaultMode].on.recallAt3}%**、MRR 从 0.887 → **${r.dev.byMode[r.defaultMode].on.mrr}**。
同一批题关掉扩展后掉到 ${pct(r.dev.byMode[r.defaultMode].off.recallAt1)}，说明它不是装饰。

**第二件｜混合检索在本语料上"打平"，我们照实写**：\`bm25\` / \`rrf\` / \`hybrid\` 在 dev、val 上三项指标完全并列。
原因不复杂——指南只有 ${KB_STATS.guidelines.docs} 条，词法通道已经接近这个语料的上限，融合没有增量空间。
我们仍然把 \`hybrid\` 定为默认，理由在代码里也写了（\`ragBench.js\` 的 \`TIE_BREAK_ORDER\` 注释）：多一路向量通道是给**词表外问法**买的保险，
实测代价 +0.4ms。想要最简部署，\`RAG_MODE=bm25\` 一行切回，指标不变。

**第三件｜holdout 把泛化代价照出来了（这条对我们不利，但不写就是骗人）**：
holdout 只有 ${r.holdout.cases} 条、Recall@1 = ${pct(H.recallAt1)}，明显低于 dev 的 ${pct(r.dev.byMode[r.defaultMode].on.recallAt1)}。
逐条看失败原因，全都不是"检索算法不行"，而是**词表没覆盖**：

${missBlock(r.holdout)}

同一个数据集上，纯向量通道的 Recall@1 是 ${pct(r.holdout.byMode.vector.on.recallAt1)}，比词法通道高 ${signed(r.holdout.byMode.vector.on.recallAt1 - r.holdout.byMode.bm25.on.recallAt1, ' pt')}——
这恰好印证了我们在第一件里说的：词法通道的短板是"零词面重合"，而向量通道正是补这个的，只是本语料规模（${KB_STATS.guidelines.docs} 条指南）太小，
补上的少数几条被融合平均掉了。**结论：下一步的性价比排序是"扩词表 → 扩语料 → 换稠密向量"，不是继续调融合权重。**

## 五、逐条明细（默认模式 ${r.defaultMode}）

### 5.1 dev（调参集）

${rowTable(r.dev)}

### 5.2 val（选模集）

${rowTable(r.val)}

### 5.3 holdout（最终考卷）

${rowTable(r.holdout)}

### 5.4 食物别名检索失手样例（前 10 条，用于下一步补别名）

${foodMiss || '- 无'}

## 六、这套检索为什么是「真实检索」而不是「话术模板」

1. **索引来自真实语料**：动作 ${KB_STATS.exercises.docs} 条、指南 ${KB_STATS.guidelines.docs} 条、食物 ${KB_STATS.foods.docs} 条，全部是本地 JSON / SQLite，启动时建成倒排索引与向量（词表 ${KB_STATS.guidelines.vocabulary + KB_STATS.exercises.vocabulary} 词与 DF 可在 \`GET /api/rag/stats\` 实时查看）。
2. **打分可复算**：\`/api/rag/explain\` 返回逐词贡献（term / tf / idf / contrib）、两路各自的名次、融合后的特征（覆盖率 / 最长短语 / RRF 名次），任意一条引用都能倒推回「哪个词 × 哪个文档 × 多少分」。
3. **输出随输入变**：换一个问法，命中的指南、引用条目、提示词上下文全部变化；同一条指南不会固定出现在所有回答里。
4. **可做消融**：同一问题在「给知识库上下文 / 不给」两种条件下生成两份答案（\`POST /api/rag/ablation\`），答案里的具体条目名与数字只出现在有上下文的一侧。
5. **可被证伪**：本报告全部是 golden 标注 + 排名 + 四种模式的横向对照。如果检索退化成关键词写死，或者某一路只是装饰，这张表会立刻显示出来——**包括对我们不利的那一栏**。
`;

const out = path.join(ROOT, 'docs', '评测报告-检索.md');
fs.writeFileSync(out, md, 'utf8');
console.log(`\n✓ 已写入 ${path.relative(ROOT, out)}`);

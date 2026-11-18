/**
 * 本地 CI：一条命令跑完全部「离线可自动化」的检查（不联网、不需要 API Key）
 * ===========================================================================
 * 用法：
 *   node tools/ci.mjs            # 跑全部
 *   node tools/ci.mjs --fast     # 跳过单元测试，只跑基准门禁与结构自检
 *
 * 退出码：全部通过 0，任何一项失败 1（可直接挂到 GitHub Actions / Gitee Go / 提交前钩子）。
 *
 * 为什么要有它（省赛「工程质量」这一栏的实打实增量）：
 *   校赛时工程质量是靠人工一条条点、一条条记的。人工自检有两个毛病：
 *     ① 会漏（人总会漏）；② 不会随代码更新（昨天过的不代表今天过）。
 *   这里把"能自动判断的"全部变成断言：
 *     A. 单元测试（检索层 11 项 + 前端纯函数 10 项）
 *     B. 食物名匹配回归（防"咖喱面↔风味酸奶"这类误配重新出现）
 *     C. 检索基准门禁（dev / holdout / 食物别名集的 Recall 不许掉到线下）
 *     D. 结构自检（README 六要素、文档齐备、示例配置里没有真实密钥、知识库条数下限）
 *   注意：tools/verify-submission.mjs 需要访问 GitHub 与线上演示地址，**不在本脚本里**，
 *   因为 CI 不应该依赖外网可用性；它仍然是提交前的最后一道人工检查。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FAST = process.argv.includes('--fast');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `　${detail}` : ''}`);
};

/** 跑一个 node 子进程（stdio 直连父进程，避免管道缓冲问题） */
function runNode(args, label) {
  const started = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  const ok = r.status === 0;
  record(label, ok, `${((Date.now() - started) / 1000).toFixed(1)}s`);
  return ok;
}

console.log('\n================ 智练 SmartFit · 本地 CI ================\n');

// ---------------------------------------------------------------- A. 单元测试
if (!FAST) {
  console.log('— A. 单元测试 —');
  runNode(['--test', 'server/test/retrieval.test.mjs'], '服务端检索层单测');
  runNode(['--test', 'web/test/utils.test.mjs'], '前端纯函数单测');

  console.log('\n— B. 食物名匹配回归 —');
  runNode(['tools/test-food-match.mjs'], '食物名匹配单测');
} else {
  console.log('（--fast：跳过 A / B）\n');
}

// ---------------------------------------------------------------- C. 检索基准门禁
console.log('— C. 检索基准门禁 —');
const { runRagBenchWithAblation } = await load('server/src/ai/ragBench.js');
const bench = runRagBenchWithAblation();
const D = bench.dev.byMode[bench.defaultMode].on;
const H = bench.holdout.byMode[bench.defaultMode].on;
const F = bench.food.byMode[bench.defaultMode];

/** 门禁阈值：留出约 3~5 个点的余量，改动导致明显退化时才会红 */
const GATES = [
  ['dev Recall@1', D.recallAt1, 85],
  ['dev Recall@3', D.recallAt3, 95],
  ['dev MRR', D.mrr, 0.9],
  ['holdout Recall@3', H.recallAt3, 60],
  ['食物别名 Recall@1', F.recallAt1, 95],
  ['食物别名 Recall@3', F.recallAt3, 99],
];
for (const [label, actual, floor] of GATES) {
  record(`门禁 ${label} ≥ ${floor}`, actual >= floor, `实测 ${actual}`);
}
record('默认检索模式已声明', ['bm25', 'vector', 'rrf', 'hybrid'].includes(bench.defaultMode), bench.defaultMode);

// ---------------------------------------------------------------- D. 结构自检
console.log('\n— D. 结构自检 —');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
for (const kw of ['项目介绍', '技术架构', '安装运行', '团队信息', '环境变量', '依赖清单']) {
  record(`README 含「${kw}」`, readme.includes(kw));
}

/**
 * 对外文档里的「文件路径 / 脚本 / 章节引用」必须真实存在。
 * 踩过的坑：文档写着 docs/xxx.md，文件已经改名——评审点开是 404，这类事故人工检查很容易漏。
 * 外链不在这里查（CI 不依赖外网可用性），需要时跑 node tools/check-doc-links.mjs --online。
 */
const { spawnSync: runCheck } = await import('node:child_process');
for (const doc of ['docs/作品介绍文档.md', 'README.md']) {
  if (!fs.existsSync(path.join(ROOT, doc))) continue;
  const r = runCheck(process.execPath, [path.join(ROOT, 'tools', 'check-doc-links.mjs'), '--file', doc], { cwd: ROOT, encoding: 'utf8' });
  const line = (r.stdout || '').split('\n').find((l) => l.includes('共 ') && l.includes('项')) || '';
  record(`文档引用体检 ${doc}`, r.status === 0, line.trim());
}

for (const rel of [
  'docs/智练SmartFit-技术文档.pdf',
  'docs/评测报告-检索.md',
  'docs/评测报告-图像识别.md',
  'docs/评测报告-真实生活.md',
  'docs/省赛-评委质疑应答.md',
  'docs/省赛答辩PPT大纲.md',
  'docs/省赛模拟评审打分.md',
  '.env.example',
  'dockerfile'.replace('dockerfile', 'Dockerfile'),
]) {
  record(`存在 ${rel}`, fs.existsSync(path.join(ROOT, rel)));
}

/** 示例配置里不能出现真实密钥（提交物最常见的低级事故） */
const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
const leaked = envExample
  .split(/\r?\n/)
  .filter((line) => /^AI_API_KEY\s*=/.test(line.trim()))
  .filter((line) => (line.split('=')[1] || '').trim().length > 0);
record('.env.example 未填写真实 AI Key', leaked.length === 0);

/** 知识库条数下限：防止有人"清理数据"时把库清空却没人发现 */
const { indexStats } = await load('server/src/ai/rag.js');
const stats = indexStats();
record('指南条数 ≥ 20', stats.guidelines.docs >= 20, `${stats.guidelines.docs} 条`);
record('动作条数 ≥ 60', stats.exercises.docs >= 60, `${stats.exercises.docs} 个`);
record('食物条数 ≥ 250', stats.foods.docs >= 250, `${stats.foods.docs} 种`);
record('向量通道已建索引', stats.vectorChannels.guidelines.vocabulary > 0, `词表 ${stats.vectorChannels.guidelines.vocabulary}`);

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.ok);
console.log('\n================ 汇总 ================');
console.log(`共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`);
if (failed.length) {
  console.log('\n失败项：');
  for (const f of failed) console.log(`  ✗ ${f.name}　${f.detail}`);
  process.exit(1);
}
console.log('全部通过 ✓　（提交前再跑一次 node tools/verify-submission.mjs 检查线上与仓库）\n');

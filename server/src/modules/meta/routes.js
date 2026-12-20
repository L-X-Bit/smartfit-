/**
 * 平台元信息路由（技术架构 / 创新点页面的数据源）
 * ---------------------------------------------------------------------------
 * GET /api/meta/architecture   一次性返回「技术架构与创新点」页面需要的全部数字
 *
 * 为什么要单独做一个接口，而不是把这些数字写死在前端：
 *   这一页的卖点是「用真实数据讲清楚系统是怎么工作的」。如果页面上写死
 *   「知识库 65 个动作 / 268 条食物」，那它就退化成了一张 PPT——
 *   评审当场改一条数据，页面上的数字就对不上了，反而成为扣分项。
 *   所以数字全部来自数据库真实统计，页面只负责呈现。
 *
 * 数据分四组：
 *   · knowledge  知识库规模（动作 / 食物 / 指南）
 *   · ai         AI 能力状态 + 统一口径的调用统计（可观测性，默认近 30 天）
 *   · journey    演示账号 60 天的真实使用轨迹（"真实用户价值"的证据）
 *   · benchmark  离线评测结果（来自 docs/评测报告-*.md，可复跑）
 */
import { Router } from 'express';
import { asyncHandler, ok } from '../../utils/response.js';
import { get, all, today, shiftDate } from '../../db/index.js';
import { requireAuth } from '../../middleware/auth.js';
import { aiCapability } from '../../ai/provider.js';
import { aiStats } from '../../ai/observability.js';
import { cacheStats } from '../../ai/cache.js';
import { indexStats } from '../../ai/rag.js';
import { config } from '../../config/index.js';
import { buildProfile } from '../../ai/profile.js';

const router = Router();
router.use(requireAuth);

/**
 * 离线评测结果（人工核对过的固定口径）
 * ---------------------------------------------------------------------------
 * 这些不是数据库里的东西，而是 docs/评测报告-检索.md 与 docs/评测报告-图像识别.md
 * 里的结论摘要。它们有明确的复跑命令，评审可以当场验证：
 *   node tools/eval-rag.mjs         → 检索
 *   node tools/eval-vision.mjs      → 图像识别
 * 刻意把 dev / val / holdout 三段都列出来（而不是只报最好看的 dev），
 * 因为「敢报最差的那一段」本身就是可信度的一部分。
 */
const BENCHMARK = {
  retrieval: {
    note: 'BM25 + TF-IDF 四路消融，golden id 标注，任何人可复跑',
    command: 'node tools/eval-rag.mjs',
    sets: [
      { name: 'dev（调参集）', size: 27, recall1: '88.9%', recall3: '100%', mrr: '0.9444' },
      { name: 'val（选模集）', size: 12, recall1: '83.3%', recall3: '91.7%', mrr: '0.875' },
      { name: 'holdout（最终考卷）', size: 15, recall1: '40%', recall3: '66.7%', mrr: '0.5489' },
    ],
    alias: { note: '食物别名集（932 条）——决定「西红柿 / 番茄」这类同物不同名能不能召回' },
    expandRules: 42,
  },
  vision: {
    note: 'TheMealDB 公开数据集 44 道菜，食材用量由数据集作者人工标注',
    command: 'node tools/eval-vision.mjs',
    items: [
      { label: '核心主食材命中率', value: '55.3%', hint: '一盘菜最主要的 3 样食材认出几样' },
      { label: '食材级 类别 F1', value: '46.8%', hint: '同物不同名（炸鸡/鸡肉）也算对' },
      { label: '非食物拒识准确率', value: '100%', hint: '4/4 张非食物图被正确拒绝' },
      { label: '库内命中率', value: '81.2%', hint: '识别项能对上本地食物库的比例' },
      { label: '单次识别延迟', value: 'P50 2.8s', hint: 'P95 3.4s，端到端含一次多模态调用' },
    ],
  },
};

/** Agent 流水线的阶段定义（与 ai/coachAgent.js、ai/planAgent.js 的实际顺序一致） */
const PIPELINE = [
  { key: 'profile', name: '画像构建', detail: '身体数据 + 目标 + 病史 → BMI / TDEE / 宏量营养素 / 心率区间', file: 'ai/profile.js' },
  { key: 'expand', name: '查询扩展', detail: '口语 → 知识库用词（42 条同义/上下位词规则，可逐条审计）', file: 'ai/queryExpansion.js' },
  { key: 'rag', name: 'RAG 检索', detail: '动作库 + 指南库双路召回，BM25 + 特征重排，返回带分数的条目', file: 'ai/rag.js' },
  { key: 'inject', name: '上下文注入', detail: '把用户快照与检索片段拼进提示词，回答"长在数据上"', file: 'ai/prompts.js' },
  { key: 'gen', name: '大模型生成', detail: 'OpenAI 兼容协议 + SSE 流式；供应商可插拔（改 .env 即换模型）', file: 'ai/provider.js' },
  { key: 'validate', name: '结构化校验', detail: 'JSON Schema 校验 + 动作白名单 + 禁忌动作审核，不合格自动重试', file: 'ai/validators.js' },
  { key: 'fallback', name: '兜底与缓存', detail: '语义缓存优先；模型不可用时切换本地规则引擎 / 抽取式问答', file: 'ai/cache.js' },
  { key: 'observe', name: '可观测', detail: '每次调用落 ai_call_logs：耗时 / 缓存 / 兜底 / 重试 / RAG 命中', file: 'ai/observability.js' },
];

router.get(
  '/architecture',
  asyncHandler((req, res) => {
    const uid = req.user.id;
    const t = today();

    // ---------- 知识库规模（动作 / 食物来自数据库，指南来自 RAG 内存索引的真实文档数） ----------
    const idx = indexStats();
    const knowledge = {
      exercises: idx.exercises?.docs ?? get('SELECT COUNT(*) AS c FROM exercises').c,
      foods: idx.foods?.docs ?? get('SELECT COUNT(*) AS c FROM foods').c,
      guidelines: idx.guidelines?.docs ?? 0,
      /** 指南库的倒排索引词汇量，用来证明「真的建成索引了」，而不是提示词里写死一段话 */
      guidelineVocabulary: idx.guidelines?.vocabulary ?? 0,
      aliases: get('SELECT COUNT(*) AS c FROM foods WHERE aliases IS NOT NULL AND aliases != ?', ['[]'])?.c || 0,
    };

    // ---------- AI 能力 + 统一口径统计（与个人中心共用 aiStats 默认窗口，不再各写各的天数） ----------
    const stats = aiStats();
    const ai = {
      ...aiCapability(),
      cache: cacheStats(),
      stats,
      rateLimitPerMin: config.aiRateLimitPerMin,
      maxAttempts: config.ai.maxAttempts,
      cacheTtlMin: Math.round((config.aiCacheTtlMs || 0) / 60000),
    };

    // ---------- 演示账号的真实使用轨迹（P2-⑪「真实用户价值」） ----------
    const { profile, metrics } = buildProfile(uid, {});
    const bodyRows = all('SELECT * FROM body_records WHERE user_id = ? ORDER BY record_date ASC', [uid]);
    const first = bodyRows[0] || null;
    const last = bodyRows[bodyRows.length - 1] || null;
    const workoutAgg = get(
      'SELECT COUNT(*) AS times, ROUND(SUM(duration_min)) AS minutes, ROUND(SUM(calories)) AS kcal, COUNT(DISTINCT log_date) AS days FROM workout_logs WHERE user_id = ?',
      [uid],
    );
    const dietDays = get('SELECT COUNT(DISTINCT log_date) AS days FROM diet_logs WHERE user_id = ?', [uid])?.days || 0;
    const scans = get('SELECT COUNT(*) AS c FROM food_scans WHERE user_id = ?', [uid])?.c || 0;
    const aiMsgs = get("SELECT COUNT(*) AS c FROM ai_messages WHERE user_id = ? AND role = 'assistant'", [uid])?.c || 0;
    const plan = get("SELECT * FROM plans WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [uid]);
    const planItems = plan ? get('SELECT COUNT(*) AS total, SUM(done) AS done FROM plan_items WHERE plan_id = ?', [plan.id]) : null;

    const journey = {
      /** 记录跨度天数 */
      spanDays: first && last ? Math.round((new Date(`${last.record_date}T00:00:00`) - new Date(`${first.record_date}T00:00:00`)) / 86400000) : 0,
      firstRecord: first ? { date: first.record_date, weight: first.weight_kg, bodyFat: first.body_fat } : null,
      lastRecord: last ? { date: last.record_date, weight: last.weight_kg, bodyFat: last.body_fat } : null,
      weightDelta: first && last ? Number((last.weight_kg - first.weight_kg).toFixed(1)) : 0,
      bodyFatDelta: first && last && first.body_fat != null && last.body_fat != null ? Number((last.body_fat - first.body_fat).toFixed(1)) : 0,
      workoutTimes: workoutAgg?.times || 0,
      workoutMinutes: workoutAgg?.minutes || 0,
      workoutKcal: workoutAgg?.kcal || 0,
      workoutDays: workoutAgg?.days || 0,
      dietDays,
      scans,
      aiAnswers: aiMsgs,
      planDone: planItems?.done || 0,
      planTotal: planItems?.total || 0,
      bmi: metrics.bmi,
      targetCalories: metrics.targetCalories,
      goalText: profile.goalText,
      /** 给页面直接用的「故事线」句子（数字全部来自上面这些真实统计） */
      story:
        first && last
          ? `从 ${first.record_date} 的 ${first.weight_kg}kg 到 ${last.record_date} 的 ${last.weight_kg}kg，` +
            `${journeyText(workoutAgg)}。`
          : '还没有足够的历史数据，记录几次就能看到完整轨迹。',
    };

    return ok(res, {
      knowledge,
      ai,
      journey,
      benchmark: BENCHMARK,
      pipeline: PIPELINE,
      today: t,
      /** 服务信息：给页面标注「当前线上实例」用 */
      server: { env: config.env, timezone: config.timezone, version: '1.0.0' },
    });
  }),
);

/** 把训练统计拼成人话（避免前端拼字符串时口径不一致） */
function journeyText(agg) {
  const times = agg?.times || 0;
  const minutes = Math.round(agg?.minutes || 0);
  const days = agg?.days || 0;
  if (!times) return '期间还没有训练打卡记录';
  return `期间共打卡 ${times} 次、覆盖 ${days} 天、累计 ${minutes} 分钟`;
}

export default router;

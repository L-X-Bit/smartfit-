/**
 * AI 工具层（Function Calling / MCP Tools）
 * ===========================================================================
 * 国赛二轮评估的红条：官方评分细则里「MCP / 工具集成」单独占 4%，
 * 考察的是「是否通过 MCP 协议或 Function Calling 实现 AI 与外部工具/数据源的有效集成」。
 * 在此之前本项目的 8 个阶段全是**内部编排**（代码按固定顺序跑），模型并没有真正「调用工具」。
 *
 * 这里把平台的数据能力封装成一组**模型可自主调用的工具**：
 *
 *   query_user_profile     查这个人的身体档案与硬指标（BMI / TDEE / 目标热量 / 宏量营养素）
 *   search_food_calorie    按名字查食物库热量与三大营养素（支持「西红柿→番茄」这类别名）
 *   get_weekly_checkin     查最近 N 天的训练打卡统计（次数 / 天数 / 分钟 / 消耗 / 常练动作）
 *   get_body_trend         查最近 N 天的体重与体脂趋势（起止值 + 变化量）
 *   search_exercises       按部位 / 器械 / 关键词检索动作库（带禁忌提示）
 *
 * 三个设计要点：
 *
 * 1) **同一批工具，两种暴露方式**
 *    · Function Calling：把 TOOL_DEFS 作为 `tools` 传给大模型（OpenAI 兼容协议），
 *      模型自己决定调哪个、参数填什么，结果回填进上下文再生成答案；
 *    · MCP Server：tools/mcp-server.mjs 用同一份定义 + 同一份实现，通过 stdio JSON-RPC
 *      暴露成标准 Model Context Protocol 服务，任何 MCP 客户端（Claude Desktop 等）都能接入。
 *    这样「换一个宿主」不用重写业务逻辑，也避免两套实现算出不同数字。
 *
 * 2) **代码算数，模型编排**
 *    工具内部全是确定性查询与公式（MET、BMR、TDEE），大模型只负责「决定要不要查、查什么」。
 *    这和整个项目的「不把算术交给模型」原则一致。
 *
 * 3) **工具调用必须可解释**
 *    每个工具除了结构化 data，还返回一句 summary（例如「鸡胸肉：165 kcal/100g」），
 *    前端「Agent 思考过程」直接展示这句话 —— 评审能当场看到「模型调了哪个工具、拿到了什么」。
 *    任何工具失败都不抛异常，而是返回 { ok:false, error } 让模型自己决定改口或跳过。
 */
import { get, all, shiftDate, today } from '../db/index.js';
import { buildProfile } from './profile.js';
import { retrieveFoods, retrieveExercises } from './rag.js';

/** 把数字收敛成好读的形式（避免提示词里出现 165.3333333） */
const num = (v, digits = 0) => (v == null || Number.isNaN(Number(v)) ? null : Number(Number(v).toFixed(digits)));

// ============================================================================
// 工具 1：查用户档案（身体数据 + 硬指标）
// ============================================================================
function queryUserProfile({ userId }) {
  const { profile, metrics } = buildProfile(userId, {});
  const data = {
    gender: profile.genderText,
    age: profile.age,
    heightCm: profile.height,
    weightKg: profile.weight,
    bodyFat: profile.bodyFat,
    waistCm: profile.waist,
    restingHr: profile.restingHr,
    bmi: metrics.bmi,
    bmiLevel: metrics.bmiLevel,
    bmr: metrics.bmr,
    tdee: metrics.tdee,
    targetCalories: metrics.targetCalories,
    macros: metrics.macros,
    goal: profile.goalText,
    weeklyTarget: profile.daysPerWeek,
    conditions: profile.conditionText,
    trend: profile.recentTrendText || '暂无历史对比数据',
    sleep: profile.sleepText || '未记录',
  };
  const summary =
    `${data.gender} ${data.age} 岁 · ${data.weightKg}kg · BMI ${data.bmi}（${data.bmiLevel}）` +
    ` · 目标热量 ${data.targetCalories} kcal · 蛋白 ${data.macros.protein}g` +
    (data.conditions.length ? ` · 需回避：${data.conditions.join('、')}` : '');
  return { ok: true, data, summary };
}

// ============================================================================
// 工具 2：查食物热量（走 RAG 食物索引，天然支持别名）
// ============================================================================
function searchFoodCalorie({ name }) {
  const keyword = String(name || '').trim();
  if (!keyword) return { ok: false, error: '缺少食物名称参数 name' };

  const hits = retrieveFoods({ query: keyword, topK: 3 });
  if (!hits.length) {
    // 查不到时明确告诉模型「库内没有」，避免它编一个数字出来
    return { ok: true, data: { query: keyword, found: false, items: [] }, summary: `食物库未收录「${keyword}」，需按常识估算并说明来源` };
  }
  const items = hits.map((f) => ({
    name: f.name,
    category: f.category,
    kcalPer100g: f.kcal,
    protein: f.protein,
    fat: f.fat,
    carb: f.carb,
    portion: f.portion || null,
    score: f.score,
  }));
  const first = items[0];
  const summary =
    `${first.name}：${first.kcalPer100g} kcal/100g（蛋白 ${first.protein}g / 脂肪 ${first.fat}g / 碳水 ${first.carb}g）` +
    (items.length > 1 ? `；另有候选 ${items.slice(1).map((i) => i.name).join('、')}` : '');
  return { ok: true, data: { query: keyword, found: true, items }, summary };
}

// ============================================================================
// 工具 3：查打卡统计
// ============================================================================
function getWeeklyCheckin({ userId, days }) {
  const n = Math.min(30, Math.max(1, Number(days) || 7));
  const from = shiftDate(today(), -(n - 1));
  const logs = all(
    `SELECT log_date, exercise_name, category, duration_min, calories, intensity
     FROM workout_logs WHERE user_id = ? AND log_date >= ? ORDER BY log_date DESC`,
    [userId, from],
  );
  const dates = new Set(logs.map((l) => l.log_date));
  const totalMin = logs.reduce((s, l) => s + (l.duration_min || 0), 0);
  const totalKcal = logs.reduce((s, l) => s + (l.calories || 0), 0);

  // 常练动作 Top3（按出现次数）
  const counter = new Map();
  for (const l of logs) counter.set(l.exercise_name, (counter.get(l.exercise_name) || 0) + 1);
  const topExercises = [...counter.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, times]) => ({ name, times }));

  // 按周几分组，便于模型判断「训练节奏是否均衡」
  const byDate = [...dates].sort();

  const data = {
    range: { from, to: today(), days: n },
    times: logs.length,
    activeDays: dates.size,
    totalMinutes: Math.round(totalMin),
    totalKcal: Math.round(totalKcal),
    avgMinutesPerSession: logs.length ? Math.round(totalMin / logs.length) : 0,
    topExercises,
    dates: byDate,
    restDays: n - dates.size,
  };
  const summary =
    logs.length === 0
      ? `最近 ${n} 天没有打卡记录`
      : `最近 ${n} 天打卡 ${data.times} 次 / ${data.activeDays} 天 · 累计 ${data.totalMinutes} 分钟 · 消耗 ${data.totalKcal} kcal` +
        (topExercises.length ? ` · 常练：${topExercises.map((e) => e.name).join('、')}` : '');
  return { ok: true, data, summary };
}

// ============================================================================
// 工具 4：查身体趋势
// ============================================================================
function getBodyTrend({ userId, days }) {
  const n = Math.min(180, Math.max(7, Number(days) || 60));
  const from = shiftDate(today(), -n);
  const rows = all(
    `SELECT record_date, weight_kg, body_fat, muscle_kg, waist_cm, resting_hr
     FROM body_records WHERE user_id = ? AND record_date >= ? ORDER BY record_date ASC`,
    [userId, from],
  );
  if (!rows.length) return { ok: true, data: { found: false, points: [] }, summary: `最近 ${n} 天没有身体数据记录` };

  const first = rows[0];
  const last = rows[rows.length - 1];
  const data = {
    range: { from: first.record_date, to: last.record_date, requestedDays: n },
    points: rows.length,
    weight: { start: first.weight_kg, end: last.weight_kg, delta: num(last.weight_kg - first.weight_kg, 1) },
    bodyFat: first.body_fat != null && last.body_fat != null ? { start: first.body_fat, end: last.body_fat, delta: num(last.body_fat - first.body_fat, 1) } : null,
    restingHr: first.resting_hr != null && last.resting_hr != null ? { start: first.resting_hr, end: last.resting_hr, delta: last.resting_hr - first.resting_hr } : null,
    /** 只给首尾与中间采样，避免把上百行塞进提示词 */
    series: [first, ...rows.slice(1, -1).filter((_, i) => i % Math.max(1, Math.floor(rows.length / 6)) === 0), last].map((r) => ({
      date: r.record_date,
      weight: r.weight_kg,
      bodyFat: r.body_fat,
    })),
  };
  const summary =
    `${first.record_date} → ${last.record_date} 体重 ${first.weight_kg}→${last.weight_kg}kg（${data.weight.delta > 0 ? '+' : ''}${data.weight.delta}kg）` +
    (data.bodyFat ? ` · 体脂 ${first.body_fat}%→${last.body_fat}%（${data.bodyFat.delta > 0 ? '+' : ''}${data.bodyFat.delta}）` : '');
  return { ok: true, data, summary };
}

// ============================================================================
// 工具 5：检索动作库（带禁忌）
// ============================================================================
function searchExercises({ query, muscleGroup, equipment, topK }) {
  const q = String(query || '').trim();
  const k = Math.min(8, Math.max(1, Number(topK) || 4));
  // 结构化过滤交给 RAG 层：有部位 / 器械条件时优先走它，纯关键词也支持
  const hits = retrieveExercises({
    query: q || (muscleGroup ? muscleGroup : ''),
    equipment: equipment ? [String(equipment)] : [],
    topK: k,
  });
  const filtered = muscleGroup ? hits.filter((e) => (e.muscleGroup || '').includes(String(muscleGroup))) : hits;
  const items = (filtered.length ? filtered : hits).map((e) => ({
    id: e.id,
    name: e.name,
    category: e.category,
    muscleGroup: e.muscleGroup,
    equipment: e.equipment,
    difficulty: e.difficulty,
    met: e.met,
    cautions: e.cautions || '',
  }));
  if (!items.length) return { ok: true, data: { found: false, items: [] }, summary: `动作库未找到匹配「${q || muscleGroup || '任何'}」的动作` };
  const summary = `命中 ${items.length} 个动作：${items.slice(0, 4).map((i) => `${i.name}（${i.muscleGroup}）`).join('、')}`;
  return { ok: true, data: { found: true, items }, summary };
}

// ============================================================================
// 工具注册表（Function Calling 与 MCP 共用同一份定义）
// ============================================================================
/**
 * 每个工具：
 *   name        模型看到的函数名（snake_case，OpenAI 规范要求）
 *   description 什么时候该调用它 —— 这句话质量直接决定模型会不会用对，要写清触发条件
 *   parameters  JSON Schema（OpenAI 与 MCP 的 inputSchema 结构一致）
 *   run(args, ctx) 具体实现，同步函数，返回 { ok, data, summary } 或 { ok:false, error }
 */
export const TOOLS = {
  query_user_profile: {
    name: 'query_user_profile',
    description:
      '查询当前用户的身体档案与由公式算出的硬指标：性别、年龄、身高体重、体脂、BMI、基础代谢 BMR、每日总消耗 TDEE、目标热量、蛋白/碳水/脂肪目标、训练目标、每周训练天数、需要回避的伤病禁忌、近期体重趋势。' +
      '凡是回答涉及"我该吃多少/练多少/我的情况怎么样"这类需要用户实时身体数据的问题，都应先调用本工具，不要凭记忆猜测。',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '一句话说明为什么需要查这个（便于展示推理过程）' },
      },
      required: [],
    },
    run: (args, ctx) => queryUserProfile({ userId: ctx.userId }),
  },

  search_food_calorie: {
    name: 'search_food_calorie',
    description:
      '按食物名称查询本地食物库（268 条，支持「西红柿→番茄」「土豆→马铃薯」这类别名）的热量、蛋白质、脂肪、碳水（每 100g）与常见份量。' +
      '当用户问到某种食物多少卡路里、能否吃、如何替换时调用。查不到会明确返回未收录，此时应按常识估算并说明。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '食物名称，例如「鸡胸肉」「米饭」「牛油果」' },
      },
      required: ['name'],
    },
    run: (args) => searchFoodCalorie(args || {}),
  },

  get_weekly_checkin: {
    name: 'get_weekly_checkin',
    description:
      '查询最近 N 天（默认 7 天，最多 30 天）的训练打卡统计：打卡次数、有效训练天数、累计分钟、累计消耗热量、平均单次时长、最常练的 3 个动作、休息天数。' +
      '当用户问到"我最近练得怎么样/这周够不够/为什么没效果"时调用，用真实打卡数据回答而不是空泛鼓励。',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 30, description: '统计最近多少天，默认 7' },
      },
      required: [],
    },
    run: (args, ctx) => getWeeklyCheckin({ userId: ctx.userId, days: args?.days }),
  },

  get_body_trend: {
    name: 'get_body_trend',
    description:
      '查询最近 N 天（默认 60 天）的体重 / 体脂 / 静息心率趋势，返回起始值、当前值、变化量以及采样序列。' +
      '当用户问到"平台期""体重没变化""减了多少"这类需要看长期趋势的问题时调用，不要只用最新一条数据下结论。',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 7, maximum: 180, description: '回看多少天，默认 60' },
      },
      required: [],
    },
    run: (args, ctx) => getBodyTrend({ userId: ctx.userId, days: args?.days }),
  },

  search_exercises: {
    name: 'search_exercises',
    description:
      '检索本地动作库（65 个标准动作）：按关键词、目标肌群或器械筛选，返回动作名称、类别、肌群、器械、难度、MET 与**禁忌注意事项**。' +
      '当需要给出具体动作推荐时必须调用本工具，只能从返回结果里挑动作，不得凭空发明动作名。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，例如「深蹲」「核心」「居家」' },
        muscleGroup: { type: 'string', description: '目标肌群，例如「腿」「背」「核心」「胸」「肩」「臀」' },
        equipment: { type: 'string', description: '器械条件，例如「徒手」「哑铃」「弹力带」' },
        topK: { type: 'integer', minimum: 1, maximum: 8, description: '返回条数，默认 4' },
      },
      required: [],
    },
    run: (args) => searchExercises(args || {}),
  },
};

/** OpenAI 兼容协议的 tools 参数（直接塞进请求体） */
export function openaiToolDefs() {
  return Object.values(TOOLS).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** MCP 协议的 tools/list 结果（MCP 用 inputSchema 而不是 parameters） */
export function mcpToolDefs() {
  return Object.values(TOOLS).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters,
  }));
}

/**
 * 执行一个工具调用
 * ---------------------------------------------------------------------------
 * 永远不抛异常：把异常装成 { ok:false, error } 返回给模型，
 * 让模型自己决定「换个参数再试」还是「直接回答并说明查不到」。
 * 上层记录耗时用于「Agent 思考过程」面板。
 */
export function executeTool(name, args, ctx = {}) {
  const started = Date.now();
  const tool = TOOLS[name];
  if (!tool) {
    return { name, args, ok: false, error: `未知工具：${name}`, summary: `未知工具：${name}`, ms: 0 };
  }
  try {
    const parsed = typeof args === 'string' ? safeJson(args) : args || {};
    const result = tool.run(parsed, ctx);
    return {
      name,
      args: parsed,
      ok: result.ok !== false,
      data: result.data,
      summary: result.summary || '',
      error: result.error || null,
      ms: Date.now() - started,
    };
  } catch (err) {
    return { name, args, ok: false, error: String(err?.message || err), summary: `工具执行失败：${err?.message || err}`, ms: Date.now() - started };
  }
}

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/**
 * 把工具结果拼成给模型看的上下文片段
 * 注意：只放 data 的 JSON + summary，不放内部字段，控制提示词长度
 */
export function buildToolContext(calls = []) {
  if (!calls.length) return '';
  const parts = ['【工具查询结果（由系统函数实时查询，可直接采信）】'];
  for (const c of calls) {
    if (!c.ok) {
      parts.push(`- ${c.name}(${JSON.stringify(c.args)}) → 调用失败：${c.error}（回答时请说明该数据暂时查不到，不要编造）`);
      continue;
    }
    parts.push(`- ${c.name}(${JSON.stringify(c.args)}) → ${JSON.stringify(c.data)}`);
  }
  return parts.join('\n');
}

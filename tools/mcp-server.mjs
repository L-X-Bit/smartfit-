#!/usr/bin/env node
/**
 * 智练 SmartFit · MCP Server（Model Context Protocol）
 * ===========================================================================
 * 国赛二轮评估指出官方评分细则里「MCP / 工具集成」单列 4%，
 * 考察「是否通过 MCP 协议或 Function Calling 实现 AI 与外部工具/数据源的有效集成」。
 *
 * 本项目做了**两条腿**：
 *   ① Function Calling —— AI 教练内部把 5 个工具交给大模型，模型自主决定调用（见 server/src/ai/tools.js）；
 *   ② MCP Server     —— 本文件，把**同一批工具、同一份实现**通过标准 MCP 协议暴露出去，
 *                        任何 MCP 宿主（Claude Desktop、Cursor、自研 Agent…）都能直接接上。
 *
 * 为什么"同一批工具两种暴露"很重要：
 *   如果给 MCP 再写一套查询 SQL，两份实现迟早算出不一样的数字（评审一比对就露馅）。
 *   这里只 import ../server/src/ai/tools.js 的 TOOLS 定义与 executeTool，零重复实现。
 *
 * 协议要点（实现遵循 MCP 2024-11-05 版）：
 *   · 传输：stdio，**每行一个 JSON-RPC 2.0 对象**（不支持 batch，够用且简单）；
 *   · 生命周期：initialize → (notifications/initialized) → tools/list / tools/call …
 *   · tools/list 用 inputSchema（JSON Schema），与 OpenAI 的 parameters 结构一致，
 *     所以 tools.js 里只需要维护一份 parameters。
 *   · tools/call 返回 { content: [{ type:'text', text }] }，失败时加 isError:true
 *     （MCP 规范要求工具执行失败也走正常响应 + isError，而不是 JSON-RPC error）。
 *
 * 用法：
 *   node tools/mcp-server.mjs                    # 启动 stdio 服务（给 MCP 宿主用）
 *   node tools/mcp-server.mjs --user demo        # 指定绑定哪个用户的数据（默认 demo）
 *   node tools/mcp-server.mjs --list             # 只打印工具清单（人看，不启服务）
 *   node tools/mcp-server.mjs --selftest         # 每个工具跑一次，验证 DB 与实现是否正常
 *
 * 接到 Claude Desktop 的配置（claude_desktop_config.json）：
 *   {
 *     "mcpServers": {
 *       "smartfit": {
 *         "command": "node",
 *         "args": ["D:/李嘉鑫/用户目录/桌面/传智杯/tools/mcp-server.mjs", "--user", "demo"]
 *       }
 *     }
 *   }
 */
import readline from 'node:readline';
import { get } from '../server/src/db/index.js';
import { TOOLS, mcpToolDefs, executeTool } from '../server/src/ai/tools.js';

/**
 * 关键：把 stdout 留给 JSON-RPC，其他一切输出走 stderr。
 * 被 import 的模块（db / rag / profile）里有 console.log 风格的调试输出，
 * 一旦漏到 stdout，MCP 宿主会因为「收到非法 JSON」直接判定服务不可用。
 */
const realStdoutWrite = process.stdout.write.bind(process.stdout);
for (const level of ['log', 'info', 'debug', 'warn']) {
  // eslint-disable-next-line no-console
  console[level] = (...args) => console.error(...args);
}

// ---------------------------------------------------------------- 参数与上下文
const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? def : argv[i + 1];
};
const USERNAME = argOf('user', 'demo');
const SERVER_INFO = { name: 'smartfit-mcp', version: '1.0.0' };
const PROTOCOL_VERSION = '2024-11-05';

/** 解析用户：MCP 客户端不带登录态，所以用启动参数固定绑一个演示账号 */
function resolveUser(username) {
  const user = get('SELECT id, username, nickname FROM users WHERE username = ?', [username]);
  if (!user) {
    // 数据库还没初始化时给出明确提示，而不是让每个工具都静默失败
    throw new Error(`找不到用户 ${username}，请先执行 npm run init:db 初始化演示数据`);
  }
  return user;
}

// ---------------------------------------------------------------- JSON-RPC 基础
function send(message) {
  realStdoutWrite(`${JSON.stringify(message)}\n`);
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

/** 每个方法的实现：返回 result 对象；抛错则自动转成 JSON-RPC error */
const handlers = {
  initialize() {
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions:
        '智练 SmartFit 的健康数据工具集。可用于查询用户身体档案与硬指标、食物库热量、训练打卡统计、身体趋势、动作库。' +
        '回答健康问题前建议先调用 query_user_profile 获取真实数据，不要臆测。',
    };
  },

  ping() {
    return {};
  },

  'tools/list'() {
    return { tools: mcpToolDefs() };
  },

  'tools/call'(params) {
    const name = params?.name;
    const args = params?.arguments || {};
    if (!TOOLS[name]) {
      // 未知工具按 JSON-RPC 错误返回（协议层问题），与"工具执行失败"区分开
      const err = new Error(`未知工具：${name}`);
      err.code = -32602;
      throw err;
    }
    const user = resolveUser(USERNAME);
    const result = executeTool(name, JSON.stringify(args), { userId: user.id });
    const text = result.ok
      ? JSON.stringify({ summary: result.summary, data: result.data }, null, 2)
      : JSON.stringify({ error: result.error, summary: result.summary }, null, 2);
    return {
      content: [{ type: 'text', text }],
      isError: !result.ok,
    };
  },

  'resources/list'() {
    return { resources: [] };
  },

  'prompts/list'() {
    return { prompts: [] };
  },
};

/** 通知类消息（无 id）不需要响应 */
const NOTIFICATIONS = new Set(['notifications/initialized', 'notifications/cancelled', 'initialized']);

async function handleMessage(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    replyError(null, -32700, 'Parse error：不是合法 JSON');
    return;
  }
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    replyError(msg?.id ?? null, -32600, 'Invalid Request');
    return;
  }
  const { method, id } = msg;
  if (NOTIFICATIONS.has(method)) return; // 通知不回包

  const handler = handlers[method];
  if (!handler) {
    if (id !== undefined) replyError(id, -32601, `Method not found: ${method}`);
    return;
  }
  try {
    const result = await handler(msg.params);
    if (id !== undefined) reply(id, result);
  } catch (err) {
    if (id === undefined) return;
    replyError(id, err.code || -32603, err.message || 'Internal error');
  }
}

// ---------------------------------------------------------------- 命令行辅助模式
if (argv.includes('--list')) {
  // 人道阅读：给 README / 答辩现场演示「我们有哪些工具」用
  const lines = [`智练 SmartFit · MCP 工具清单（共 ${Object.keys(TOOLS).length} 个）`, ''];
  for (const t of Object.values(TOOLS)) {
    lines.push(`· ${t.name}`);
    const props = Object.keys(t.parameters?.properties || {});
    lines.push(`  参数：${props.length ? props.join(', ') : '无'}`);
    lines.push(`  说明：${t.description.split('。')[0]}。`);
  }
  realStdoutWrite(`${lines.join('\n')}\n`);
  process.exit(0);
}

if (argv.includes('--selftest')) {
  // 自检：每个工具真跑一次，出问题立刻暴露（CI 里可选跑）
  let user;
  try {
    user = resolveUser(USERNAME);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  }
  console.error(`内省用户：${user.nickname}（${user.username}, id=${user.id}）`);
  const samples = {
    query_user_profile: {},
    search_food_calorie: { name: '鸡胸肉' },
    get_weekly_checkin: { days: 7 },
    get_body_trend: { days: 60 },
    search_exercises: { query: '深蹲', topK: 3 },
  };
  let failed = 0;
  for (const t of Object.values(TOOLS)) {
    const r = executeTool(t.name, JSON.stringify(samples[t.name] || {}), { userId: user.id });
    console.error(`${r.ok ? '✓' : '✗'} ${t.name}　${r.ms}ms　${r.summary || r.error}`);
    if (!r.ok) failed += 1;
  }
  console.error(failed ? `\n${failed} 个工具失败` : '\n全部工具可用 ✓');
  process.exit(failed ? 1 : 0);
}

// ---------------------------------------------------------------- 启动 stdio 服务
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  handleMessage(trimmed).catch((err) => console.error('[mcp] 处理失败：', err));
});
rl.on('close', () => process.exit(0));

console.error(`[mcp] 智练 SmartFit MCP Server 已启动（stdio · ${PROTOCOL_VERSION} · 用户 ${USERNAME} · ${Object.keys(TOOLS).length} 个工具）`);

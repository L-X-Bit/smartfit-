# MCP 与工具集成（Function Calling）

> 对应国赛官方评分细则中「MCP / 工具集成」一项（AI 技术深度内**单列 4%**）。
> 考察表述：*"是否通过 MCP 协议或 Function Calling 实现 AI 与外部工具/数据源的有效集成"*。

---

## 一、改进前的问题（为什么不达标）

在这之前，AI 教练的链路是**"代码按固定顺序跑，模型被动接收"**：

```
代码：构建画像 → 查询扩展 → RAG 检索 → 拼上下文 → 调模型生成
模型：只负责最后一步"写"，全程没有发起过任何一次查询
```

看起来有 8 个阶段，但**模型从来没有"调用过工具"**——它只是被喂了一段很长的提示词。
按评分细则的口径，这属于"内部编排"，不是"AI 与外部工具/数据源的有效集成"。

---

## 二、改进后：两条腿，同一份实现

### ① Function Calling（AI 教练内部）

把平台的数据能力注册成 5 个函数，用 OpenAI 兼容协议的 `tools` 参数交给模型：

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `query_user_profile` | 查身体档案与硬指标（BMI / BMR / TDEE / 目标热量 / 宏量营养素 / 伤病禁忌） | — |
| `search_food_calorie` | 查食物库热量与三大营养素（268 条，支持"西红柿→番茄"别名） | `name` |
| `get_weekly_checkin` | 查最近 N 天打卡统计（次数 / 天数 / 分钟 / 消耗 / 常练动作） | `days` |
| `get_body_trend` | 查体重体脂趋势（起止值 + 变化量 + 采样序列） | `days` |
| `search_exercises` | 检索动作库（带禁忌注意事项） | `query` / `muscleGroup` / `equipment` / `topK` |

**流程**（`server/src/ai/coachAgent.js#runToolPhase`）：

```
用户提问
  ↓ ① 轻量门控 looksLikeDataQuestion()：明显是纯方法论问题就跳过工具阶段（保住首字延迟）
  ↓ ② 模型调用（tools + tool_choice:auto）→ 模型返回 tool_calls
  ↓ ③ 我们真的执行工具（查数据库，确定性查询，不让模型算数）
  ↓ ④ 工具结果回填成 role:"tool" 消息 → 最多 2 跳（可配 AI_TOOL_MAX_HOPS）
  ↓ ⑤ 工具结果与原 RAG 上下文合并 → 流式生成最终回答
```

**三个工程约束**（评审可能会问"模型乱调用怎么办"）：

| 约束 | 做法 | 位置 |
|---|---|---|
| **有界** | 最多 2 跳，每跳最多 3 个调用；`AI_TOOL_MAX_HOPS=0` 可整体关闭 | `config.ai.toolMaxHops` |
| **可降级** | 供应商不支持 `tools`（400）→ 自动摘掉 tools 重试，退化为普通问答；工具阶段任何异常只记日志，不影响主链路 | `provider.js#chatComplete` 的 400 自适应 |
| **可解释** | 每次调用记录 `name / args / summary / ms`，随 SSE `tool` 事件实时推给前端 | 教练页「Agent 思考过程」第 3 步 |

**界面证据**（AI 教练 → 提问后展开「Agent 思考过程」）：

```
3 工具调用（Function Calling）  2 次
  search_food_calorie({"name":"鸡胸肉"}) → 鸡胸肉（熟）：133 kcal/100g（蛋白 24.6g / 脂肪 2.5g / 碳水 0.6g）   3ms
  search_food_calorie({"name":"米饭"})   → 米饭（熟）：116 kcal/100g（蛋白 2.6g / 脂肪 0.3g / 碳水 25.9g）     1ms
```

这一步与上面的「查询扩展」「RAG 检索」有本质区别：
**上面两步是代码按固定顺序跑的，这一步是模型自己决定"要不要查、查哪个、参数填什么"。**

### ② MCP Server（对外标准协议）

`tools/mcp-server.mjs` 把**同一批工具、同一份实现**通过标准 MCP 协议暴露：

```bash
npm run mcp:list    # 打印 5 个工具清单（人看）
npm run mcp:test    # 每个工具真跑一次，验证 DB 与实现（CI 可跑）
npm run mcp         # 启动 stdio 服务（给 MCP 宿主用）
node tools/mcp-server.mjs --user demo   # 指定绑定哪个用户的数据
```

**协议实现**（MCP 2024-11-05 版，stdio 传输，每行一个 JSON-RPC 2.0 对象）：

| 方法 | 返回 |
|---|---|
| `initialize` | `{ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo }` |
| `notifications/initialized` | 通知，不回包 |
| `tools/list` | `[{ name, description, inputSchema }]`（inputSchema 与 OpenAI 的 parameters 同源） |
| `tools/call` | `{ content: [{ type: "text", text }], isError }` —— 工具执行失败走 `isError:true` 而非 JSON-RPC error（符合规范） |
| `ping` / `resources/list` / `prompts/list` | 最小实现，便于宿主探活 |

**接入 Claude Desktop**（`claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "smartfit": {
      "command": "node",
      "args": ["D:/李嘉鑫/用户目录/桌面/传智杯/tools/mcp-server.mjs", "--user", "demo"]
    }
  }
}
```

**两条腿为什么重要**：如果给 MCP 再写一套 SQL，两份实现迟早算出不一样的数字（评审一比对就露馅）。
这里只 `import` 同一个 `server/src/ai/tools.js`，零重复实现。

### ③ 一个容易被忽略的工程细节

MCP 走 stdio，**stdout 只能输出 JSON-RPC**。
而被 `import` 的模块（`db` / `rag` / `profile`）里有调试输出——漏一行到 stdout，宿主就会因为"收到非法 JSON"判定服务不可用。
所以 `mcp-server.mjs` 启动第一件事就是把 `console.log/info/debug/warn` 全部重定向到 stderr，并用 `process.stdout.write` 的原引用发协议包。

---

## 三、怎么验证（三条命令，离线可跑）

```bash
# 1. 工具实现自检（不需要 API Key，不花额度）
npm run mcp:test
#   ✓ query_user_profile   4ms  男 25 岁 · 75.4kg · BMI 23.8（正常） · 目标热量 2258 kcal · 蛋白 181g
#   ✓ search_food_calorie 76ms  鸡胸肉（熟）：133 kcal/100g（蛋白 24.6g / 脂肪 2.5g / 碳水 0.6g）
#   ✓ get_weekly_checkin   3ms  最近 7 天打卡 22 次 / 7 天 · 累计 743 分钟 · 消耗 3524 kcal
#   ✓ get_body_trend       1ms  2026-10-06 → 2026-12-05 体重 78.6→75.4kg（-3.2kg）
#   ✓ search_exercises     2ms  命中 3 个动作：哑铃高脚杯深蹲（腿）、杠铃深蹲（腿）、徒手深蹲（腿）

# 2. MCP 协议手测（stdio JSON-RPC）
echo '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node tools/mcp-server.mjs

# 3. Function Calling 真跑（需要 API Key，会花一次调用额度）
#    打开线上站 → AI 健身教练 → 问「我今天吃了 200 克鸡胸肉和一碗米饭，大概多少卡路里？」
#    展开回答下方的「Agent 思考过程」→ 第 3 步应出现两次 search_food_calorie 调用
```

**线上实测结果**（2026-12-05）：

| 提问 | 工具调用 | 耗时 | 回答里的数字来源 |
|---|---|---|---|
| "我今天吃了 200 克鸡胸肉和一碗米饭，大概多少卡路里？" | `search_food_calorie` × 2 | 2.6s | 133×2=266 kcal + 116×1.5=174 kcal = 440 kcal，**全部来自食物库**，不是模型估的 |
| "我这周练得够不够？接下来该练什么？" | `get_weekly_checkin` + `query_user_profile` + `search_exercises` × 3 | 3.3s | 22 次 / 743 分钟 / 3524 kcal / 睡眠 6.8h，**全部来自数据库** |

---

## 四、诚实的边界

1. **工具阶段会增加延迟**。多一次（或两次）模型调用，首字从 <1s 变成约 2~3s。
   缓解：① 明显不需要查数据的问题（纯方法论）直接跳过工具阶段；② 前端在工具执行时实时显示
   「正在思考并查询你的真实数据…」与工具返回结果，用户看到的是"在干活"而不是"卡住了"。
2. **单跳最多 3 个调用**是有意的取舍。模型偶尔想把 6 种食物一次查完，我们会截断——
   宁可让它在下一跳继续，也不让一次请求的延迟失控。
3. **MCP 服务不内置鉴权**。它是本地 stdio 进程，信任边界就是"能在这台机器上起进程的人"；
   如果要暴露成远程 HTTP MCP，必须另加令牌与限流（`server/src/middleware/common.js#rateLimit` 可复用）。
4. **我们实现了 Function Calling 与 MCP 两种"暴露方式"**，但没有接入第三方 MCP 生态的工具
   （如网页搜索、地图）。取舍理由：健康数据类工具必须走本项目自己的数据库与校验链，
   接外部工具反而会引入不可控的数据来源。

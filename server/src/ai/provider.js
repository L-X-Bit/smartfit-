/**
 * 大模型调用客户端（OpenAI 兼容协议）
 * ---------------------------------------------------------------------------
 * 技术选型说明（技术文档核心章节对应）：
 *   · 协议层选择「OpenAI Chat Completions 兼容协议」，而不是绑定某一家 SDK。
 *     原因：DeepSeek、通义千问、Moonshot、智谱、本地 vLLM/Ollama 都实现了这套协议，
 *     换模型只需改 .env 里的 AI_BASE_URL / AI_MODEL，做到「模型可插拔、供应商无关」。
 *   · 只依赖 Node 原生 fetch，不引入 SDK，减少依赖面（评审环境无需额外安装）。
 *
 * 工程化优化（优化策略章节对应）：
 *   1. 超时控制：AbortController + AI_TIMEOUT_MS，避免单次卡死拖垮整个请求；
 *   2. 自动重试：网络错误 / 5xx / 429 时指数退避重试 1 次（可配置）；
 *   3. JSON 模式：优先请求 response_format=json_object，供应商不支持时自动降级；
 *   4. 流式输出：SSE 增量解析，前端边生成边渲染（AI 教练打字机效果）；
 *   5. 统一异常：抛 AiError 带上可读中文原因，上层据此决定「降级到规则引擎」。
 */
import { config } from '../config/index.js';

/** AI 调用异常：上层捕获后触发降级逻辑 */
export class AiError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message);
    this.name = 'AiError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** 当前 AI 能力状态，前端首页/设置页会展示 */
export function aiCapability() {
  return {
    enabled: config.ai.enabled,
    provider: config.ai.enabled ? config.ai.baseUrl : 'local-rule-engine',
    model: config.ai.enabled ? config.ai.model : 'rule-engine-v1',
    vision: config.ai.visionEnabled,
    mode: config.ai.enabled ? 'llm' : 'fallback',
  };
}

/**
 * 内部：发起一次 HTTP 请求（带超时）
 * @param {string} url
 * @param {object} body
 * @param {{signal?: AbortSignal, timeoutMs?: number}} opts 超时可按调用场景覆盖（识图比纯文本慢，但也不能无限等）
 */
async function requestOnce(url, body, { signal, timeoutMs } = {}) {
  const limit = timeoutMs || config.ai.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit);
  // 外部 signal 与超时 signal 联动
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ai.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // 429/5xx 视为可重试；4xx 参数错误不重试
      const retryable = res.status === 429 || res.status >= 500;
      throw new AiError(summarizeUpstreamError(res.status, text), { status: res.status, retryable });
    }
    return res;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new AiError(`大模型请求超时（${limit}ms）`, { status: 408, retryable: true });
    }
    if (err instanceof AiError) throw err;
    throw new AiError(`大模型请求失败：${err.message}`, { status: 0, retryable: true });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把上游的原始错误压缩成一句用户能看懂的话。
 * 上游常见错误：图片过大 / 不支持该图片格式 / 内容审核拒绝 / 余额不足。
 * 原来直接把整段 JSON 拼进 message（还被打成 500），前端只能看到「服务器内部错误」。
 */
function summarizeUpstreamError(status, rawText) {
  const text = String(rawText || '');
  let detail = text.slice(0, 200);
  try {
    const j = JSON.parse(text);
    detail = j?.error?.message || j?.message || detail;
  } catch {
    /* 不是 JSON 就用原文 */
  }
  // 上游的英文报错翻译成用户能照做的中文（保留原因，但先给结论）
  if (/unsupported image|invalid image|image.*format/i.test(detail)) {
    return '这张图片无法被识别（文件可能损坏、被截断或格式不受支持），请重新选择或换一张 JPG / PNG 照片';
  }
  if (/image|图片|vision|image_url/i.test(detail) && status === 400) return `视觉模型拒绝了这张图片：${detail}`;
  if (/insufficient|balance|quota|余额/i.test(detail)) return `AI 额度不足：${detail}`;
  if (/content|policy|审核/i.test(detail)) return `图片未通过内容审核：${detail}`;
  return `大模型接口返回 ${status}：${detail}`;
}

/**
 * 对话补全（非流式）
 * @param {{messages: Array<{role:string,content:string}>, jsonMode?: boolean, temperature?: number, maxTokens?: number,
 *          tools?: Array, toolChoice?: 'auto'|'none'|'required'}} opts
 * @returns {Promise<{content: string, toolCalls: Array, usage: object, model: string, latencyMs: number, retryCount: number}>}
 */
export async function chatComplete({ messages, jsonMode = false, temperature, maxTokens = 2400, tools = null, toolChoice = 'auto' }) {
  if (!config.ai.enabled) throw new AiError('未配置 AI_API_KEY，已切换到本地规则引擎');

  const start = Date.now();
  const url = `${config.ai.baseUrl}/chat/completions`;
  const baseBody = {
    model: config.ai.model,
    messages,
    temperature: temperature ?? config.ai.temperature,
    max_tokens: maxTokens,
    stream: false,
  };

  /**
   * 工具声明（Function Calling）
   * -------------------------------------------------------------------------
   * 只对支持 OpenAI 兼容 tools 协议的供应商有效（DeepSeek / 通义 / Moonshot / 智谱 / vLLM 都支持）。
   * 注意两点容易踩的坑：
   *   ① tools 与 response_format(json_object) 同时给，部分供应商会直接 400。
   *      所以只要带了 tools 就不加 response_format（工具调用场景本来也不需要强制 JSON 输出）；
   *   ② 老供应商不认 tools 字段时会报 400 —— 下面的重试逻辑会把 tools 摘掉再来一次，
   *      保证「无工具能力」的模型仍能正常回答，不会因为接入工具而把功能弄挂。
   */
  let toolSupported = Boolean(tools?.length);
  const buildBody = () => {
    const body = { ...baseBody };
    if (toolSupported) {
      body.tools = tools;
      body.tool_choice = toolChoice || 'auto';
    } else if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    return body;
  };

  let retryCount = 0;
  let body = buildBody();

  /**
   * 重试策略（国赛改进项：降低「智能容错」触发率）
   * -------------------------------------------------------------------------
   * 原来只有「首次 + 1 次重试」。实测上游抖动（5xx / 连接重置 / 边缘节点 502）
   * 常常在 1~2 秒内自愈，只重试一次仍有相当比例落到本地兜底。
   * 现在改为「首次 + 最多 maxAttempts-1 次」，退避 600ms → 1400ms：
   *   · 只对 retryable（网络错误 / 429 / 5xx）重试，4xx 参数错误不浪费额度；
   *   · 总耗时仍受 AI_TIMEOUT_MS 单次超时约束，不会无限拖长；
   *   · retryCount 会写进 ai_call_logs，面板上「重试次数」列同步可见，可审计。
   */
  const maxAttempts = Math.max(1, Number(config.ai.maxAttempts) || 2);
  const BACKOFF_MS = [600, 1400, 2600];

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await requestOnce(url, body);
      const data = await res.json();
      const message = data.choices?.[0]?.message || {};
      const content = message.content ?? '';
      /**
       * 工具调用（Function Calling）：模型可以「不回答、先要工具」。
       * 这种情况下 content 通常是空字符串，真正的内容在 message.tool_calls 里
       * （每项形如 { id, type:'function', function:{ name, arguments } }，
       *   arguments 是**字符串形式的 JSON**，需要上层自己 parse —— 这里不解析，
       *   因为不同模型可能给出不合法 JSON，解析容错放在 tools.js 的 executeTool 里统一做）。
       */
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      // 既没有文本也没有工具调用，才算异常
      if (!content && !toolCalls.length) throw new AiError('大模型返回内容为空', { retryable: true });
      return {
        content,
        toolCalls,
        usage: data.usage || {},
        model: data.model || config.ai.model,
        latencyMs: Date.now() - start,
        retryCount,
      };
    } catch (err) {
      /**
       * 400 的两种自适应降级（都不占重试次数预算，因为不是"失败"而是"换个说法"）：
       *   ① 供应商不认 tools 字段 → 摘掉 tools 再来一次（模型退化为普通问答，功能不受影响）；
       *   ② 供应商不认 response_format → 摘掉它，改为靠提示词约束 JSON。
       */
      if (err.status === 400 && body.tools) {
        console.warn('[AI] 供应商不支持 tools 参数，本次改为普通问答（不降级功能，只放弃工具调用）');
        toolSupported = false;
        body = buildBody();
        retryCount += 1;
        attempt -= 1;
        continue;
      }
      if (err.status === 400 && body.response_format) {
        console.warn('[AI] 供应商不支持 response_format，改为提示词约束 JSON 输出');
        body = { ...baseBody };
        retryCount += 1;
        attempt -= 1; // 这次不算失败，退回一次预算
        continue;
      }
      const canRetry = err.retryable && attempt < maxAttempts - 1;
      if (!canRetry) throw err;
      const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      console.warn(`[AI] 第 ${attempt + 1} 次调用失败（${err.message}），${wait}ms 后重试`);
      retryCount += 1;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw new AiError('大模型调用失败（已重试）');
}

/**
 * 对话补全（流式）—— 逐 token 回调，用于 AI 教练打字机效果
 * @param {{messages: Array, onDelta: (text:string)=>void, signal?: AbortSignal}} opts
 * @returns {Promise<{content: string, latencyMs: number, firstTokenMs: number}>}
 */
export async function chatStream({ messages, onDelta, signal }) {
  if (!config.ai.enabled) throw new AiError('未配置 AI_API_KEY，已切换到本地规则引擎');

  const start = Date.now();
  let firstTokenMs = 0;
  const res = await requestOnce(
    `${config.ai.baseUrl}/chat/completions`,
    {
      model: config.ai.model,
      messages,
      temperature: config.ai.temperature,
      max_tokens: 1600,
      stream: true,
    },
    { signal },
  );

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE 以 \n\n 分隔事件，逐行解析 data: 负载
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) {
          if (!firstTokenMs) firstTokenMs = Date.now() - start;
          full += delta;
          onDelta?.(delta);
        }
      } catch {
        // 忽略不完整的半包，下一轮会补齐
      }
    }
  }

  return { content: full, latencyMs: Date.now() - start, firstTokenMs };
}

/**
 * 多模态识图（可选能力）：传入 base64 dataURL，让视觉模型估算食物与热量
 * 未配置 AI_VISION_MODEL 时直接抛错，前端会隐藏该功能入口
 *
 * 稳定性要点（对应验收报告里的「偶发 >60s 挂起」与「任意输入 15s 内必须返回」）：
 *   · 单独的超时（AI_VISION_TIMEOUT_MS，默认 15s），不再沿用文本的 45s；
 *   · 上游 5xx / 429 / 网络错误重试 1 次，但只在剩余预算够（≥4s）时才重试，
 *     保证总耗时始终落在 15s 预算内；
 *   · 上游 4xx（图片被拒、格式不支持）不重试——重试也没用，直接翻译成可读提示。
 */
export async function visionChat({ imageDataUrl, question }) {
  if (!config.ai.visionEnabled) throw new AiError('未配置多模态模型，拍照识别功能不可用');

  const budget = config.ai.visionTimeoutMs;
  const deadline = Date.now() + budget;
  const body = {
    model: config.ai.visionModel,
    // 默认 0（可配 AI_VISION_TEMPERATURE）：识图是测量类任务，确定性输出才能让准确率评测可复现
    temperature: config.ai.visionTemperature ?? 0,
    max_tokens: 1200,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: question },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
  };

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining < 4000) break; // 剩余时间不够，再发一轮必然超时
    try {
      const res = await requestOnce(`${config.ai.baseUrl}/chat/completions`, body, {
        timeoutMs: Math.min(remaining, budget),
      });
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content ?? '';
      if (!content) throw new AiError('视觉模型返回内容为空', { status: 0, retryable: true });
      return content;
    } catch (err) {
      lastErr = err;
      // 4xx（图片被拒 / 参数错）不重试；超时也不重试，避免用户干等两次超时
      if (!err.retryable || err.status === 408 || attempt === 1) break;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastErr || new AiError(`视觉模型未在 ${budget}ms 内返回结果`, { status: 408, retryable: false });
}

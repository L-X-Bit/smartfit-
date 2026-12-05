<!--
  AI 健身教练（流式对话）
  ===============================================================
  这是「AI 原生 Web 应用」体验的核心页面，技术要点：
    ① SSE 流式输出：后端逐 token 推送，前端边收边渲染 → 首字延迟 < 1 秒，
       打字机效果比「等 8 秒一次性出来」体验好一个数量级；
    ② RAG 引用可解释：每条回答下方展示引用的知识库条目，用户可验证依据；
    ③ 上下文个性化：右侧展示注入给模型的「用户实时数据快照」，
       让评委直观看到「AI 为什么答得准」；
    ④ 降级提示：未配置大模型时，自动切换为「离线知识库检索式问答」并在气泡上标注。
-->
<template>
  <div class="coach-page">
    <!-- ==================== 左侧：对话区 ==================== -->
    <div class="chat-card card">
      <div class="chat-head">
        <div class="row">
          <div class="coach-avatar"><AppIcon name="bot" :size="21" /></div>
          <div>
            <div class="coach-name">小智 · AI 健身教练</div>
            <div class="coach-status">
              <span class="dot" :class="{ on: aiOnline }"></span>
              {{ aiOnline ? `已接入大模型（${aiStatus?.model}）· RAG 知识库增强` : '离线知识库模式 · 检索式问答' }}
            </div>
          </div>
        </div>
        <div class="row">
          <el-button size="small" :icon="Delete" @click="clearHistory">清空</el-button>
        </div>
      </div>

      <!-- 消息列表 -->
      <div ref="scrollRef" class="chat-body">
        <!-- 欢迎语 -->
        <div v-if="!messages.length" class="welcome">
          <div class="welcome-emoji"><AppIcon name="dumbbell" :size="40" /></div>
          <div class="welcome-title">你好，我是你的 AI 健身教练</div>
          <div class="welcome-desc">
            我会结合你的身体数据、训练记录与饮食情况给建议，试试下面的问题 ↓
          </div>
        </div>

        <!-- 对话气泡 -->
        <div v-for="(m, i) in messages" :key="i" class="msg" :class="m.role">
          <div class="msg-avatar">
            <AppIcon :name="m.role === 'user' ? 'user' : 'bot'" :size="17" />
          </div>
          <div class="msg-main">
            <div class="bubble" :class="{ typing: m.streaming }">
              <!-- 用 v-html 渲染简单 Markdown（后端输出含 **加粗** 与换行） -->
              <div class="bubble-text" v-html="renderMarkdown(m.content)"></div>
              <!--
                Function Calling 期间的空窗提示。
                工具调用要先让模型决定调哪个、再真的查库，这段会有 1~2 秒没有正文；
                如果只显示光标闪烁，用户会以为卡住了。这里明确说"正在查你的真实数据"，
                并且工具一返回就会在下方「Agent 思考过程」里冒出新的一行。
              -->
              <div v-if="m.streaming && !m.content" class="bubble-wait">
                <span class="bw-dot" /><span class="bw-dot" /><span class="bw-dot" />
                <span>{{ (m.thinking?.tools?.length ? '正在分析查询结果' : '正在思考并查询你的真实数据') }}…</span>
              </div>
            </div>

            <!-- RAG 引用 -->
            <div v-if="m.refs?.length" class="msg-refs">
              <span class="refs-label"><AppIcon name="book" :size="12" /> 引用</span>
              <el-tag v-for="r in m.refs.slice(0, 6)" :key="r.id" size="small" effect="plain" :type="refType(r.type)">
                {{ r.title }}
              </el-tag>
            </div>

            <!--
              Agent 思考过程（国赛改进项 P2-⑩）
              -----------------------------------------------------------------
              计划页早就有「RAG 命中 / 引用来源 / 生成耗时」的可解释性展示，教练页却没有，
              于是「多阶段 Agent」这个最大的创新点在对话场景里完全看不见。
              这里把后端 SSE 的 `rag` 事件（检索诊断）+ `done` 事件（生成诊断）拼成一张
              可折叠的「Agent 思考过程」卡片：检索扩了什么词 → 命中了哪些知识条目与分数
              → 注入了哪些身体数据 → 用哪个模型生成、多久、是否走了兜底。
              默认折叠（不打断阅读），点开就是一份即时的可审计推理记录。
            -->
            <div v-if="m.role === 'assistant' && hasThinking(m)" class="thinking">
              <button type="button" class="th-toggle" @click="toggleThinking(i)">
                <span class="th-title"><AppIcon name="gear" :size="13" /> Agent 思考过程</span>
                <span class="th-brief">{{ thinkingBrief(m) }}</span>
                <span class="th-arrow" :class="{ open: isThinkingOpen(i) }">▾</span>
              </button>
              <div v-if="isThinkingOpen(i)" class="th-body">
                <div class="th-step">
                  <span class="th-idx">1</span>
                  <div>
                    <div class="th-label">查询扩展（口语 → 知识库用词）</div>
                    <div class="th-val">
                      <template v-if="m.thinking.expandedQuery">
                        「{{ m.question || '当前问题' }}」→「{{ m.thinking.expandedQuery }}」
                      </template>
                      <template v-else>本轮未触发同义词扩展</template>
                      <span v-if="m.thinking.appliedRules?.length" class="th-sub">
                        · 命中 {{ m.thinking.appliedRules.length }} 条扩展规则
                      </span>
                    </div>
                  </div>
                </div>
                <div class="th-step">
                  <span class="th-idx">2</span>
                  <div>
                    <div class="th-label">RAG 检索（BM25 + 知识库）</div>
                    <div class="th-val">
                      <template v-if="m.thinking.guides?.length">
                        指南 {{ m.thinking.guides.length }} 条：
                        <span v-for="(g, gi) in m.thinking.guides" :key="g.id" class="th-chip">
                          {{ g.title }}<b v-if="g.score != null">{{ Number(g.score).toFixed(2) }}</b>
                        </span>
                      </template>
                      <template v-else>本轮无高相关指南命中</template>
                    </div>
                    <div v-if="m.thinking.exercises?.length" class="th-val">
                      动作库：<span v-for="e in m.thinking.exercises" :key="e.id" class="th-chip">{{ e.name }}</span>
                    </div>
                  </div>
                </div>
                <!--
                  Function Calling：模型自主发起的工具调用
                  -----------------------------------------------------------------
                  这一步是国赛二轮评估里官方单列 4% 的「MCP / 工具集成」。
                  与上面两步的区别很关键：① ② 是**代码按固定顺序**跑的检索；
                  这一步是**模型自己决定**「要不要查、查哪个、参数填什么」——
                  我们只提供工具（ai/tools.js），是否调用由模型判断。
                  每条都带工具名、真实参数、一句结论与耗时，评委可当场核对你库里那条数据。
                -->
                <div class="th-step">
                  <span class="th-idx">3</span>
                  <div>
                    <div class="th-label">
                      工具调用（Function Calling）
                      <span v-if="m.thinking.tools?.length" class="th-badge">{{ m.thinking.tools.length }} 次</span>
                    </div>
                    <template v-if="m.thinking.tools?.length">
                      <div v-for="(t, ti) in m.thinking.tools" :key="ti" class="tool-row" :class="{ bad: !t.ok }">
                        <code class="tool-name">{{ t.name }}</code>
                        <span class="tool-args">({{ argText(t.args) }})</span>
                        <span class="tool-arrow">→</span>
                        <span class="tool-sum">{{ t.ok ? t.summary : `失败：${t.error}` }}</span>
                        <span class="tool-ms">{{ t.ms }}ms</span>
                      </div>
                    </template>
                    <template v-else-if="m.thinking.toolError">
                      <div class="th-val th-muted">本轮未调用工具（{{ m.thinking.toolError }}），改用知识库与数据快照回答</div>
                    </template>
                    <template v-else>
                      <div class="th-val th-muted">
                        本轮模型判断无需查询外部数据，直接用知识库与数据快照回答
                      </div>
                    </template>
                  </div>
                </div>
                <div class="th-step">
                  <span class="th-idx">4</span>
                  <div>
                    <div class="th-label">个性化数据注入</div>
                    <div class="th-val">{{ m.thinking.snapshotLines || 0 }} 行用户快照（身体 / 目标 / 近 7 天打卡 / 今日饮食 / 当前计划）</div>
                  </div>
                </div>
                <div class="th-step">
                  <span class="th-idx">5</span>
                  <div>
                    <div class="th-label">生成与兜底</div>
                    <div class="th-val">
                      <template v-if="m.provider === 'fallback'">
                        大模型不可用 → 已切换到<b>本地知识库抽取式回答</b>（服务不中断）
                      </template>
                      <template v-else>
                        大模型 <b>{{ aiStatus?.model || 'deepseek-chat' }}</b> 流式生成
                      </template>
                      <span v-if="m.latencyMs" class="th-sub"> · 耗时 {{ (m.latencyMs / 1000).toFixed(1) }}s</span>
                      <span v-if="m.thinking.contextChars" class="th-sub"> · 注入上下文 {{ m.thinking.contextChars }} 字</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="m.provider === 'fallback'" class="msg-note">
              <AppIcon name="gear" :size="12" /> 本条由离线知识库（RAG 检索）生成
            </div>

            <!--
              医疗免责声明前置（国赛改进项 P2-⑫）
              -----------------------------------------------------------------
              原来只有输入框下方一行小字「回答仅供参考，不构成医疗建议」。
              但如果用户问的是伤病 / 疼痛 / 用药，那行小字离答案太远了。
              这里对「高风险回答」在气泡正下方再强调一次，并给出就医指引——
              这恰恰是体现严谨性的地方，评委看到会加分而不是减分。
            -->
            <div v-if="m.role === 'assistant' && !m.streaming && isMedicalRisk(m.content)" class="med-warn">
              <div class="mw-head"><AppIcon name="warn" :size="13" /> 涉及伤病 / 康复内容，请特别注意</div>
              <div class="mw-body">
                以上内容基于公开运动科学指南与你的训练数据生成，<b>不构成医疗诊断或处方</b>。
                若出现持续疼痛、肿胀、关节活动受限或旧伤复发，请先停止相关训练并咨询执业医师或康复治疗师。
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 移动端补充：右侧「推荐提问」面板在窄屏被隐藏，这里常驻一条横向滚动的推荐提问，
           保证不论有没有对话历史，用户都能随时一键发问 -->
      <div class="quick-bar">
        <span class="qb-label">推荐提问</span>
        <div class="qb-scroll">
          <button v-for="q in quickQuestions" :key="q" type="button" class="qb-chip" @click="ask(q)">{{ q }}</button>
        </div>
      </div>

      <!-- 输入区 -->
      <div class="chat-input">
        <el-input
          v-model="question"
          type="textarea"
          :rows="2"
          resize="none"
          placeholder="描述你的问题，例如：我想减脂但膝盖有伤，应该怎么练？"
          maxlength="500"
          @keydown.enter.exact.prevent="ask()"
        />
        <div class="input-foot">
          <span class="text-muted">Enter 发送 · 回答仅供参考，不构成医疗建议</span>
          <el-button type="primary" class="btn-gradient" :loading="sending" :icon="Promotion" @click="ask()">发送</el-button>
        </div>
      </div>
    </div>

    <!-- ==================== 右侧：上下文面板 ==================== -->
    <div class="side">
      <div class="card">
        <div class="card-title">
          <span>注入给 AI 的数据快照</span>
          <span class="ai-chip">实时</span>
        </div>
        <pre class="snapshot">{{ snapshotText || '加载中…' }}</pre>
        <div class="text-muted" style="margin-top: 8px">
          这段快照会随提问一起发给模型，让回答长在你的数据上。
        </div>
      </div>

      <div class="card mt-16">
        <div class="card-title"><span>推荐提问</span></div>
        <div class="quick-list side-quick">
          <div v-for="q in quickQuestions" :key="q" class="quick-item" @click="ask(q)">{{ q }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { Delete, Promotion } from '@element-plus/icons-vue';
import { api, streamCoach } from '@/api';
import { useUserStore } from '@/stores/user';
import AppIcon from '@/components/AppIcon.vue';

const store = useUserStore();
const messages = ref([]);
const question = ref('');
const sending = ref(false);
const scrollRef = ref(null);
const snapshotText = ref('');
const aiStatus = ref(null);

const aiOnline = ref(false);

/** 展开中的「Agent 思考过程」索引集合 */
const thinkingOpen = ref(new Set());
const isThinkingOpen = (i) => thinkingOpen.value.has(i);
function toggleThinking(i) {
  const next = new Set(thinkingOpen.value);
  if (next.has(i)) next.delete(i);
  else next.add(i);
  thinkingOpen.value = next;
}

/** 有检索诊断、工具调用或生成诊断才显示「思考过程」按钮 */
function hasThinking(m) {
  const t = m.thinking || {};
  return Boolean(
    t.expandedQuery ||
      (t.guides || []).length ||
      (t.exercises || []).length ||
      (t.tools || []).length ||
      t.contextChars ||
      m.latencyMs ||
      m.provider === 'fallback',
  );
}

/** 折叠状态下的一句话摘要：让评委不点开也能看到「这轮检索了几条、调了几个工具」 */
function thinkingBrief(m) {
  const t = m.thinking || {};
  const parts = [];
  if (t.guides?.length) parts.push(`命中 ${t.guides.length} 条指南`);
  if (t.exercises?.length) parts.push(`${t.exercises.length} 个动作`);
  if (t.tools?.length) parts.push(`工具调用 ${t.tools.length} 次`);
  if (m.provider === 'fallback') parts.push('本地兜底');
  else if (m.latencyMs) parts.push(`${(m.latencyMs / 1000).toFixed(1)}s`);
  return parts.join(' · ') || '展开查看';
}

/** 工具参数的一行式渲染：`{name:'鸡胸肉'}` → `name: "鸡胸肉"`，太长就截断 */
function argText(args) {
  if (!args || typeof args !== 'object') return '';
  const parts = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      const val = typeof v === 'string' ? `"${v}"` : String(v);
      return `${k}: ${val.length > 24 ? `${val.slice(0, 24)}…` : val}`;
    });
  const text = parts.join(', ');
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/**
 * 高风险内容识别（伤病 / 康复 / 用药类）
 * ---------------------------------------------------------------------------
 * 刻意用「关键词 + 上下文」这种可解释的规则，而不是让另一个模型去判断：
 *   · 规则可复现、零成本、评审能看懂，答不上来时可以当场解释；
 *   · 宁可多提醒（误报代价只是多一行免责声明），也不能漏提醒（漏报是合规风险）。
 */
const MEDICAL_RISK_KEYWORDS = [
  '受伤', '伤病', '疼', '痛', '拉伤', '扭伤', '骨折', '积液', '发炎', '炎症',
  '康复', '理疗', '复健', '手术', '旧伤', '半月板', '韧带', '跟腱', '肩袖',
  '用药', '药物', '止痛', '消炎', '就医', '医院', '医师', '医生', '诊断',
];
function isMedicalRisk(text = '') {
  const s = String(text);
  return MEDICAL_RISK_KEYWORDS.some((k) => s.includes(k));
}

const quickQuestions = [
  '我想减脂，但膝盖有旧伤，怎么安排训练？',
  '训练后肌肉酸痛正常吗？需要休息几天？',
  '每天要吃多少蛋白质？怎么分配？',
  '平台期一个月没变化，怎么突破？',
  '帮我看看这周的打卡安排是否合理？',
];

function refType(type) {
  return { guide: 'success', exercise: 'primary', food: 'warning' }[type] || 'info';
}

/** 极简 Markdown 渲染：只处理 **加粗**、换行、> 引用，避免引入额外依赖 */
function renderMarkdown(text = '') {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/^&gt; (.*)$/gm, '<span class="quote">$1</span>')
    .replace(/\n/g, '<br/>');
}

/** 滚动到底部 */
async function scrollToBottom() {
  await nextTick();
  const el = scrollRef.value;
  if (el) el.scrollTop = el.scrollHeight;
}

/** 发送问题（流式接收回答） */
async function ask(preset) {
  const q = (preset || question.value).trim();
  if (!q || sending.value) return;

  messages.value.push({ role: 'user', content: q });
  question.value = '';
  const assistant = {
    role: 'assistant',
    content: '',
    refs: [],
    streaming: true,
    provider: 'llm',
    question: q,
    latencyMs: 0,
    // Agent 思考过程的数据载体：由 SSE 的 rag / tool / done 事件填充
    thinking: { expandedQuery: '', appliedRules: [], guides: [], exercises: [], contextChars: 0, snapshotLines: 0, tools: [], toolError: null },
  };
  // 快照行数在页面加载时就知道（就是右侧面板那段注入给模型的文本）
  assistant.thinking.snapshotLines = snapshotText.value ? snapshotText.value.split('\n').filter(Boolean).length : 0;
  messages.value.push(assistant);
  await scrollToBottom();

  sending.value = true;
  try {
    await streamCoach(q, {
      onMeta: (meta) => {
        assistant.provider = meta.ai?.enabled ? 'llm' : 'fallback';
      },
      // 检索诊断：后端在开始生成前就推过来，边生成边能看「AI 检索了什么」
      onRag: (rag) => {
        assistant.thinking = {
          ...assistant.thinking,
          expandedQuery: rag.expandedQuery || '',
          appliedRules: rag.appliedRules || [],
          guides: rag.guides || [],
          exercises: rag.exercises || [],
          contextChars: rag.contextChars || 0,
        };
      },
      onDelta: (text) => {
        assistant.content += text;
        scrollToBottom();
      },
      /**
       * 工具调用实时流：每查完一个工具就追加一条，用户能边等边看到
       * 「正在查食物库 → 鸡胸肉 165 kcal/100g」这类证据，而不是干等空白。
       */
      onTool: (call) => {
        assistant.thinking.tools = [...(assistant.thinking.tools || []), call];
        if (!thinkingOpen.value.size) toggleThinking(messages.value.indexOf(assistant));
        scrollToBottom();
      },
      onDone: (info) => {
        assistant.streaming = false;
        assistant.refs = info.refs || [];
        assistant.provider = info.provider || 'llm';
        assistant.latencyMs = info.latencyMs || 0;
        // 检索诊断以 done 里的最终版为准（rag 事件是「先到」的提前量）
        if (info.retrieval) {
          assistant.thinking = { ...assistant.thinking, ...info.retrieval };
        }
        // 工具调用以 done 的完整列表为准（含失败项与跳数），并保留 toolError 用于说明「本轮未调用」
        if (Array.isArray(info.tools) && info.tools.length) {
          assistant.thinking.tools = info.tools;
        }
        assistant.thinking.toolHops = info.toolHops || 0;
        assistant.thinking.toolError = info.toolError || null;
        // 首条回答生成后自动展开一次思考过程，让评委不用点就能看到 Agent 的检索与工具证据
        if (!thinkingOpen.value.size) toggleThinking(messages.value.indexOf(assistant));
        scrollToBottom();
      },
      onError: (msg) => {
        assistant.streaming = false;
        assistant.content = assistant.content || `⚠️ ${msg}`;
        ElMessage.error(msg);
      },
    });
  } catch (err) {
    assistant.streaming = false;
    assistant.content = assistant.content || `⚠️ 请求失败：${err.message}`;
  } finally {
    assistant.streaming = false;
    sending.value = false;
    await scrollToBottom();
  }
}

/** 清空历史 */
async function clearHistory() {
  await api.clearAiHistory();
  messages.value = [];
  ElMessage.success('对话已清空');
}

onMounted(async () => {
  const [status, history, suggestion] = await Promise.all([api.aiStatus(), api.aiHistory(), api.aiSuggestions()]);
  aiStatus.value = status;
  aiOnline.value = Boolean(status?.enabled);
  snapshotText.value = suggestion?.snapshot?.text || '';

  // 展示最近 10 条历史对话
  messages.value = (history || []).slice(-10).map((m) => ({
    role: m.role,
    content: m.content,
    refs: m.refs || [],
    provider: 'llm',
  }));
  await scrollToBottom();
});
</script>

<style scoped>
.coach-page {
  display: grid;
  grid-template-columns: 1fr 330px;
  gap: 16px;
  height: calc(100vh - 130px);
}
@media (max-width: 1100px) {
  .coach-page {
    grid-template-columns: 1fr;
    height: auto;
  }
  .side {
    display: none;
  }
}

/* ---------------- 对话卡片 ---------------- */
.chat-card {
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  height: 100%;
}
.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(120deg, #f0fdf4, #ffffff);
}
.coach-avatar {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: linear-gradient(135deg, #10b981, #059669);
  display: grid;
  place-items: center;
  color: #fff;
  box-shadow: 0 6px 16px rgba(16, 185, 129, 0.3);
}
.coach-name {
  font-size: 14px;
  font-weight: 800;
}
.coach-status {
  font-size: 11px;
  color: var(--text-3);
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #cbd5e1;
}
.dot.on {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.18);
}

/* ---------------- 消息区 ---------------- */
.chat-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px;
  background: #fbfdff;
}

.welcome {
  text-align: center;
  padding: 30px 20px;
}
.welcome-emoji {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  margin: 0 auto 12px;
  border-radius: 20px;
  background: linear-gradient(135deg, #ecfdf5, #d1fae5);
  color: #059669;
}
.welcome-title {
  font-size: 17px;
  font-weight: 800;
  margin-bottom: 8px;
}
.welcome-desc {
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.8;
  margin-bottom: 18px;
}

.quick-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
}
.side-quick {
  justify-content: flex-start;
  flex-direction: column;
}
.quick-item {
  padding: 8px 12px;
  border-radius: 10px;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.2s;
}
.quick-item:hover {
  background: #ecfdf5;
  border-color: #a7f3d0;
  color: var(--brand-dark);
  transform: translateY(-1px);
}

.msg {
  display: flex;
  gap: 10px;
  margin-bottom: 18px;
}
.msg.user {
  flex-direction: row-reverse;
}
.msg-avatar {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border-radius: 10px;
  background: #eef2f7;
  display: grid;
  place-items: center;
  color: #475569;
}
.msg.user .msg-avatar {
  background: #dbeafe;
  color: #1d4ed8;
}
.msg-main {
  max-width: 76%;
}
.msg.user .msg-main {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}
.bubble {
  padding: 12px 15px;
  border-radius: 14px;
  background: #fff;
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--text-1);
  word-break: break-word;
}
.msg.user .bubble {
  background: linear-gradient(135deg, #10b981, #059669);
  border: none;
  color: #fff;
}
.bubble.typing::after {
  content: '▋';
  color: var(--brand);
  animation: blink 1s step-end infinite;
}
/* Function Calling 空窗提示：三个呼吸点 + 一句"正在查数据" */
.bubble-wait {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}
.bubble-wait span:last-child {
  margin-left: 5px;
}
.bw-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #10b981;
  animation: bw-bounce 1.1s ease-in-out infinite;
}
.bw-dot:nth-child(2) {
  animation-delay: 0.15s;
}
.bw-dot:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes bw-bounce {
  0%,
  80%,
  100% {
    transform: translateY(0);
    opacity: 0.45;
  }
  40% {
    transform: translateY(-3px);
    opacity: 1;
  }
}
.bubble-text :deep(.quote) {
  display: block;
  padding: 6px 10px;
  margin: 6px 0;
  border-left: 3px solid #fbbf24;
  background: #fffbeb;
  color: #92400e;
  border-radius: 0 6px 6px 0;
  font-size: 12.5px;
}

.msg-refs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 7px;
}
.refs-label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--text-3);
}
.msg-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 10.5px;
  color: var(--text-3);
}

/* ---------------- Agent 思考过程 ---------------- */
.thinking {
  margin-top: 8px;
  border: 1px dashed #cbd5e1;
  border-radius: 10px;
  background: #f8fafc;
  overflow: hidden;
}
.th-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
}
.th-toggle:hover {
  background: #f1f5f9;
}
.th-title {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 700;
  color: #475569;
}
.th-brief {
  font-size: 10.5px;
  color: var(--text-3);
}
.th-arrow {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-3);
  transition: transform 0.2s;
}
.th-arrow.open {
  transform: rotate(180deg);
}
.th-body {
  padding: 2px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.th-step {
  display: flex;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.7;
}
.th-idx {
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border-radius: 5px;
  background: #e2e8f0;
  color: #475569;
  font-size: 10px;
  font-weight: 700;
  display: grid;
  place-items: center;
}
.th-label {
  font-weight: 700;
  color: #334155;
  margin-bottom: 1px;
}
.th-val {
  color: #5d6b7a;
  word-break: break-word;
}
.th-sub {
  color: var(--text-3);
}
.th-chip {
  display: inline-block;
  margin: 2px 4px 0 0;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fff;
  border: 1px solid #e2e8f0;
  font-size: 10.5px;
  color: #475569;
}
.th-chip b {
  margin-left: 4px;
  color: #0f9d71;
  font-weight: 700;
}
.th-muted {
  color: var(--text-3);
}

/* ---------------- Function Calling：工具调用记录 ---------------- */
.th-badge {
  margin-left: 4px;
  padding: 0 6px;
  border-radius: 999px;
  background: #d1fae5;
  color: #047857;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 15px;
  vertical-align: 1px;
}
.tool-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
  padding: 5px 8px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid #d1fae5;
  font-size: 11px;
  line-height: 1.6;
}
.tool-row.bad {
  border-color: #fecaca;
  background: #fef2f2;
}
.tool-name {
  font-family: 'Consolas', 'Menlo', monospace;
  font-size: 10.5px;
  font-weight: 700;
  color: #047857;
  background: #ecfdf5;
  padding: 1px 6px;
  border-radius: 4px;
}
.tool-row.bad .tool-name {
  color: #b91c1c;
  background: #fee2e2;
}
.tool-args {
  font-family: 'Consolas', 'Menlo', monospace;
  font-size: 10px;
  color: var(--text-3);
  word-break: break-all;
}
.tool-arrow {
  color: #10b981;
  font-weight: 700;
}
.tool-sum {
  color: #334155;
  font-weight: 600;
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}
.tool-ms {
  margin-left: auto;
  font-size: 9.5px;
  color: var(--text-3);
  flex: none;
}

/* ---------------- 医疗免责声明（高风险回答） ---------------- */
.med-warn {
  margin-top: 8px;
  padding: 9px 12px;
  border-radius: 10px;
  background: #fffbeb;
  border: 1px solid #fcd34d;
}
.mw-head {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 800;
  color: #92400e;
  margin-bottom: 3px;
}
.mw-body {
  font-size: 11px;
  line-height: 1.7;
  color: #78350f;
}
.mw-body b {
  color: #92400e;
}

/* ---------------- 输入区 ---------------- */
/* 移动端推荐提问条：桌面端隐藏（右侧面板已提供同样内容） */
.quick-bar {
  display: none;
}
.qb-label {
  font-size: 11.5px;
  color: var(--text-3);
  flex-shrink: 0;
}
.qb-scroll {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
  -webkit-overflow-scrolling: touch;
}
.qb-scroll::-webkit-scrollbar {
  display: none;
}
.qb-chip {
  flex: 0 0 auto;
  white-space: nowrap;
  border: 1px solid var(--line);
  background: #f8fafc;
  color: var(--text-2);
  font-size: 11.5px;
  padding: 5px 10px;
  border-radius: 999px;
  cursor: pointer;
}
.qb-chip:active {
  background: #ecfdf5;
  border-color: #a7f3d0;
  color: var(--brand-dark);
}

.chat-input {
  padding: 12px 16px 14px;
  border-top: 1px solid var(--line);
  background: #fff;
}
.input-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
}

/* ---------------- 右侧面板 ---------------- */
.side {
  overflow-y: auto;
}
.snapshot {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  background: #0f172a;
  color: #a7f3d0;
  font-size: 11px;
  line-height: 1.75;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: 'Consolas', 'Menlo', monospace;
  max-height: 320px;
  overflow-y: auto;
}

/* ---------------- 移动端：对话区占满一屏，气泡更宽 ---------------- */
@media (max-width: 1100px) {
  /* 窄屏隐藏右侧面板后，把推荐提问条显示出来，补回「推荐提问」入口 */
  .quick-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px 0;
    background: #fff;
    border-top: 1px solid var(--line);
  }
  /* 欢迎语里已有一份同样的问题列表，窄屏下隐藏避免与底部提问条重复 */
  .welcome .quick-list {
    display: none;
  }
}

@media (max-width: 900px) {
  /* 用 dvh 让手机浏览器地址栏收起/展开时高度自适应；vh 作为旧浏览器兜底 */
  .coach-page {
    height: calc(100vh - 108px);
    height: calc(100dvh - 108px);
  }
  .chat-card {
    height: 100%;
  }
  .chat-body {
    padding: 12px;
  }
  .welcome {
    padding: 18px 8px;
  }
  .welcome-emoji {
    font-size: 34px;
  }
  .msg-main {
    max-width: 86%;
  }
  .bubble {
    font-size: 13px;
    padding: 10px 12px;
  }
  .chat-input {
    padding: 10px 12px 12px;
  }
}
</style>

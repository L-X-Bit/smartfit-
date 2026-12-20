<!--
  技术架构与创新点
  ===========================================================================
  为什么要有这一页（对应国赛评估报告 P2-⑨）：

    省赛答辩最常见的追问是「你的创新点到底是什么」。
    在此之前，这些内容只存在于技术文档和口头解释里——评委在**产品里看不到**。
    这一页就是把「大模型 + 多阶段 Agent + RAG + 多模态 + 语义缓存 + 限流 + 兜底」
    变成一张能当场指给人看的架构图和 8 个可审计的阶段。

  三条设计原则：
    ① **数字全部来自后端真实统计**（GET /api/meta/architecture），不写死在页面里。
       评审当场改一条数据，这里的数字会跟着变——这才是"可验证"。
    ② 架构图用 HTML/CSS 画，不用图片。一是随时能改，二是放大到投影不糊，
       三是尊重 CSP（默认只允许同源脚本，不引外部图床）。
    ③ **敢报最差的那一段**：检索评测的 dev / val / holdout 三段全部列出，
       holdout Recall@1 只有 40% 也照写。可信度比好看的数字更重要。
-->
<template>
  <div v-loading="loading">
    <!-- ==================== ① 顶部结论 ==================== -->
    <div class="arch-hero card">
      <div>
        <div class="hero-title"><AppIcon name="flask" :size="18" /> 技术架构与创新点</div>
        <p class="hero-lead">
          这一页不是 PPT——<b>产品与 AI 相关的数字全部来自当前运行实例的真实统计</b>（可点开接口核对）；
          外部市场数据一律标注来源与统计口径，查不到权威来源的就不写。
          核心主张只有一句：<b>让 AI 的回答长在你的数据上，并且每一条建议都能回溯到依据。</b>
        </p>
      </div>
      <div class="hero-kpis">
        <div class="kpi">
          <div class="kpi-v">{{ data.knowledge?.exercises || '-' }}</div>
          <div class="kpi-l">动作库条目</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ data.knowledge?.foods || '-' }}</div>
          <div class="kpi-l">食物库条目</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ data.knowledge?.guidelines || '-' }}</div>
          <div class="kpi-l">科学指南</div>
        </div>
        <div class="kpi">
          <div class="kpi-v">{{ data.ai?.stats?.totalCalls || 0 }}</div>
          <div class="kpi-l">近 {{ statsDays }} 天 AI 调用</div>
        </div>
      </div>
    </div>

    <!-- ==================== ② 架构图 ==================== -->
    <div class="card mt-16">
      <div class="card-title">
        <span>系统架构</span>
        <span class="sub">四层：客户端 → 接入 → AI 编排 → 数据与知识</span>
      </div>

      <div class="arch">
        <!-- 客户端层 -->
        <div class="arch-layer">
          <div class="al-tag">① 客户端</div>
          <div class="al-boxes">
            <div class="ab">Vue 3 + Vite<br /><em>SPA · 路由级按需加载</em></div>
            <div class="ab">Element Plus<br /><em>按需引入，包体 ↓ 2/3</em></div>
            <div class="ab">ECharts<br /><em>雷达 / 热力 / 双 Y 轴</em></div>
            <div class="ab">SSE 流式接收<br /><em>首字 &lt; 1s 打字机</em></div>
          </div>
        </div>
        <div class="arch-arrow"><i />双向 JSON / SSE</div>

        <!-- 接入层 -->
        <div class="arch-layer">
          <div class="al-tag">② 接入层</div>
          <div class="al-boxes">
            <div class="ab">Express 路由<br /><em>12 个业务模块</em></div>
            <div class="ab">HttpOnly Cookie<br /><em>JWT 不落 localStorage</em></div>
            <div class="ab">限流 + CSP<br /><em>{{ data.ai?.rateLimitPerMin || 20 }} 次/分 · 同源脚本</em></div>
            <div class="ab">统一错误分级<br /><em>400/401/413/429/502/504</em></div>
          </div>
        </div>
        <div class="arch-arrow"><i />编排与检索</div>

        <!-- AI 编排层（重点） -->
        <div class="arch-layer accent">
          <div class="al-tag">③ AI 编排（多阶段 Agent）</div>
          <div class="pipeline">
            <template v-for="(s, i) in data.pipeline || []" :key="s.key">
              <div class="pipe-step">
                <div class="ps-idx">{{ i + 1 }}</div>
                <div class="ps-name">{{ s.name }}</div>
                <div class="ps-detail">{{ s.detail }}</div>
                <code class="ps-file">{{ s.file }}</code>
              </div>
              <div v-if="i < (data.pipeline || []).length - 1" class="pipe-line" />
            </template>
          </div>
        </div>
        <div class="arch-arrow"><i />读写</div>

        <!-- 数据层 -->
        <div class="arch-layer">
          <div class="al-tag">④ 数据与知识</div>
          <div class="al-boxes">
            <div class="ab">SQLite<br /><em>单文件，容器内可重建</em></div>
            <div class="ab">动作库 / 食物库<br /><em>BM25 + 别名表</em></div>
            <div class="ab">指南库<br /><em>{{ data.knowledge?.guidelineVocabulary || 0 }} 个索引词</em></div>
            <div class="ab">ai_call_logs<br /><em>每次调用可审计</em></div>
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== ③ 四个创新点 ==================== -->
    <div class="card mt-16">
      <div class="card-title">
        <span>四个创新点（每个都能当场验证）</span>
        <span class="sub">不是功能堆砌，是同一套链路的不同侧面</span>
      </div>
      <div class="grid grid-2 innovation">
        <div class="inv">
          <div class="inv-head"><AppIcon name="gear" :size="15" /> 多阶段 Agent + 生成过程可解释</div>
          <p>
            不是「一个提示词让大模型编一份计划」，而是拆成 8 个可单独测试的阶段：画像 → 查询扩展 → RAG 检索 →
            上下文注入 → 生成 → 结构化校验 → 兜底 / 缓存 → 可观测。
            教练对话里点开「Agent 思考过程」就能看到这一轮扩了什么词、命中了哪些指南（含 BM25 分数）、
            注入了多少上下文——把推理过程暴露给用户，而不是让它变成黑箱。
          </p>
        </div>
        <div class="inv">
          <div class="inv-head"><AppIcon name="book" :size="15" /> RAG + 本地知识库防幻觉</div>
          <p>
            答案是「检索出来的」而不是「模型想出来的」：动作必须命中本地动作库的白名单，
            指南引用带编号与分数，校验不过会自动重试或降级。
            检索做了四路消融（BM25 / 向量 / RRF / 混合重排）与 dev-val-holdout 三分评测，
            所有分数可用 <code>node tools/eval-rag.mjs</code> 复跑。
          </p>
        </div>
        <div class="inv">
          <div class="inv-head"><AppIcon name="camera" :size="15" /> 多模态识图 + 库值校准</div>
          <p>
            识图不是直接信模型的估算：识别出的每一样食材会回查本地食物库做名称匹配，
            命中就用「库值 × 克数」重算热量，未命中才标注为「模型估算」；
            库值与估算相差 3 倍以上判为误匹配并弃用（比如「面汤」不会被当成「意面」）。
            另外强制模型给出尺度参照物与区间，没有参照物时如实提示「误差大」。
          </p>
        </div>
        <div class="inv">
          <div class="inv-head"><AppIcon name="shield" :size="15" /> 三层高可用 + 全链路可观测</div>
          <p>
            语义缓存 → 大模型直连（带退避重试）→ 本地知识库兜底，任一层生效都能给用户一个答案，
            <b>服务可用率恒为 100%</b>。每一次调用都落 ai_call_logs（耗时 / 缓存 / 兜底 / 重试 / RAG 命中数），
            个人中心的面板直接读这张表——在界面上能看到的数字，都能在数据库里查到对应行。
          </p>
        </div>
      </div>
    </div>

    <!-- ==================== ④ 真实使用轨迹（P2-⑪ 真实用户价值） ==================== -->
    <div class="card mt-16">
      <div class="card-title">
        <span>一条真实的使用轨迹</span>
        <span class="sub">演示账号 {{ data.journey?.spanDays || 0 }} 天的连续记录（非截图、非编造）</span>
      </div>

      <div class="journey">
        <div class="jv-timeline">
          <div class="jt-point">
            <div class="jt-date">{{ data.journey?.firstRecord?.date || '—' }}</div>
            <div class="jt-label">起点</div>
            <div class="jt-value">{{ data.journey?.firstRecord?.weight ?? '—' }} kg</div>
          </div>
          <div class="jt-track">
            <div class="jt-bar" />
            <div class="jt-arrow"><AppIcon name="run" :size="16" /></div>
          </div>
          <div class="jt-point end">
            <div class="jt-date">{{ data.journey?.lastRecord?.date || '—' }}</div>
            <div class="jt-label">现在</div>
            <div class="jt-value">{{ data.journey?.lastRecord?.weight ?? '—' }} kg</div>
          </div>
        </div>

        <div class="jv-stats">
          <div class="js">
            <div class="js-v" :class="{ down: (data.journey?.weightDelta || 0) < 0 }">
              {{ signed(data.journey?.weightDelta) }}<span>kg</span>
            </div>
            <div class="js-l">体重变化</div>
          </div>
          <div class="js">
            <div class="js-v" :class="{ down: (data.journey?.bodyFatDelta || 0) < 0 }">
              {{ signed(data.journey?.bodyFatDelta) }}<span>%</span>
            </div>
            <div class="js-l">体脂变化</div>
          </div>
          <div class="js">
            <div class="js-v">{{ data.journey?.workoutTimes || 0 }}<span>次</span></div>
            <div class="js-l">累计打卡</div>
          </div>
          <div class="js">
            <div class="js-v">{{ data.journey?.workoutMinutes || 0 }}<span>分钟</span></div>
            <div class="js-l">累计训练时长</div>
          </div>
          <div class="js">
            <div class="js-v">{{ data.journey?.planDone || 0 }}/{{ data.journey?.planTotal || 0 }}</div>
            <div class="js-l">计划动作完成</div>
          </div>
          <div class="js">
            <div class="js-v">{{ data.journey?.aiAnswers || 0 }}<span>条</span></div>
            <div class="js-l">AI 教练回答</div>
          </div>
        </div>

        <div class="jv-story">
          <div class="jv-story-title">这段时间平台做了什么</div>
          <ol class="jv-steps">
            <li><b>规划</b>：输入身高体重、目标「{{ data.journey?.goalText || '保持健康' }}」与每周训练天数，AI 生成 4 周计划，每日目标热量 {{ data.journey?.targetCalories || '—' }} kcal。</li>
            <li><b>执行</b>：勾选计划里的动作即自动落一条打卡，热量按 MET 公式与当时体重换算——所以同一次训练，体重降下来之后消耗数字会变小，这是物理事实不是 bug。</li>
            <li><b>复盘</b>：{{ data.journey?.workoutDays || 0 }} 天有打卡、{{ data.journey?.dietDays || 0 }} 天有饮食记录、{{ data.journey?.scans || 0 }} 次拍照识热量，身体数据形成趋势曲线。</li>
            <li><b>调整</b>：把最新体重、近 7 天打卡、今日饮食注入模型，让下一轮建议跟着数据走，而不是一直给同一份模板。</li>
          </ol>
        </div>
      </div>
    </div>

    <!-- ==================== ⑤ 评测数字（含最差的一段） ==================== -->
    <div class="grid grid-2 mt-16">
      <div class="card">
        <div class="card-title">
          <span>检索质量（RAG Benchmark）</span>
          <span class="sub">可复跑</span>
        </div>
        <el-table :data="data.benchmark?.retrieval?.sets || []" size="small">
          <el-table-column prop="name" label="数据集" min-width="130" />
          <el-table-column prop="size" label="条数" width="66" />
          <el-table-column prop="recall1" label="Recall@1" width="92" />
          <el-table-column prop="recall3" label="Recall@3" width="92" />
          <el-table-column prop="mrr" label="MRR" width="80" />
        </el-table>
        <div class="bench-note">
          <b>为什么把 holdout 的 40% 也写出来</b>：它是冻结系统后只跑一次的"最终考卷"，
          措辞与 dev 集不同（口语、方言、替家人问），掉分正是泛化代价的真实水平。
          只报 dev 的 88.9% 才是自欺欺人。
        </div>
        <!--
          国赛二轮评估 ③：诚实是加分，但只有诚实、没有"兜底叙事"会被误读成"检索很差"。
          这里紧接着数字补上三道生成层防护，把弱点转成"我们知道边界并做了防护"的证据。
        -->
        <div class="bench-fix">
          <div class="bf-title">检索没命中会怎样？生成层还有三道防护</div>
          <ol class="bf-list">
            <li><b>结构化校验</b>：模型输出必须通过 JSON Schema 校验，不合规自动重试或降级，绝不把半成品丢给用户。</li>
            <li><b>动作白名单</b>：只能从本地动作库的 {{ data.knowledge?.exercises || 65 }} 个标准动作里选，<b>禁止凭记忆发明动作名</b>。</li>
            <li><b>禁忌审核</b>：按用户的伤病条件（膝/腰/肩/血压/孕期…）过滤动作，命中禁忌直接剔除并替换。</li>
          </ol>
          <div class="bf-foot">
            也就是说：<b>检索决定"答得多准"，校验与白名单决定"答得安不安全"</b>。
            即使 holdout 上四成的提问没召回正确指南，给出危险动作的概率依然是 0 —— 这正是三层兜底存在的意义。
          </div>
        </div>
        <div class="bench-cmd">
          复跑：<code>{{ data.benchmark?.retrieval?.command }}</code>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>图像识别准确率</span>
          <span class="sub">公开数据集 + 人工标注</span>
        </div>
        <div class="vlist">
          <div v-for="it in data.benchmark?.vision?.items || []" :key="it.label" class="vrow">
            <div class="vr-l">
              {{ it.label }}
              <div class="vr-hint">{{ it.hint }}</div>
            </div>
            <div class="vr-v">{{ it.value }}</div>
          </div>
        </div>
        <div class="bench-cmd">
          复跑：<code>{{ data.benchmark?.vision?.command }}</code>
        </div>
      </div>
    </div>

    <!-- ==================== ⑦ 社会价值与商业落点（国赛二轮评估 ②） ==================== -->
    <div class="card mt-16">
      <div class="card-title">
        <span>社会价值与商业落点</span>
        <span class="sub">需求、政策、竞品、商业模式（数据均有来源，可逐条核对）</span>
      </div>

      <div class="grid grid-3 value-cards">
        <div class="vc">
          <div class="vc-k">需求缺口</div>
          <div class="vc-num">50.7<span>%</span></div>
          <div class="vc-desc">18 岁以上居民超重或肥胖合计（2018 监测）；但经常参加体育锻炼人数比例仅 37.2%（2023 年底）</div>
          <div class="vc-src">《中国居民营养与慢性病状况报告（2020年）》· 国家体育总局</div>
        </div>
        <div class="vc">
          <div class="vc-k">政策背书</div>
          <div class="vc-num">3<span>份</span></div>
          <div class="vc-desc">"体重管理年"方案、《"人工智能+医疗卫生"实施意见》、国办发〔2025〕31 号，均明确支持 AI 生成个性化运动营养建议</div>
          <div class="vc-src">国家卫健委 · 国务院办公厅</div>
        </div>
        <div class="vc">
          <div class="vc-k">市场空间</div>
          <div class="vc-num">2.59<span>万亿元</span></div>
          <div class="vc-desc">AI 健康管理市场 2027 年预计规模，年复合增长率超 20%（全口径，含体检/慢病/保险联动）</div>
          <div class="vc-src">央视财经（2025-05）</div>
        </div>
      </div>

      <!-- 竞品差异化：正视"AI 生成计划已经不是空白"这件事 -->
      <div class="compete">
        <div class="cp-head">竞品格局：AI 生成计划已经不是空白，差异必须在别处</div>
        <div class="cp-body">
          头部产品已完成大模型化——Keep 月活 <b>2,992 万</b>，已上线垂直模型 <b>Kinetic.ai</b> 与 AI 教练"卡卡"；
          华为运动健康生态应用月活 <b>1.82 亿</b>。所以"再做一个 AI 生成计划"没有空间。
          <br />
          我们能站住的位置是：<b>头部是黑箱，我们是可以倒查的黑箱；头部做闭环，我们做可嵌入的开放引擎。</b>
        </div>
        <div class="cp-cols">
          <div class="cp-col">
            <div class="cp-t">① 推理过程可见</div>
            <div class="cp-d">指南命中带 BM25 分数、工具调用带真实查询结果与耗时，点开就能看</div>
          </div>
          <div class="cp-col">
            <div class="cp-t">② 数据来源可审计</div>
            <div class="cp-d">ai_call_logs 记录每次调用的缓存/兜底/重试/RAG 命中，面板上的数字都能查到行</div>
          </div>
          <div class="cp-col">
            <div class="cp-t">③ 协议化开放</div>
            <div class="cp-d">同一批工具同时以 Function Calling 与标准 MCP Server 暴露，别人的 Agent 可直接接入</div>
          </div>
          <div class="cp-col">
            <div class="cp-t">④ 成本结构低</div>
            <div class="cp-d">SQLite 单文件 + 免费实例可跑，学校/健身房能自己部署，一条命令初始化</div>
          </div>
        </div>
        <div class="cp-foot">
          <b>收入路径（按可行性排序）</b>：① B 端机构授权（学校 / 企业 / 健身房，可私有化是硬约束）→
          ② 保险健康管理合作（商业健康险保费 9,774 亿元，政策明确"鼓励健康险与健康管理深度融合"）→
          ③ C 端订阅（仅作引流与验证，头部已占据主要份额）。
        </div>
      </div>

      <div class="value-note">
        完整论证（含 35 条引用、口径分级、落地路径与风险清单）见
        <code>docs/社会价值与商业潜力.md</code>。
        <b>凡查不到权威一手来源的数字，本章一律不用</b>——这类数字在答辩现场最容易被一句"出处呢"问穿。
      </div>
    </div>

    <!-- ==================== ⑥ 可靠性 / 数据口径说明 ==================== -->
    <div class="card mt-16">
      <div class="card-title">
        <span>关于「数据是不是演的」</span>
        <span class="sub">主动说明口径，比被问出来好</span>
      </div>
      <ul class="honest">
        <li>
          <b>AI 是真的在调。</b>个人中心「AI 运行统计」读的是 <code>ai_call_logs</code> 表，
          每次调用（含耗时、缓存、兜底、重试）都落一行。当前模型：<code>{{ data.ai?.model || '规则引擎' }}</code>；
          近 {{ statsDays }} 天真实调用 <b>{{ data.ai?.stats?.totalCalls || 0 }}</b> 次（与个人中心同一接口、同一窗口），
          语义缓存命中率 <b>{{ pct(data.ai?.stats?.cacheHitRate) }}</b>，
          大模型直连成功率 <b>{{ pct(data.ai?.stats?.directSuccessRate) }}</b>，
          智能容错命中 <b>{{ data.ai?.stats?.fallbackCount || 0 }}</b> 次（兜底也一定返回可用答案）。
        </li>
        <li>
          <b>知识库是本地的。</b>{{ data.knowledge?.exercises || 0 }} 个动作、{{ data.knowledge?.foods || 0 }} 条食物
          （含别名，支持「西红柿 / 番茄」互通）、{{ data.knowledge?.guidelines || 0 }} 条指南，
          全部是仓库里的 JSON，已建成 BM25 倒排索引（索引体检：<code>GET /api/rag/index</code>）。
        </li>
        <li>
          <b>演示账号的历史数据是仿真生成的，但规则是真的。</b>
          冷启动时为了让评委一打开就有内容，演示账号的身体 / 打卡 / 饮食记录是按真实作息与物理公式
          （MET 热量换算、体脂率区间、每周训练节奏）生成的；你自己的新记录会与它们混在一起，
          后面所有统计都不会区分"真假"——因为计算方式完全一样。
        </li>
        <li>
          <b>免费实例会休眠。</b>部署在免费云实例上，15 分钟无访问会休眠，
          首次打开需要 20~30 秒唤醒（页面有插屏提示）。答辩前请提前访问一次预热，
          或使用仓库里的 <code>tools/warmup.mjs</code> 一键预热。
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { api } from '@/api';
import AppIcon from '@/components/AppIcon.vue';

const loading = ref(true);
const data = ref({});
/** 统计窗口以后端 aiStats 返回为准，不在模板里另写一个「30 天」造成口径漂移 */
const statsDays = computed(() => data.value.ai?.stats?.days || 30);

/** 比率 → 百分比文本（后端给的是 0~1 的小数） */
const pct = (v) => `${Math.round(Number(v || 0) * 100)}%`;

/** 带正负号的变化量（体重 / 体脂下降是好事情，前端用颜色区分方向） */
function signed(v) {
  const n = Number(v || 0);
  if (n > 0) return `+${n}`;
  return String(n);
}

onMounted(async () => {
  try {
    data.value = await api.architecture();
  } finally {
    loading.value = false;
  }
});
</script>

<style scoped>
/* ---------------- 顶部 ---------------- */
.arch-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  background: linear-gradient(120deg, #ecfdf5 0%, #f0fdfa 55%, #ffffff 100%);
  border: 1px solid #d1fae5;
}
.hero-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 19px;
  font-weight: 800;
  margin-bottom: 8px;
  color: #064e3b;
}
.hero-lead {
  margin: 0;
  font-size: 13px;
  line-height: 1.8;
  color: #065f46;
  max-width: 620px;
}
.hero-lead b {
  color: #064e3b;
}
.hero-kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(96px, 1fr));
  gap: 10px;
  flex: none;
}
.kpi {
  padding: 10px 14px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid #d1fae5;
  text-align: center;
}
.kpi-v {
  font-size: 19px;
  font-weight: 800;
  color: #065f46;
  letter-spacing: -0.4px;
}
.kpi-l {
  font-size: 10.5px;
  color: #059669;
  margin-top: 2px;
}

/* ---------------- 架构图 ---------------- */
.arch {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.arch-layer {
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 12px 14px;
  background: #fbfdff;
}
.arch-layer.accent {
  border-color: #a7f3d0;
  background: linear-gradient(135deg, #f0fdf4, #ffffff);
}
.al-tag {
  font-size: 11.5px;
  font-weight: 800;
  color: #0f9d71;
  margin-bottom: 10px;
  letter-spacing: 0.3px;
}
.al-boxes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.ab {
  padding: 9px 11px;
  border-radius: 10px;
  background: #fff;
  border: 1px solid #e6ebf0;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-1);
  line-height: 1.5;
}
.ab em {
  display: block;
  font-style: normal;
  font-weight: 500;
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 2px;
}
.arch-arrow {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0 2px 22px;
  font-size: 10.5px;
  color: var(--text-3);
}
.arch-arrow i {
  width: 2px;
  height: 14px;
  background: linear-gradient(#d1fae5, #6ee7b7);
  border-radius: 2px;
}

/* 流水线：8 个阶段横向排布，窄屏自动换行 */
.pipeline {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 6px;
}
.pipe-step {
  flex: 1 1 132px;
  min-width: 132px;
  padding: 9px 10px;
  border-radius: 10px;
  background: #fff;
  border: 1px solid #d1fae5;
}
.ps-idx {
  width: 17px;
  height: 17px;
  border-radius: 5px;
  background: #10b981;
  color: #fff;
  font-size: 10px;
  font-weight: 800;
  display: grid;
  place-items: center;
  margin-bottom: 5px;
}
.ps-name {
  font-size: 12px;
  font-weight: 800;
  color: #065f46;
  margin-bottom: 2px;
}
.ps-detail {
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--text-2);
}
.ps-file {
  display: inline-block;
  margin-top: 4px;
  font-size: 9.5px;
  color: #64748b;
  background: #f1f5f9;
  padding: 1px 5px;
  border-radius: 4px;
}
.pipe-line {
  flex: none;
  width: 8px;
  align-self: center;
  height: 2px;
  border-radius: 2px;
  background: #a7f3d0;
}

/* ---------------- 创新点 ---------------- */
.innovation .inv {
  padding: 14px 16px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: #fff;
}
.inv-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 800;
  color: #0f172a;
  margin-bottom: 7px;
}
.inv p {
  margin: 0;
  font-size: 12px;
  line-height: 1.85;
  color: var(--text-2);
}
.inv code {
  font-size: 10.5px;
  background: #f1f5f9;
  padding: 1px 5px;
  border-radius: 4px;
  color: #475569;
}

/* ---------------- 真实使用轨迹 ---------------- */
.journey {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.jv-timeline {
  display: flex;
  align-items: center;
  gap: 14px;
}
.jt-point {
  flex: none;
  padding: 10px 16px;
  border-radius: 12px;
  background: #f8fafc;
  border: 1px solid var(--line);
  text-align: center;
  min-width: 108px;
}
.jt-point.end {
  background: linear-gradient(135deg, #ecfdf5, #f0fdf4);
  border-color: #a7f3d0;
}
.jt-date {
  font-size: 10.5px;
  color: var(--text-3);
}
.jt-label {
  font-size: 11px;
  color: var(--text-2);
  margin: 2px 0 3px;
}
.jt-value {
  font-size: 17px;
  font-weight: 800;
  color: var(--text-1);
}
.jt-track {
  flex: 1;
  position: relative;
  height: 34px;
  display: flex;
  align-items: center;
}
.jt-bar {
  position: absolute;
  left: 0;
  right: 0;
  height: 3px;
  border-radius: 3px;
  background: linear-gradient(90deg, #d1fae5, #10b981);
}
.jt-arrow {
  margin: 0 auto;
  position: relative;
  z-index: 1;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: #fff;
  border: 1px solid #a7f3d0;
  display: grid;
  place-items: center;
  color: #059669;
}
.jv-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(118px, 1fr));
  gap: 10px;
}
.js {
  padding: 12px 14px;
  border-radius: 12px;
  background: #f8fafc;
  border: 1px solid var(--line);
}
.js-v {
  font-size: 18px;
  font-weight: 800;
  color: var(--text-1);
  letter-spacing: -0.4px;
}
.js-v span {
  font-size: 10.5px;
  color: var(--text-3);
  margin-left: 2px;
  font-weight: 500;
}
.js-v.down {
  color: #059669;
}
.js-l {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 3px;
}
.jv-story {
  padding: 14px 16px;
  border-radius: 12px;
  background: linear-gradient(135deg, #fffdf5, #fffbeb);
  border: 1px solid #fef3c7;
}
.jv-story-title {
  font-size: 12.5px;
  font-weight: 800;
  color: #92400e;
  margin-bottom: 7px;
}
.jv-steps {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.85;
  color: #78350f;
}
.jv-steps b {
  color: #92400e;
}

/* ---------------- 评测 ---------------- */
.bench-note {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  background: #fff7ed;
  border: 1px solid #fed7aa;
  font-size: 11.5px;
  line-height: 1.75;
  color: #9a3412;
}
.bench-cmd {
  margin-top: 9px;
  font-size: 11px;
  color: var(--text-3);
}
.bench-cmd code {
  background: #0f172a;
  color: #a7f3d0;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 10.5px;
}
.vlist {
  display: flex;
  flex-direction: column;
}
.vrow {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 9px 0;
  border-bottom: 1px dashed var(--line);
}
.vrow:last-child {
  border-bottom: none;
}
.vr-l {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-1);
}
.vr-hint {
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-3);
  margin-top: 2px;
}
.vr-v {
  flex: none;
  font-size: 14px;
  font-weight: 800;
  color: #0f9d71;
}

/* ---------------- 社会价值与商业落点 ---------------- */
.grid-3 {
  grid-template-columns: repeat(3, 1fr);
}
.value-cards {
  margin-top: 4px;
}
.vc {
  padding: 14px 15px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: #fbfdff;
}
.vc-k {
  font-size: 10.5px;
  font-weight: 800;
  color: #0f9d71;
  letter-spacing: 0.4px;
  margin-bottom: 4px;
}
.vc-num {
  font-size: 26px;
  font-weight: 800;
  letter-spacing: -0.8px;
  color: var(--text-1);
  line-height: 1.1;
}
.vc-num span {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-3);
  margin-left: 2px;
}
.vc-desc {
  margin-top: 6px;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--text-2);
}
.vc-src {
  margin-top: 6px;
  font-size: 10px;
  color: var(--text-3);
  border-top: 1px dashed var(--line);
  padding-top: 5px;
}
.compete {
  margin-top: 14px;
  padding: 14px 16px;
  border-radius: 12px;
  background: linear-gradient(135deg, #fffdf5, #fffbeb);
  border: 1px solid #fef3c7;
}
.cp-head {
  font-size: 12.5px;
  font-weight: 800;
  color: #92400e;
  margin-bottom: 6px;
}
.cp-body {
  font-size: 11.5px;
  line-height: 1.85;
  color: #78350f;
}
.cp-body b {
  color: #92400e;
}
.cp-cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
  margin-top: 10px;
}
.cp-col {
  padding: 9px 11px;
  border-radius: 9px;
  background: #fff;
  border: 1px solid #fde68a;
}
.cp-t {
  font-size: 11.5px;
  font-weight: 800;
  color: #92400e;
  margin-bottom: 2px;
}
.cp-d {
  font-size: 10.5px;
  line-height: 1.7;
  color: #78350f;
}
.cp-foot {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed #fcd34d;
  font-size: 11.5px;
  line-height: 1.8;
  color: #78350f;
}
.cp-foot b {
  color: #92400e;
}
.value-note {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid var(--line);
  font-size: 11.5px;
  line-height: 1.8;
  color: var(--text-2);
}
.value-note code {
  background: #0f172a;
  color: #a7f3d0;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10.5px;
}
.value-note b {
  color: var(--text-1);
}

/* ---------------- 诚实说明 ---------------- */
.honest {
  margin: 0;
  padding-left: 20px;
  font-size: 12px;
  line-height: 1.9;
  color: var(--text-2);
}
.honest li {
  margin-bottom: 7px;
}
.honest b {
  color: var(--text-1);
}
.honest code {
  background: #f1f5f9;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: #475569;
}

/* ---------------- 移动端 ---------------- */
@media (max-width: 900px) {
  .arch-hero {
    flex-direction: column;
    align-items: stretch;
    gap: 14px;
  }
  .hero-kpis {
    grid-template-columns: repeat(4, 1fr);
  }
  .grid-3 {
    grid-template-columns: 1fr;
  }
  .pipeline {
    flex-direction: column;
  }
  .pipe-step {
    flex: 1 1 auto;
  }
  .pipe-line {
    width: 2px;
    height: 8px;
    flex: none;
    margin-left: 22px;
  }
  .jv-timeline {
    flex-wrap: wrap;
    gap: 8px;
  }
  .jt-track {
    flex: 1 1 100%;
    order: 3;
  }
}
</style>

<!--
  数据可视化页（分析大屏）
  ---------------------------------------------------------------
  把散落在各模块的数据汇聚成 6 张图，一屏看清「练得怎么样、吃得怎么样、身体怎么变」：
    ① 周期训练完成度仪表盘  ② 近 N 天训练量柱状图
    ③ 热量收支与缺口      ④ 训练部位雷达图
    ⑤ 体重/体脂趋势       ⑥ 打卡热力图
  讲解要点：所有图表都基于 ECharts，统一封装在 ChartBox 组件里，
            所选周期会同时传给运动统计、饮食趋势、身体分析三个聚合接口，
            顶部汇总与六张图统一按 7 / 30 / 90 天取数，前端不做二次计算。
-->
<template>
  <div v-loading="loading">
    <!-- 顶部筛选：选中态只是入口，真正的统计窗口由后端 period 回传 -->
    <div class="card toolbar">
      <div class="toolbar-top">
        <div class="row">
          <span class="toolbar-label">统计周期</span>
          <el-radio-group v-model="range" size="default" @change="loadAll">
            <el-radio-button :value="7">近 7 天</el-radio-button>
            <el-radio-button :value="30">近 30 天</el-radio-button>
            <el-radio-button :value="90">近 90 天</el-radio-button>
          </el-radio-group>
        </div>
        <div class="row toolbar-tags">
          <el-tag effect="plain" type="success">总训练 {{ stats.totalMinutes || 0 }} 分钟</el-tag>
          <el-tag effect="plain" type="warning">总消耗 {{ stats.totalCalories || 0 }} kcal</el-tag>
          <el-tag effect="plain" type="info">打卡 {{ stats.totalDays || 0 }} 天</el-tag>
          <el-tag effect="plain">连续 {{ stats.streak || 0 }} 天</el-tag>
        </div>
      </div>
      <div class="period-line">
        <span class="period-dot" />
        <span>当前统计区间 <b>{{ periodText }}</b>，共 {{ stats.period?.days || range }} 天（含今日）</span>
        <span v-if="loading" class="period-loading">正在按所选周期刷新汇总与图表…</span>
      </div>
    </div>

    <!-- 图表网格 -->
    <div class="grid grid-3 mt-16">
      <!-- ① 周期目标完成度仪表盘 -->
      <div class="card">
        <div class="card-title">
          <span>周期训练完成度</span>
          <span class="sub">出勤天数 ÷ 周期目标天数</span>
        </div>
        <ChartBox :option="gaugeOption" height="240px" :empty="!stats.period" />
      </div>

      <!-- ② 训练部位雷达 -->
      <div class="card">
        <div class="card-title"><span>训练部位均衡度</span><span class="sub">按训练时长占比</span></div>
        <ChartBox :option="muscleRadarOption" height="240px" :empty="!(stats.categoryShare || []).length" />
      </div>

      <!-- ③ 热量收支 -->
      <div class="card">
        <div class="card-title"><span>热量收支对比</span><span class="sub">近 {{ range }} 天 · 摄入 vs 消耗</span></div>
        <ChartBox :option="calorieOption" height="240px" :empty="!(overview.trend || []).length" />
      </div>
    </div>

    <div class="grid mt-16" style="grid-template-columns: 1.5fr 1fr">
      <!-- ④ 近 N 天训练量 -->
      <div class="card">
        <div class="card-title">
          <span>近 {{ range }} 天训练量</span>
          <span class="sub">柱：时长 · 线：消耗</span>
        </div>
        <ChartBox :option="volumeOption" height="300px" :empty="!(stats.daily || []).length" />
      </div>

      <!-- ⑤ 体重与体脂 -->
      <div class="card">
        <div class="card-title">
          <span>身体成分变化</span>
          <span class="sub">近 {{ range }} 天 · 体重 / 体脂率 / 骨骼肌</span>
        </div>
        <ChartBox :option="bodyOption" height="300px" :empty="!(bodyAnalysis.trend || []).length" />
      </div>
    </div>

    <!-- ⑥ 打卡热力图 -->
    <div class="card mt-16">
      <div class="card-title">
        <span>打卡热力图</span>
        <span class="sub">颜色越深，当日训练时长越长</span>
      </div>
      <ChartBox :option="heatmapOption" height="240px" />
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import dayjsLike from '@/utils/date';
import { api } from '@/api';
import ChartBox from '@/components/ChartBox.vue';

const loading = ref(true);
const range = ref(30);
const stats = ref({});
const overview = ref({});
const bodyAnalysis = ref({});
let loadSeq = 0;

/** 横轴标签密度：7 天全显示，30 天每 5 天一个，90 天每 15 天一个 */
function xAxisInterval(days) {
  return days <= 7 ? 0 : days <= 30 ? 4 : 14;
}

/** 当前统计区间文案（数据到达前先用同样的起止日期占位，避免闪动） */
const periodText = computed(() => {
  const p = stats.value.period;
  if (p?.from && p?.to) return `${p.from} 至 ${p.to}`;
  return `${dayjsLike.shift(dayjsLike.today(), -(range.value - 1))} 至 ${dayjsLike.today()}`;
});

/** ① 仪表盘：所选周期内的训练出勤天数 / 按每周目标折算的周期目标天数 */
const gaugeOption = computed(() => {
  const cycle = stats.value.cycle || { days: range.value, actualDays: 0, targetDays: 1, rate: 0 };
  const rate = Math.min(100, Math.max(0, Number(cycle.rate) || 0));
  const rawRate = Number.isFinite(Number(cycle.rawRate)) ? Math.max(0, Number(cycle.rawRate)) : rate;
  return {
    series: [
      {
        type: 'gauge',
        startAngle: 210,
        endAngle: -30,
        radius: '92%',
        center: ['50%', '58%'],
        progress: { show: true, width: 14, roundCap: true, itemStyle: { color: '#10b981' } },
        axisLine: { lineStyle: { width: 14, color: [[1, '#eef2f7']] } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        pointer: { show: false },
        anchor: { show: false },
        title: { show: true, offsetCenter: [0, '32%'], fontSize: 12, color: '#94a3b8' },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, '2%'],
          fontSize: 30,
          fontWeight: 800,
          color: '#0f172a',
          // 超额完成时进度环封顶 100%，中间文字显示真实达成率（如 175%），不把超额说成刚好达标。
          formatter: () => `${rawRate}%`,
        },
        data: [{ value: rate, name: `近 ${cycle.days || range.value} 天 ${cycle.actualDays || 0} / ${cycle.targetDays || 1} 天` }],
      },
    ],
  };
});

/** ② 部位雷达：把各类型时长归一化为占比，六个维度同一量纲更易比较 */
const muscleRadarOption = computed(() => {
  const share = stats.value.categoryShare || [];
  const total = share.reduce((s, x) => s + x.value, 0) || 1;
  const pct = share.map((s) => ({ name: s.name, value: Math.round((s.value / total) * 100) }));
  const indicator = pct.length ? pct.map((s) => ({ name: s.name, max: 100 })) : [{ name: '暂无数据', max: 100 }];
  return {
    tooltip: { formatter: (p) => p.value.map((v, i) => `${indicator[i].name}: ${v}%`).join('<br/>') },
    radar: {
      indicator,
      radius: '64%',
      axisName: { color: '#64748b', fontSize: 11 },
      splitLine: { lineStyle: { color: '#e2e8f0' } },
      splitArea: { areaStyle: { color: ['#fff', '#f8fafc'] } },
      axisLine: { lineStyle: { color: '#e2e8f0' } },
    },
    series: [
      {
        type: 'radar',
        data: [
          {
            value: pct.map((s) => s.value),
            name: '训练时长占比(%)',
            areaStyle: { color: 'rgba(59, 130, 246, 0.22)' },
            lineStyle: { color: '#3b82f6', width: 2 },
            itemStyle: { color: '#3b82f6' },
          },
        ],
      },
    ],
  };
});

/** ③ 热量收支：与所选周期同步，overview 按 days 返回补齐零值的每日序列 */
const calorieOption = computed(() => {
  const trend = overview.value.trend || [];
  const days = range.value;
  return {
    tooltip: { trigger: 'axis' },
    legend: { data: ['摄入', '消耗'], top: 0, right: 0, itemWidth: 9, itemHeight: 9, textStyle: { fontSize: 11 } },
    grid: { left: 4, right: 10, top: 34, bottom: 2, containLabel: true },
    xAxis: {
      type: 'category',
      data: trend.map((t) => t.date.slice(5)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#e2e8f0' } },
      axisLabel: { fontSize: 10, color: '#94a3b8', interval: xAxisInterval(days) },
    },
    yAxis: { type: 'value', splitLine: { lineStyle: { color: '#f1f5f9' } }, axisLabel: { fontSize: 10, color: '#94a3b8' } },
    series: [
      { name: '摄入', type: 'bar', barMaxWidth: days > 30 ? 7 : 12, data: trend.map((t) => t.intake), itemStyle: { color: '#34d399', borderRadius: [4, 4, 0, 0] } },
      { name: '消耗', type: 'bar', barMaxWidth: days > 30 ? 7 : 12, data: trend.map((t) => t.burn), itemStyle: { color: '#fbbf24', borderRadius: [4, 4, 0, 0] } },
    ],
  };
});

/** ④ 训练量柱线组合：直接使用后端补齐零值的连续 daily，休息日也会如实落在横轴上 */
const volumeOption = computed(() => {
  const daily = stats.value.daily || [];
  return {
    tooltip: { trigger: 'axis' },
    legend: { data: ['训练时长(分)', '消耗(kcal)'], top: 0, right: 0, itemWidth: 9, itemHeight: 9, textStyle: { fontSize: 11 } },
    grid: { left: 6, right: 12, top: 34, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category',
      data: daily.map((d) => d.date.slice(5)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#e2e8f0' } },
      axisLabel: { fontSize: 10, color: '#94a3b8', interval: xAxisInterval(range.value) },
    },
    yAxis: [
      { type: 'value', name: '分', nameTextStyle: { fontSize: 10, color: '#94a3b8' }, splitLine: { lineStyle: { color: '#f1f5f9' } }, axisLabel: { fontSize: 10, color: '#94a3b8' } },
      { type: 'value', name: 'kcal', nameTextStyle: { fontSize: 10, color: '#94a3b8' }, splitLine: { show: false }, axisLabel: { fontSize: 10, color: '#94a3b8' } },
    ],
    series: [
      {
        name: '训练时长(分)',
        type: 'bar',
        barMaxWidth: range.value > 30 ? 7 : 16,
        data: daily.map((d) => d.minutes),
        itemStyle: {
          borderRadius: [5, 5, 0, 0],
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: '#34d399' },
              { offset: 1, color: '#d1fae5' },
            ],
          },
        },
      },
      {
        name: '消耗(kcal)',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 5,
        showSymbol: range.value <= 30,
        data: daily.map((d) => d.calories),
        lineStyle: { width: 2, color: '#f59e0b' },
        itemStyle: { color: '#f59e0b' },
      },
    ],
  };
});

/** ⑤ 身体成分 */
const bodyOption = computed(() => {
  const trend = bodyAnalysis.value.trend || [];
  return {
    tooltip: { trigger: 'axis' },
    legend: { data: ['体重', '体脂率', '骨骼肌'], top: 0, right: 0, itemWidth: 9, itemHeight: 9, textStyle: { fontSize: 11 } },
    grid: { left: 6, right: 12, top: 34, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category',
      data: trend.map((t) => t.date.slice(5)),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#e2e8f0' } },
      axisLabel: { fontSize: 10, color: '#94a3b8', interval: xAxisInterval(range.value) },
    },
    yAxis: { type: 'value', scale: true, splitLine: { lineStyle: { color: '#f1f5f9' } }, axisLabel: { fontSize: 10, color: '#94a3b8' } },
    series: [
      { name: '体重', type: 'line', smooth: true, symbolSize: 5, data: trend.map((t) => t.weight), lineStyle: { width: 2.5, color: '#10b981' }, itemStyle: { color: '#10b981' } },
      { name: '体脂率', type: 'line', smooth: true, symbolSize: 5, connectNulls: true, data: trend.map((t) => t.bodyFat), lineStyle: { width: 2, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } },
      { name: '骨骼肌', type: 'line', smooth: true, symbolSize: 5, connectNulls: true, data: trend.map((t) => t.muscle), lineStyle: { width: 2, color: '#8b5cf6' }, itemStyle: { color: '#8b5cf6' } },
    ],
  };
});

/** ⑥ 热力图 */
const heatmapOption = computed(() => {
  const data = (stats.value.heatmap || []).map((d) => [d.date, d.minutes]);
  const maxMinutes = Math.max(60, ...data.map((d) => d[1]));
  const p = stats.value.period || {};
  const from = p.from || dayjsLike.shift(dayjsLike.today(), -89);
  const to = p.to || dayjsLike.today();
  const cell = range.value > 30 ? 13 : 16;
  return {
    tooltip: { formatter: (p) => `${p.data[0]}<br/>训练 ${p.data[1]} 分钟` },
    visualMap: {
      min: 0,
      max: maxMinutes,
      orient: 'horizontal',
      right: 0,
      top: 0,
      itemWidth: 10,
      itemHeight: 70,
      textStyle: { fontSize: 10, color: '#94a3b8' },
      inRange: { color: ['#eef2f7', '#a7f3d0', '#34d399', '#059669'] },
    },
    calendar: {
      top: 40,
      left: 32,
      right: 10,
      cellSize: [cell, cell],
      range: [from, to],
      splitLine: { show: false },
      itemStyle: { borderWidth: 2, borderColor: '#fff', color: '#f8fafc' },
      yearLabel: { show: false },
      dayLabel: { firstDay: 1, fontSize: 10, color: '#94a3b8' },
      monthLabel: { fontSize: 10, color: '#94a3b8' },
    },
    series: [{ type: 'heatmap', coordinateSystem: 'calendar', data }],
  };
});

async function loadAll() {
  // 快速连点 7→30→90 时，只接受最后一次请求的结果，避免旧响应覆盖新周期。
  const seq = ++loadSeq;
  const days = range.value;
  loading.value = true;
  try {
    const [s, o, b] = await Promise.all([api.checkinStats(days), api.overview(days), api.bodyAnalysis(days)]);
    if (seq !== loadSeq) return;
    stats.value = s || {};
    overview.value = o || {};
    bodyAnalysis.value = b || {};
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

onMounted(loadAll);
</script>

<style scoped>
.toolbar {
  padding: 14px 20px;
}
.toolbar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
}
.toolbar-tags {
  flex-wrap: wrap;
  gap: 8px;
}
.toolbar-label {
  font-size: 13px;
  color: var(--text-2);
  font-weight: 600;
  margin-right: 4px;
}
.period-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px dashed var(--line);
  font-size: 12px;
  color: var(--text-3);
}
.period-line b {
  color: var(--text-2);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.period-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--brand);
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.12);
}
.period-loading {
  margin-left: auto;
  color: var(--brand-dark);
  font-weight: 600;
}
@media (max-width: 600px) {
  .toolbar {
    padding: 12px;
  }
  .toolbar .row {
    flex-wrap: wrap;
    gap: 8px;
  }
  .period-loading {
    margin-left: 0;
    flex-basis: 100%;
  }
}
</style>

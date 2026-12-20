/**
 * 前端入口
 * ---------------------------------------------------------------------------
 * 技术栈：Vue 3（Composition API）+ Vite + Pinia + Vue Router + Element Plus + ECharts
 * 选择理由（技术文档「技术架构」章节）：
 *   · Vue 3 Composition API：逻辑按功能聚合，配合 <script setup> 代码量比 Options API 少 30%；
 *   · Vite：冷启动毫秒级、HMR 极快，开发体验好，构建产物支持按需拆包；
 *   · Element Plus：国内生态最完整的 Vue3 组件库，中后台表单/表格/弹窗开箱即用；
 *   · ECharts：图表类型最全（折线/柱状/雷达/饼图/热力图/仪表盘），中文文档完善，
 *     完全满足「数据可视化」需求，且支持按需引入减小体积；
 *   · Pinia：Vue 官方推荐的状态管理，比 Vuex 更简洁，TS 友好。
 *
 * 体积优化说明（重要）：
 *   这里**不再全量注册 Element Plus**（原 app.use(ElementPlus) + 全量 index.css 约 1.15MB）。
 *   改为在 vite.config.js 里用 unplugin-vue-components + ElementPlusResolver 做编译期按需引入，
 *   模板里写 <el-button> 就会自动引入该组件与其样式。
 *   注意：ElMessage / ElMessageBox 是显式 import 的函数式 API，不经过模板解析；
 *   实测构建产物里没有它们的基础 CSS，确认框会变成透明无样式的裸文字（国赛体验优化时发现）。
 *   因此这里只补这两个函数式组件的基础样式，仍然保持按需加载，不引入全量 Element Plus CSS。
 *   中文语言包通过 App.vue 的 <el-config-provider :locale="zhCn"> 提供，不再全局注入。
 *
 *   图标仍保留全量注册：因为侧边栏菜单用 `<component :is="item.icon" />` 动态渲染（图标名是字符串），
 *   编译期无法静态分析，全量注册（约 150KB）是最稳妥的做法。
 */
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import * as ElementPlusIconsVue from '@element-plus/icons-vue';
import 'element-plus/es/components/message/style/css';
import 'element-plus/es/components/message-box/style/css';
import './styles/index.css';
import App from './App.vue';
import router from './router';

const app = createApp(App);

// 全局注册 Element Plus 图标（<el-icon><Plus /></el-icon> 与动态 <component :is> 都依赖它）
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component);
}

app.use(createPinia());
app.use(router);

app.mount('#app');

/**
 * 移除首屏插屏（index.html 里的 #splash）
 * ---------------------------------------------------------------------------
 * 免费实例冷启动 20~30 秒时，用户至少能看到品牌 + 进度动画 + 「首次访问需要唤醒服务」的提示，
 * 而不是一片白屏。挂载完成后再淡出移除，避免它一直盖住界面（之前踩过一次坑：
 * 整页 loading 遮罩没关掉，按钮全被挡住点不动）。
 */
function removeSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  splash.classList.add('splash-hide');
  setTimeout(() => splash.remove(), 400);
}
removeSplash();

/**
 * 后台「唤醒」探测：真正的冷启动是服务端在睡觉，页面已经在跑了但首批接口会超时。
 * 这里在页面隐藏前每 10 分钟轻量 ping 一次健康检查，让演示期间实例不会中途睡回去；
 * 页面不可见时不发请求，避免无意义的流量。
 */
function keepWarm() {
  const ping = () => {
    if (document.visibilityState !== 'visible') return;
    fetch('/api/health', { method: 'GET', credentials: 'include' }).catch(() => {});
  };
  ping();
  setInterval(ping, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') ping();
  });
}
keepWarm();

/**
 * 国赛体验优化 · 浏览器端回归验收
 * ===========================================================================
 * 对应《SmartFit 体验报告》的 7 条发现，在真实 Edge（无头 CDP）里逐条复验：
 *   ① 数据可视化切 7 / 30 / 90 天：顶部汇总、统计区间、六张图真的随周期变化
 *   ② 个人中心与技术架构页的 AI 调用：同为近 30 天，数字一致
 *   ③ 识图能力：正常时不出现 .env 旧提示；接口失败时显示「读取失败 + 重试」而非「未配置」
 *   ④ 身体数据：默认带入最近体重；相对上次偏差 ≥5 kg 保存前二次确认且取消不写库
 *   ⑤ 预置计划：4 周 × 15 动作均为逐条、非空、不重复的提示（接口侧核对）
 *   ⑥ 390px 移动端：12 页标题单行、不换行、不与顶栏右侧重叠
 *   ⑦ 社区：标题、副标题、排序与「分钟数」展示一致（接口侧核对降序）
 *
 * 用法（先启动一个已构建前端的后端实例）：
 *   $env:APP_URL='http://127.0.0.1:3100'; $env:API_URL='http://127.0.0.1:3100'
 *   node tools/verify-national-qa.mjs
 * 截图输出：logs/验收截图-体验优化/（已在 .gitignore 中，不污染仓库）
 *
 * 只读原则：除「异常体重二次确认后点取消」外不提交任何表单；AI 统计页只读不调用模型。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = Number(process.env.CDP_PORT || 9366);
const PROFILE = path.join(process.env.TEMP || '.', 'edge-national-qa');
const APP = (process.env.APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const API = (process.env.API_URL || APP).replace(/\/+$/, '');
const SHOT_DIR = path.join(ROOT, 'logs', '验收截图-体验优化');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `　${detail}` : ''}`);
}
const must = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        Promise.resolve(this.listeners.get(msg.method)(msg.params)).catch((err) => console.error('CDP 事件处理失败:', err.message));
      }
    });
  }
  on(method, fn) {
    this.listeners.set(method, fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 60000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('页面 JS 异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result?.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOT_DIR, name);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
}

async function waitFor(cdp, expression, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await cdp.eval(expression)) return true;
    } catch {
      /* 页面正在导航，下一轮再试 */
    }
    await sleep(250);
  }
  return false;
}

async function api(pathname, { token, method = 'GET', body } = {}) {
  const res = await fetch(API + pathname, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (json.code !== 0) throw new Error(`${pathname} → ${res.status} ${json.message || '请求失败'}`);
  return json.data;
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  console.log(`\n========== 国赛体验优化 · 回归验收 ==========\nAPP=${APP}\nAPI=${API}\n`);

  // ---------------- 0. 准备接口基线：UI 对照值全部来自真实 API ----------------
  const login = await api('/api/auth/login', { method: 'POST', body: { username: 'demo', password: '123456' } });
  const token = login.token;
  const user = JSON.stringify(login.user);
  const statsByDay = {};
  for (const d of [7, 30, 90]) statsByDay[d] = await api(`/api/checkin/stats?days=${d}`, { token });
  const aiProfile = await api('/api/ai/stats', { token });
  const arch = await api('/api/meta/architecture', { token });
  const visionStatus = await api('/api/ai/status', { token });
  const visionCap = await api('/api/food-scan/capability', { token });
  const bodyAna = await api('/api/body/analysis', { token });
  const bodyBefore = await api('/api/body/records?limit=365', { token });
  const planList = await api('/api/plan/list', { token });
  const plan = await api(`/api/plan/${planList[0].id}`, { token });
  const leaderboard = await api('/api/community/leaderboard', { token });

  // ---------------- 1. 启动 Edge 并注入演示账号登录态 ----------------
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const proc = spawn(
    EDGE,
    ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank'],
    { stdio: 'ignore' },
  );
  let targets = null;
  for (let i = 0; i < 50; i += 1) {
    await sleep(400);
    try {
      targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      if (targets.length) break;
    } catch {
      /* 调试端口还没起来 */
    }
  }
  must(targets?.length, '无法连接 Edge 调试端口');
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  async function viewport(width, height, mobile = false) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    if (mobile) {
      await cdp.send('Emulation.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      });
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
  }
  async function go(route, marker, timeoutMs = 30000) {
    let lastReason = '';
    // 公网免费实例偶发单次导航被网关重置/资源未回来：只重试导航这一层，不掩盖真正的页面断言失败。
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await cdp.send('Page.navigate', { url: APP + route }).catch(() => {});
      const shell = await waitFor(cdp, `document.readyState === 'complete' && Boolean(document.querySelector('.topbar .page-title'))`, timeoutMs);
      if (!shell) {
        lastReason = `${route} 应用外壳未渲染（第 ${attempt} 次）`;
        await sleep(1200);
        continue;
      }
      if (marker) {
        const ok = await waitFor(cdp, `document.body.innerText.includes(${JSON.stringify(marker)})`, 18000);
        if (!ok) {
          lastReason = `${route} 未等到文案「${marker}」（第 ${attempt} 次）`;
          await sleep(1000);
          continue;
        }
      }
      await sleep(450);
      return;
    }
    throw new Error(lastReason || `${route} 导航失败`);
  }

  try {
    await viewport(1440, 1000, false);
    await cdp.send('Page.navigate', { url: APP + '/login' });
    must(await waitFor(cdp, `document.readyState === 'complete' && location.origin !== 'null'`, 20000), '登录页未打开');
    await cdp.eval(`localStorage.setItem('smartfit_token', ${JSON.stringify(token)}); localStorage.setItem('smartfit_user', ${JSON.stringify(user)}); 'ok'`);

    // =====================================================================
    // ① 数据可视化：切换 7 / 30 / 90 天，汇总、区间、六张画布都要变
    // =====================================================================
    console.log('① 数据可视化 · 统计周期真正联动');
    // 高度留足整页图表；无头 Edge 在 1330 这类非惯用高度曾出现合成器分块残影，1850 实测稳定。
    await viewport(1440, 1850, false);
    await go('/analytics', '当前统计区间');
    const readAnalytics = () =>
      cdp.eval(`(() => {
        const q = (s) => document.querySelector(s);
        const tags = [...document.querySelectorAll('.toolbar-tags .el-tag')].map((x) => x.innerText.trim());
        const period = (q('.period-line')?.innerText || '').replace(/\\s+/g, ' ').trim();
        const visibleMasks = [...document.querySelectorAll('.content .el-loading-mask')].filter((m) => getComputedStyle(m).display !== 'none').length;
        const canvases = [...document.querySelectorAll('.chart-wrap canvas')];
        const hashes = canvases.map((c) => {
          // 用像素数据而非 DOM 文本判断：ECharts 画在 canvas 上，真正重绘才算图表换了数据。
          const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          let h = 2166136261;
          for (let i = 0; i < px.length; i += 97) { h ^= px[i]; h = Math.imul(h, 16777619); }
          return (h >>> 0).toString(16);
        });
        return { tags, period, visibleMasks, canvasCount: canvases.length, sizes: canvases.map((c) => c.width + '×' + c.height), hashes };
      })()`);
    const byDay = {};
    for (const d of [7, 90, 30]) {
      const expect = statsByDay[d];
      const clicked = await cdp.eval(`(() => {
        const el = [...document.querySelectorAll('.el-radio-button')].find((x) => x.innerText.includes('近 ${d} 天'));
        if (!el) return false;
        (el.querySelector('input') || el).click();
        return true;
      })()`);
      must(clicked, `找不到「近 ${d} 天」按钮`);
      const ready = await waitFor(
        cdp,
        `(() => { const t = [...document.querySelectorAll('.toolbar-tags .el-tag')].map((x) => x.innerText.trim()).join('|'); return t.includes('总训练 ${expect.totalMinutes} 分钟') && ![...document.querySelectorAll('.content .el-loading-mask')].some((m) => getComputedStyle(m).display !== 'none'); })()`,
        20000,
      );
      must(ready, `${d} 天视图未返回预期汇总`);
      await sleep(1350); // 等 ECharts 动画落定后再读像素
      const view = await readAnalytics();
      byDay[d] = view;
      check(
        `近 ${d} 天 · 顶部四项汇总`,
        view.tags.includes(`总训练 ${expect.totalMinutes} 分钟`) &&
          view.tags.includes(`总消耗 ${expect.totalCalories} kcal`) &&
          view.tags.includes(`打卡 ${expect.totalDays} 天`) &&
          view.tags.includes(`连续 ${expect.streak} 天`),
        view.tags.join(' / '),
      );
      check(`近 ${d} 天 · 区间标注回传`, view.period.includes(expect.period.from) && view.period.includes(expect.period.to) && view.period.includes(`共 ${d} 天（含今日）`), view.period);
      check(`近 ${d} 天 · 六张图均渲染`, view.canvasCount === 6 && view.visibleMasks === 0 && view.hashes.every(Boolean), `${view.canvasCount} 张 canvas · ${view.sizes.join(' ')}`);
      await cdp.shot(`desktop-analytics-${d}d.png`);
    }
    const changed = (a, b) => a.hashes.filter((h, i) => h !== b.hashes[i]).length;
    check('7→30 天 · 六张图全部重绘', changed(byDay[7], byDay[30]) === 6, `${changed(byDay[7], byDay[30])}/6 张像素变化`);
    check('30→90 天 · 六张图全部重绘', changed(byDay[30], byDay[90]) === 6, `${changed(byDay[30], byDay[90])}/6 张像素变化`);
    check('三档汇总严格递增（非静态假数据）', statsByDay[7].totalMinutes < statsByDay[30].totalMinutes && statsByDay[30].totalMinutes < statsByDay[90].totalMinutes, `${statsByDay[7].totalMinutes} → ${statsByDay[30].totalMinutes} → ${statsByDay[90].totalMinutes} 分钟`);

    // =====================================================================
    // ② AI 调用口径：个人中心 vs 技术架构，同为近 30 天且数字一致
    // =====================================================================
    console.log('\n② AI 运行统计 · 两页同一口径');
    await viewport(1440, 1120, false);
    await go('/profile', 'AI 运行统计');
    // 线上免费实例偶尔较慢：必须等到卡片里的调用数与刚取回的接口基线一致、平台信息也渲染完，
    // 否则会把「骨架先渲染为 0，异步数据还在路上」误判成产品口径不一致（页面本身有加载态，无需改）。
    must(await waitFor(cdp, `(() => { const c = [...document.querySelectorAll('.card')].find((x) => x.innerText.includes('AI 运行统计')); const v = Number((c?.querySelector('.stat-mini .sm-value')?.innerText || '').replace(/[^0-9]/g, '')); const p = [...document.querySelectorAll('.card')].find((x) => x.innerText.includes('平台信息')); return Boolean(c) && /近\\s*30\\s*天/.test(c.innerText) && v === ${aiProfile.totalCalls} && /已启用/.test(p?.innerText || ''); })()`, 30000), '个人中心 AI 统计/平台信息未加载完成');
    const profileView = await cdp.eval(`(() => {
      const c = [...document.querySelectorAll('.card')].find((x) => x.innerText.includes('AI 运行统计'));
      const text = c.innerText;
      const first = c.querySelector('.stat-mini .sm-value')?.innerText.replace(/[^0-9]/g, '');
      const platform = [...document.querySelectorAll('.card')].find((x) => x.innerText.includes('平台信息'))?.innerText || '';
      return { days: Number((text.match(/近\\s*(\\d+)\\s*天/) || [])[1]), calls: Number(first), scope: c.querySelector('.scope-note')?.innerText.replace(/\\s+/g, ' ').trim() || '', platform, old7: text.includes('最近 7 天'), rawScene: document.body.innerText.includes('meal-advice'), table: c.querySelector('.el-table')?.innerText || '' };
    })()`);
    check('个人中心 · 标签为近 30 天', profileView.days === 30 && !profileView.old7, `days=${profileView.days}，calls=${profileView.calls}`);
    check('个人中心 · 与 /api/ai/stats 一致', profileView.calls === aiProfile.totalCalls && aiProfile.days === 30, `接口 ${aiProfile.totalCalls} 次 · 页面 ${profileView.calls} 次`);
    check('个人中心 · 明示取数口径', profileView.scope.includes('近 30 天') && profileView.scope.includes('/api/ai/stats'), profileView.scope);
    check('平台信息 · 多模态为已启用', profileView.platform.includes('多模态识别') && profileView.platform.includes('已启用'), '与识图能力接口一致');
    check('AI 场景明细 · 英文内部代号已中文化', !profileView.rawScene && (!aiProfile.byScene.some((x) => x.scene === 'meal-advice') || profileView.table.includes('餐食评估')), 'meal-advice → 餐食评估');
    await cdp.shot('desktop-profile-ai-window.png');

    await go('/architecture', '技术架构与创新点');
    must(await waitFor(cdp, `(() => { const k = [...document.querySelectorAll('.hero-kpis .kpi')].find((x) => /AI 调用/.test(x.innerText)); const v = Number((k?.querySelector('.kpi-v')?.innerText || '').trim()); const h = [...document.querySelectorAll('.honest li')].find((x) => x.innerText.includes('真实调用')); return v === ${arch.ai.stats.totalCalls} && Boolean(h) && h.innerText.includes(String(v)); })()`, 30000), '技术架构 AI 指标未加载完成');
    const archView = await cdp.eval(`(() => {
      const k = [...document.querySelectorAll('.hero-kpis .kpi')].find((x) => x.innerText.includes('AI 调用'));
      return { label: k?.querySelector('.kpi-l')?.innerText.trim() || '', value: Number(k?.querySelector('.kpi-v')?.innerText.trim()), honest: [...document.querySelectorAll('.honest li')].find((x) => x.innerText.includes('真实调用'))?.innerText.replace(/\\s+/g, ' ').trim() || '' };
    })()`);
    check('技术架构 · 标签同为近 30 天', archView.label.includes('近 30 天') && archView.honest.includes('近 30 天真实调用'), archView.label);
    check('技术架构 · 与个人中心/接口三方一致', archView.value === profileView.calls && archView.value === arch.ai.stats.totalCalls && arch.ai.stats.days === 30, `页面 ${archView.value} = 个人中心 ${profileView.calls} = 接口 ${arch.ai.stats.totalCalls}`);

    // =====================================================================
    // ③ 识图能力三态：就绪不报错、失败不冒充未配置、可重试恢复
    // =====================================================================
    console.log('\n③ 拍照识热量 · 能力状态不再自相矛盾');
    await viewport(1440, 1000, false);
    await go('/food-scan', 'AI 拍照识热量');
    must(await waitFor(cdp, `document.querySelector('.hero-chips')?.innerText.includes('服务已就绪')`, 20000), '识图能力就绪态未出现');
    const scanView = await cdp.eval(`(() => ({ chips: document.querySelector('.hero-chips')?.innerText.replace(/\\s+/g, ' ').trim() || '', page: document.body.innerText, pickers: document.querySelectorAll('.pick-overlay').length }))()`);
    check('拍照页 · 已就绪且无过时配置提示', scanView.chips.includes('多模态 AI 已就绪') && scanView.chips.includes(visionCap.model) && !/AI_VISION_MODEL|server\/\.env|未启用视觉模型/.test(scanView.page), scanView.chips);
    check('拍照页 · 相机/相册入口真实可用', scanView.pickers === 2, `${scanView.pickers} 个上传入口`);
    await cdp.shot('desktop-foodscan-ready.png');

    await go('/diet', '拍照识别食物热量');
    must(await waitFor(cdp, `document.body.innerText.includes('视觉识别已就绪')`, 20000), '饮食页识图未进入就绪态');
    const dietText = await cdp.eval(`document.body.innerText`);
    check('饮食页 · 同步显示已就绪', dietText.includes('多模态 AI · 视觉识别已就绪') && !/AI_VISION_MODEL|未配置视觉模型|server\/\.env/.test(dietText), '旧提示已清除');

    // 模拟能力接口返回 500：页面应明确显示「状态读取失败 + 重试」，而不是误判「未配置」。
    cdp.on('Fetch.requestPaused', async (params) => {
      if (params.request.url.includes('/api/food-scan/capability')) {
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 500,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
          body: Buffer.from(JSON.stringify({ code: 500, message: '模拟：能力探测接口暂不可用', data: null })).toString('base64'),
        });
      } else {
        await cdp.send('Fetch.continueRequest', { requestId: params.requestId });
      }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api/food-scan/capability*', requestStage: 'Request' }] });
    await go('/food-scan', 'AI 拍照识热量');
    must(await waitFor(cdp, `document.querySelector('.hero-chips')?.innerText.includes('识图状态读取失败')`, 20000), '能力探测失败态未显示');
    const errorView = await cdp.eval(`(() => ({ chips: document.querySelector('.hero-chips')?.innerText.replace(/\\s+/g, ' ').trim() || '', hasRetry: Boolean(document.querySelector('.cap-retry')), page: document.body.innerText }))()`);
    check('探测失败 · 显示读取失败与重试，而非「未配置」', errorView.chips.includes('识图状态读取失败') && errorView.hasRetry && !/AI_VISION_MODEL|server\/\.env|未配置视觉模型/.test(errorView.page), errorView.chips);
    await cdp.send('Fetch.disable');
    cdp.listeners.delete('Fetch.requestPaused');
    await cdp.eval(`document.querySelector('.cap-retry')?.click(); 'clicked'`);
    must(await waitFor(cdp, `document.querySelector('.hero-chips')?.innerText.includes('服务已就绪')`, 20000), '点击重试后未恢复就绪态');
    check('点击重试 · 恢复「已就绪」', true, '错误态与就绪态可区分、可恢复');

    // =====================================================================
    // ④ 身体数据：默认值取最近记录；异常波动需二次确认，取消不写库
    // =====================================================================
    console.log('\n④ 身体数据 · 默认体重与异常波动保护');
    await go('/body', '记录身体数据');
    const lastWeight = Number(bodyAna.latest.weightKg);
    must(await waitFor(cdp, `document.querySelector('.field-hint')?.innerText.includes('最近记录')`, 20000), '最近体重未带入表单');
    const bodyView = await cdp.eval(`(() => ({ val: document.querySelector('.el-input-number input')?.value, hint: document.querySelector('.field-hint')?.innerText || '' }))()`);
    check('身体数据 · 默认值来自最新记录', Number(bodyView.val) === lastWeight && Math.abs(Number(bodyView.val) - 70) > 0.001 || lastWeight === 70, `页面 ${bodyView.val} kg ≈ 最新记录 ${lastWeight} kg（旧硬编码为 70.0）`);
    check('身体数据 · 表单解释数据来源', bodyView.hint.includes(bodyAna.latest.recordDate) && bodyView.hint.includes(lastWeight.toFixed(1)), bodyView.hint);
    await cdp.shot('desktop-body-latest-weight.png');
    const targetWeight = Number((lastWeight - 6).toFixed(1));
    await cdp.eval(`(() => { const i = document.querySelector('.el-input-number input'); i.focus(); i.select(); return 'focused'; })()`);
    await cdp.send('Input.insertText', { text: targetWeight.toFixed(1) });
    await cdp.eval(`document.querySelector('.el-input-number input')?.blur(); 'blurred'`);
    const changedHint = await waitFor(cdp, `document.querySelector('.field-hint')?.innerText.includes('低 6.0 kg')`, 5000);
    check('修改体重 · 提示与上次差值', changedHint, `${lastWeight.toFixed(1)} → ${targetWeight.toFixed(1)} kg`);
    await cdp.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.includes('保存记录')); b?.click(); return Boolean(b); })()`);
    const dialogShown = await waitFor(cdp, `document.querySelector('.el-message-box')?.innerText.includes('请核对体重变化')`, 6000);
    const dialogText = dialogShown ? await cdp.eval(`document.querySelector('.el-message-box').innerText.replace(/\\s+/g, ' ').trim()`) : '';
    check('异常波动 · 保存前弹出二次确认', dialogShown && dialogText.includes('低 6.0 kg'), dialogShown ? '已拦截并请用户核对' : '未出现确认框');
    const dialogStyle = dialogShown
      ? await cdp.eval(`(() => { const b = document.querySelector('.el-message-box'); const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), bg: cs.backgroundColor }; })()`)
      : null;
    // 函数式 ElMessageBox 必须真的加载基础 CSS，不能是透明无样式的裸文字（本轮发现并修复）。
    check('异常波动 · 确认框样式完整且居中', dialogShown && dialogStyle.w <= 600 && dialogStyle.w >= 300 && dialogStyle.bg !== 'rgba(0, 0, 0, 0)' && dialogStyle.x > 0, dialogShown ? `${dialogStyle.w}×${dialogStyle.h}px · 背景 ${dialogStyle.bg}` : '未出现确认框');
    if (dialogShown) {
      await sleep(550); // 等 Element Plus 弹窗的缩放入场动画结束，避免截到半透明中间帧
      await cdp.shot('desktop-body-weight-confirm.png');
    }
    const cancelClicked = dialogShown
      ? await cdp.eval(`(() => { const b = [...document.querySelectorAll('.el-message-box__btns button')].find((x) => x.innerText.includes('返回检查')); b?.click(); return Boolean(b); })()`)
      : false;
    must(cancelClicked, '找不到「返回检查」按钮');
    await sleep(600);
    const bodyAfter = await api('/api/body/records?limit=365', { token });
    check('取消保存 · 数据库零写入', bodyAfter.length === bodyBefore.length, `记录数 ${bodyBefore.length} → ${bodyAfter.length}`);

    // =====================================================================
    // ⑤ 预置计划：60 条逐动作逐周建议
    // =====================================================================
    console.log('\n⑤ AI 健身计划 · 预置示范内容');
    const planNotes = plan.weeklySchedule.flatMap((w) => w.days.flatMap((day) => day.items.map((i) => ({ week: w.week, id: i.exercise_id, note: i.note || '' }))));
    const uniqueNotes = new Set(planNotes.map((x) => x.note));
    check('预置计划 · 60 个动作均有非空提示', planNotes.length === 60 && planNotes.every((x) => x.note.length >= 12), `${planNotes.length} 条，最短 ${Math.min(...planNotes.map((x) => x.note.length))} 字`);
    check('预置计划 · 60 条全部不重复', uniqueNotes.size === 60, `${uniqueNotes.size}/60 条唯一`);
    check('预置计划 · 旧模板句清零', planNotes.every((x) => !/宁慢勿快|重量或次数较上周提升 5%/.test(x.note)), '不再出现两句通用模板');
    check('预置计划 · 同一动作四周有递进', ['ex_squat_bw', 'ex_jogging', 'ex_burpee'].every((id) => new Set(planNotes.filter((x) => x.id === id).map((x) => x.note)).size === 4), '深蹲/慢跑/波比跳各 4 条不同提示');
    await viewport(1440, 1120, false);
    await go('/plan', 'AI 训练计划生成器');
    must(await waitFor(cdp, `document.body.innerText.includes('双脚与肩同宽')`, 20000), '计划页首屏未展示新的动作提示');
    const planText = await cdp.eval(`document.body.innerText`);
    check('计划页 · 首屏渲染个性化提示', planText.includes('双脚与肩同宽') && !planText.includes('宁慢勿快'), '第 1 周动作提示已更新');
    const presetView = await cdp.eval(`(() => ({ banner: document.querySelector('.preset-explain')?.innerText.replace(/\\s+/g, ' ').trim() || '', hasEmptyStages: Boolean(document.querySelector('.stages')), undefinedMeta: document.body.innerText.includes('undefined ms') }))()`);
    check('计划页 · 预置方案如实说明且无空白过程卡', presetView.banner.includes('预置示范计划') && !presetView.hasEmptyStages && !presetView.undefinedMeta, '不再显示「总耗时 undefined ms」与空阶段列表');
    await cdp.shot('desktop-plan-advice.png');

    // =====================================================================
    // ⑥ 社区榜单：标题、排序口径、页面展示完全一致
    // =====================================================================
    console.log('\n⑥ 运动社区 · 榜单一词一义');
    await viewport(1440, 1050, false);
    await go('/community', '本周训练时长榜');
    must(await waitFor(cdp, `document.querySelectorAll('.rank-item').length > 0`, 20000), '榜单未渲染');
    const boardView = await cdp.eval(`(() => ({
      title: [...document.querySelectorAll('.side .card-title')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim()).find((x) => x.includes('榜')) || '',
      note: document.querySelector('.rank-note')?.innerText.replace(/\\s+/g, ' ').trim() || '',
      rows: [...document.querySelectorAll('.rank-item')].map((r) => ({ name: r.querySelector('.rank-name')?.innerText.trim(), meta: r.querySelector('.rank-meta')?.innerText.replace(/\\s+/g, ' ').trim(), kcal: r.querySelector('.rank-kcal')?.innerText.trim(), no: Number(r.querySelector('.rank-no')?.innerText.trim()) })),
      oldTitle: document.body.innerText.includes('本周打卡榜'),
    }))()`);
    check('榜单 · 标题明确为「本周训练时长榜」', boardView.title.includes('本周训练时长榜') && boardView.title.includes('按累计分钟数') && !boardView.oldTitle, boardView.title);
    check('榜单 · 口径说明可见', boardView.note.includes('累计训练时长降序') && boardView.note.includes('打卡次数'), boardView.note);
    check('榜单 · 每行先展示训练分钟数', boardView.rows.length > 0 && boardView.rows.every((r) => /^\d+ 分钟 · \d+ 次打卡$/.test(r.meta)), boardView.rows[0]?.meta);
    const minutes = boardView.rows.map((r) => Number((r.meta.match(/^(\d+) 分钟/) || [])[1]));
    check('榜单 · 页面顺序按时长严格不增', minutes.every((m, i) => i === 0 || m <= minutes[i - 1]) && JSON.stringify(minutes) === JSON.stringify(leaderboard.map((r) => Math.round(r.minutes))), minutes.join(' ≥ '));
    check('榜单 · 第 2 名分钟数 > 第 3 名（不再出现名次倒挂）', minutes[1] > minutes[2], `${boardView.rows[1]?.name} ${minutes[1]} 分钟 > ${boardView.rows[2]?.name} ${minutes[2]} 分钟`);
    await cdp.shot('desktop-community-ranking.png');

    // =====================================================================
    // ⑦ 390px 手机端：12 页标题永不折行、不重叠，连续天数保留紧凑展示
    // =====================================================================
    console.log('\n⑦ 移动端 390px · 顶栏与全页面回归');
    await viewport(390, 844, true);
    const pages = [
      ['/dashboard', '数据总览'],
      ['/checkin', '运动打卡'],
      ['/plan', 'AI 健身计划'],
      ['/body', '身体数据'],
      ['/devices', '设备同步'],
      ['/analytics', '数据可视化'],
      ['/coach', 'AI 健身教练'],
      ['/diet', '健康饮食'],
      ['/food-scan', 'AI 拍照识热量'],
      ['/community', '运动社区'],
      ['/profile', '个人中心'],
      ['/architecture', '技术架构'],
    ];
    const headerRows = [];
    for (const [route, title] of pages) {
      await go(route, title);
      await sleep(550);
      const h = await cdp.eval(`(() => {
        const t = document.querySelector('.topbar .page-title');
        const range = document.createRange();
        range.selectNodeContents(t);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
        const tr = t.getBoundingClientRect();
        const s = document.querySelector('.streak');
        const cs = s ? getComputedStyle(s) : null;
        const sr = s && cs.display !== 'none' ? s.getBoundingClientRect() : null;
        const right = document.querySelector('.topbar-right').getBoundingClientRect();
        return { title: t.innerText.trim(), lineCount: rects.length, titleH: Math.round(tr.height), titleRight: tr.right, rightLeft: right.left, streakVisible: Boolean(sr), streakH: sr ? Math.round(sr.height) : 0, streakText: sr ? s.innerText.replace(/\\s+/g, ' ').trim() : '', overflow: document.documentElement.scrollWidth - window.innerWidth };
      })()`);
      headerRows.push({ route, ...h });
      check(`移动 ${title} · 标题单行且不重叠`, h.title === title && h.lineCount === 1 && h.overflow <= 3 && h.titleRight <= h.rightLeft + 1, `1 行 · 高 ${h.titleH}px${h.streakVisible ? ` · 徽章「${h.streakText}」高 ${h.streakH}px` : ''}`);
      if (route === '/dashboard') await cdp.shot('mobile-390x844-dashboard.png');
      if (route === '/community') await cdp.shot('mobile-390x844-community.png');
    }
    const dash = headerRows.find((r) => r.route === '/dashboard');
    check('移动端 · 连续打卡徽章保留且收紧为紧凑形态', dash.streakVisible && dash.streakH <= 32 && /^\d+ 天$/.test(dash.streakText) && !dash.streakText.includes('连续打卡'), `显示「${dash.streakText}」，高 ${dash.streakH}px`);
    // 再截一张 390 宽的整屏长图，供答辩材料展示移动端统计周期联动。
    await viewport(390, 2080, true);
    await go('/analytics', '当前统计区间');
    must(await waitFor(cdp, `[...document.querySelectorAll('.toolbar-tags .el-tag')].some((x) => x.innerText.includes('总训练 ${statsByDay[30].totalMinutes} 分钟'))`, 20000), '移动端统计页未加载');
    await sleep(1300);
    await cdp.shot('mobile-390x2080-analytics.png');
    check('移动端 · 统计页默认 30 天正常渲染', true, '390px 宽完整截图已保存');
  } finally {
    ws.close();
    try {
      proc.kill();
    } catch {
      /* 进程可能已退出 */
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n========== 结果：${results.length - failed.length}/${results.length} 通过 ==========`);
  console.log(`验收截图：${SHOT_DIR}`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(`  ✗ ${f.name} ${f.detail}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\n验收脚本异常：', err.message);
  process.exit(2);
});

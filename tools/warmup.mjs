#!/usr/bin/env node
/**
 * 线上服务预热脚本
 * ===========================================================================
 * 用途（对应国赛评估报告 P0-①「冷启动 20~30 秒」这条最高优先级问题）：
 *
 *   答辩开始前 5~10 分钟，在**自己的电脑上**跑一次这个脚本，
 *   它会持续请求 /api/health 直到实例真正被唤醒，并打印每一阶段花了多久。
 *   这样评委点开链接时服务已经是热的那一个，不会看到 20~30 秒的唤醒等待。
 *
 * 用法：
 *   node tools/warmup.mjs                          # 预热默认线上地址
 *   node tools/warmup.mjs https://xxx.onrender.com # 预热指定地址
 *   node tools/warmup.mjs --timeout 120            # 最长等 120 秒（默认 90）
 *   node tools/warmup.mjs --watch                  # 成功后继续每 4 分钟轻触一次（演示期间挂着）
 *
 * 为什么不用简单的 `curl`：
 *   1. 冷启动期间请求会被平台「挂住」而不是立刻返回错误，所以必须用足够长的超时并计时；
 *   2. 唤醒过程中可能夹着平台的 502/503 过渡页，直接 `curl -f` 会误判为失败；
 *   3. 需要区分「还在唤醒」和「真的挂了」，两者的处理方式完全不同
 *      （前者继续等，后者要检查 Render 后台部署状态）。
 *
 * 设计取舍：只用 Node 原生能力（fetch / AbortSignal / process.stdout），
 * 不引入任何依赖，拿到仓库在哪台机器上都能直接跑。
 */

const DEFAULT_URL = 'https://smartfit-qsyh.onrender.com';

// ---------------------------------------------------------------- 参数解析
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};
const has = (name) => argv.includes(`--${name}`);

const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
const baseUrl = (positional[0] || DEFAULT_URL).replace(/\/+$/, '');
const timeoutSec = Number(flag('timeout', 90));
const watch = has('watch');
const healthUrl = `${baseUrl}/api/health`;

/** 控制台颜色（Windows CMD 也支持 ANSI 转义，现代 PowerShell 一定支持） */
const c = {
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 请求一次健康检查
 * @returns {Promise<{ok:boolean, status:number, ms:number, body?:object, error?:string}>}
 */
async function pingOnce() {
  const t0 = Date.now();
  const controller = new AbortController();
  // 单次请求超时给到总预算，因为冷启动时请求就是被挂住的（不是立刻 502）
  const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
  try {
    const res = await fetch(healthUrl, { signal: controller.signal, redirect: 'follow' });
    const text = await res.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* 平台过渡页不是 JSON，忽略 */
    }
    return { ok: res.ok && body?.code === 0, status: res.status, ms: Date.now() - t0, body, raw: text.slice(0, 160) };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: err?.name === 'AbortError' ? '等待超时' : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/** 主循环：一直重试直到成功或超过总预算 */
async function warmup(rounds = 40) {
  console.log(c.bold('\n智练 SmartFit · 线上服务预热'));
  console.log(c.gray(`  目标：${healthUrl}`));
  console.log(c.gray(`  单次超时：${timeoutSec}s · 最多重试 ${rounds} 轮\n`));

  const startedAt = Date.now();
  for (let i = 1; i <= rounds; i += 1) {
    process.stdout.write(c.gray(`  [${String(i).padStart(2, '0')}] 第 ${i} 次请求… `));
    const r = await pingOnce();
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

    if (r.ok) {
      console.log(c.green(`✅ 已唤醒（${(r.ms / 1000).toFixed(1)}s，累计 ${elapsed}s）`));
      console.log(c.gray(`       ${JSON.stringify(r.body?.data || {})}`));
      return { ok: true, elapsedMs: Date.now() - startedAt, ms: r.ms };
    }

    // 冷启动的典型表现就是「请求被挂住，最后超时」或者平台返回 502/503 过渡页
    if (r.status === 0) {
      console.log(c.yellow(`⏳ ${r.error}（实例还在唤醒，继续等）`));
    } else if (r.status >= 500) {
      console.log(c.yellow(`⏳ HTTP ${r.status}（平台正在拉起容器，继续等）`));
    } else if (r.status === 404) {
      console.log(c.red(`❌ HTTP 404：地址不对，${healthUrl} 下没有健康检查接口`));
      return { ok: false, reason: 'not_found' };
    } else {
      console.log(c.yellow(`⏳ HTTP ${r.status} · ${r.raw || ''}`));
    }
    await sleep(2500);
  }

  console.log(c.red(`\n❌ 重试 ${rounds} 轮仍未唤醒（约 ${((Date.now() - startedAt) / 1000).toFixed(0)}s）`));
  console.log(c.gray('   排查顺序：① Render 后台是否显示 Deploy 失败；② 免费实例是否已超出当月额度；'));
  console.log(c.gray('            ③ 直接浏览器打开平台域名看是否显示 "Application loading"。\n'));
  return { ok: false, reason: 'timeout' };
}

// ---------------------------------------------------------------- 入口
const result = await warmup();

if (result.ok && watch) {
  console.log(c.green('\n🟢 已进入保活模式：每 4 分钟轻触一次，演示结束后 Ctrl+C 退出\n'));
  // 演示期间挂着它，避免答辩途中（例如切到 PPT 讲了 20 分钟）实例又睡下去
  for (;;) {
    await sleep(4 * 60 * 1000);
    const r = await pingOnce();
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    console.log(`${c.gray(t)}  ${r.ok ? c.green('✓ 保活中') : c.yellow(`⚠ ${r.status || r.error}`)}  ${(r.ms / 1000).toFixed(1)}s`);
  }
}

process.exit(result.ok ? 0 : 1);

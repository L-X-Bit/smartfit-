/**
 * Express 应用装配
 * ---------------------------------------------------------------------------
 * 分层结构：路由层（routes）→ 服务层（service / ai agent）→ 数据层（db）
 * 中间件顺序：CORS → 请求体解析 → 静态资源 → 日志 → 业务路由 → 404 → 错误处理
 */
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, SERVER_ROOT } from './config/index.js';
import { requestLogger, requestId } from './middleware/common.js';
import { notFoundHandler, errorHandler } from './middleware/error.js';

// 业务路由
import authRoutes from './modules/auth/routes.js';
import bodyRoutes from './modules/body/routes.js';
import checkinRoutes from './modules/checkin/routes.js';
import exerciseRoutes from './modules/exercise/routes.js';
import planRoutes from './modules/plan/routes.js';
import dietRoutes from './modules/diet/routes.js';
import communityRoutes from './modules/community/routes.js';
import dashboardRoutes from './modules/dashboard/routes.js';
import aiRoutes from './modules/ai/routes.js';
import ragRoutes from './modules/rag/routes.js';
import foodScanRoutes from './modules/foodscan/routes.js';
import deviceRoutes from './modules/devices/routes.js';
import syncRoutes from './modules/sync/routes.js';
import metaRoutes from './modules/meta/routes.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();

  /**
   * 0) gzip 压缩（对带宽敏感的场景非常关键）
   * --------------------------------------------------------------------
   * 打包后的 element-plus 有 1.1MB、echarts 1MB，原始传输在慢网络（免费内网穿透、
   * 手机 4G 弱信号）下要等上百秒，前端会直接白屏。
   * 开启 gzip 后 JS/CSS 体积可降到约 1/3，再配合静态资源的 Cache-Control，
   * 二次访问几乎零成本。
   */
  app.use(compression({ threshold: 1024, level: 6 }));

  // 1) 跨域：开发环境前端跑在 5173，需要放开（生产环境建议用 Nginx 同源代理）
  //    credentials: true 是为了让 HttpOnly 登录 Cookie 能随请求带上
  app.use(cors({ origin: true, credentials: true }));

  /**
   * 1.5) 安全响应头
   * --------------------------------------------------------------------
   * 验收报告里有一条「前端 token 存 localStorage（XSS 风险）」，除了把登录态改成
   * HttpOnly Cookie（见 modules/auth 与 middleware/auth），这里再补上两道防线：
   *   · CSP：只允许加载同源脚本，即使某处不慎把用户输入插进 DOM，外部脚本也执行不了；
   *   · nosniff / Referrer-Policy / frame-ancestors：常规的点击劫持与嗅探防护。
   * 说明：样式必须放行 'unsafe-inline'（Element Plus 与 ECharts 会写内联 style），
   *      图片放行 data:（识图结果是 base64 预览）。
   */
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'self'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; '),
    );
    next();
  });

  // 1.8) 请求 ID（错误响应与日志都带上它，便于线上按 id 定位）
  app.use(requestId);

  // 2) 请求体解析：AI 相关接口可能带 base64 图片
  //    上限统一由 config.uploads 控制，超限会被错误中间件翻译成 413 + 可读提示
  app.use(express.json({ limit: config.uploads.maxBodyBytes }));
  app.use(express.urlencoded({ extended: true }));

  // 3) 上传目录静态托管
  fs.mkdirSync(config.uploadDir, { recursive: true });
  app.use(config.uploadUrlPrefix, express.static(config.uploadDir, { maxAge: '7d' }));

  // 4) 请求日志
  app.use(requestLogger);

  // 5) 健康检查（部署探活用）
  app.get('/api/health', (req, res) =>
    res.json({ code: 0, message: 'ok', data: { name: '智练 SmartFit', time: new Date().toISOString(), env: config.env } }),
  );

  // 6) 业务路由
  app.use('/api/auth', authRoutes);
  app.use('/api/body', bodyRoutes);
  app.use('/api/checkin', checkinRoutes);
  app.use('/api/exercises', exerciseRoutes);
  app.use('/api/plan', planRoutes);
  app.use('/api/diet', dietRoutes);
  app.use('/api/community', communityRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/ai', aiRoutes);
  // 检索可解释（索引体检 / 逐词打分还原 / 基准评测 / RAG 消融对照）
  app.use('/api/rag', ragRoutes);
  app.use('/api/food-scan', foodScanRoutes);
  // 可穿戴设备同步（蓝牙心率 / 文件导入 / 演示模式）
  app.use('/api/devices', deviceRoutes);
  // 自动同步（同步令牌 + 快捷指令 / 脚本推送，免导出免上传）
  app.use('/api/sync', syncRoutes);
  // 平台元信息（技术架构 / 创新点页面的真实数据源）
  app.use('/api/meta', metaRoutes);

  // 7) 生产模式下托管前端构建产物（npm run build 后 dist 目录）
  //    前端路由使用 history 模式，因此非 /api 开头的 GET 请求都回落到 index.html
  const webDist = path.resolve(SERVER_ROOT, '../web/dist');
  if (fs.existsSync(webDist)) {
    /**
     * 静态资源缓存策略（对外网/慢网络演示很重要）：
     *  - 构建产物文件名带内容哈希，内容一变文件名就变，因此可以放心长缓存（1 年 + immutable），
     *    第二次访问直接命中本地缓存，几乎零流量；
     *  - index.html 必须不缓存，否则用户会一直拿到旧版本的资源引用。
     */
    app.use(
      '/assets',
      express.static(path.join(webDist, 'assets'), { maxAge: '1y', immutable: true }),
    );
    app.use(express.static(webDist, { maxAge: 0, etag: true }));

    /**
     * history 模式回落（SPA fallback）
     * ------------------------------------------------------------------
     * 只有**看起来像页面路由**的 GET 才回落到 index.html。
     * 踩过的坑（省赛线上验收报告「source map 泄露」就是它引起的误报）：
     * 原来写的是 `app.get(/^\/(?!api|uploads).* /)`，对任何非 api 路径都回 index.html，
     * 于是 `/assets/index-abc123.js.map`（文件根本不存在）也返回 200 + 一坨 HTML。
     * 扫描工具只看状态码 200，就把这个当成「生产环境泄露了 source map」。
     * 正确做法：带扩展名的静态资源请求（.js/.css/.map/.png…）一律走下一条 404 中间件，
     * 让「不存在就是 404」，既符合 HTTP 语义，也避免安全扫描误判。
     */
    const looksLikePage = (p) => !path.extname(p) && !p.startsWith('/assets/');
    app.get(/^\/(?!api|uploads).*/, (req, res, next) => {
      if (!looksLikePage(req.path)) return next();
      // index.html 必须不缓存，否则用户会一直拿到旧版本的资源引用
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      return res.sendFile(path.join(webDist, 'index.html'));
    });
    console.log('[静态资源] 已托管前端构建产物：', webDist);
  }

  // 8) 兜底
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

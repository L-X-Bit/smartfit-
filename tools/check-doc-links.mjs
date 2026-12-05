/**
 * 文档链接体检：把《作品介绍文档》等对外文档里的「URL / 文件路径 / 命令 / 章节引用」全部核一遍
 * ===========================================================================
 * 用法：
 *   node tools/check-doc-links.mjs                     # 只核离线项（文件是否存在、章节是否存在、命令是否存在）
 *   node tools/check-doc-links.mjs --online            # 额外真访问外链（仓库 / 在线演示），需要联网
 *   node tools/check-doc-links.mjs --file docs/xxx.md  # 指定文档（可重复）
 *
 * 为什么需要它：
 *   评审最容易在"点了没反应"上减分——文档里写了 `docs/评测报告-检索.md` 但仓库里已经改名，
 *   或者写了在线演示地址但实例已下线。这些事情人工看一遍很容易漏，脚本一秒就能发现。
 *
 * 检查四类：
 *   1. 外链（http/https）：状态码、是否重定向到登录页、Render 免费实例冷启动（最多等 60s）
 *   2. 仓库内文件路径：反引号里形如 docs/… server/… tools/… 的路径是否存在
 *   3. 可执行命令：`node tools/xxx.mjs` 里的脚本是否存在
 *   4. 章节引用：正文提到「第 X 节」时，文档里确有 `## X、` 标题（中文数字）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const ONLINE = args.includes('--online');
const filesArg = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--file' && args[i + 1]) filesArg.push(args[i + 1]);
}
const TARGETS = filesArg.length ? filesArg : ['docs/作品介绍文档.md'];

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const results = [];
const add = (kind, name, ok, detail = '') => {
  results.push({ kind, name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} [${kind}] ${name}${detail ? `　${detail}` : ''}`);
};

/** 判断一个字符串像不像仓库内相对路径 */
const looksLikeRepoPath = (s) =>
  /^(docs|server|web|tools|eval|scripts)\/[\w\u4e00-\u9fa5./-]*$/.test(s) && /\.[a-z]+$|\/$/.test(s);

/**
 * 「按设计就不在仓库里」的路径白名单
 * ===========================================================================
 * 这个检查器原本只做 `fs.existsSync`，于是把文档里**故意不入库**的路径全部判成失败：
 *
 *   · `server/.env`       —— 含真实密钥，.gitignore 忽略，由用户复制 .env.example 生成
 *   · `server/data/*.db`  —— 运行时 SQLite，`npm run init:db` 自动生成
 *   · `server/uploads/`   —— 用户上传的图片（隐私），运行时创建
 *
 * 后果很隐蔽：本地开发机上有 .env，所以 `node tools/ci.mjs` 全绿；
 * GitHub Actions 是干净克隆、没有 .env，于是 CI **永远是红的**——
 * 而红的是一项和代码质量无关的检查，反而让人不敢信任这道门禁。
 * 白名单按「前缀匹配」写，命中时标记为 ✓ 并说明原因，而不是简单跳过不打印。
 */
const EXPECTED_MISSING = [
  ['server/.env', '含真实密钥，不入库；由 `.env.example` 复制生成'],
  ['server/data/', '运行时 SQLite 数据库，`npm run init:db` 自动生成'],
  ['server/uploads/', '用户上传图片（隐私），运行时创建'],
  ['tools/tunnel-url.txt', '内网穿透工具运行时写出的临时网址，会随隧道重连变化，已在 .gitignore 里'],
];
const expectedMissing = (p) => EXPECTED_MISSING.find(([prefix]) => p === prefix || p.startsWith(prefix));

for (const relDoc of TARGETS) {
  const abs = path.join(ROOT, relDoc);
  console.log(`\n================ 体检：${relDoc} ================`);
  if (!fs.existsSync(abs)) {
    add('文件', relDoc, false, '文档本身不存在');
    continue;
  }
  const text = fs.readFileSync(abs, 'utf8');

  // ---------------------------------------------------------------- 1. 外链
  const urls = [...new Set(text.match(/https?:\/\/[^\s）)"'`<>\]]+/g) || [])].map((u) => u.replace(/[，。、；：]+$/, ''));
  console.log(`\n— 外链 ${urls.length} 个${ONLINE ? '（真访问）' : '（离线，跳过访问）'} —`);
  for (const url of urls) {
    // 本机地址（localhost / 127.0.0.1）只出现在"本地启动"说明里，不是对外链接，跳过访问
    if (/^https?:\/\/(localhost|127\.0\.0\.1)\b/.test(url)) {
      add('外链', url, true, '本机地址，按设计仅在本地启动后可用');
      continue;
    }
    if (!ONLINE) {
      add('外链', url, true, '离线未访问');
      continue;
    }
    const started = Date.now();
    try {
      const ctrl = new AbortController();
      // Render 免费实例冷启动可能 30~60s，给足时间
      const timer = setTimeout(() => ctrl.abort(), 65_000);
      const r = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': 'smartfit-doc-check' } });
      clearTimeout(timer);
      const ms = Date.now() - started;
      const ok = r.status >= 200 && r.status < 400;
      add('外链', url, ok, `HTTP ${r.status}　${ms} ms`);
    } catch (e) {
      add('外链', url, false, `${e.name === 'AbortError' ? '超时(>65s)' : e.message}`);
    }
  }

  // ---------------------------------------------------------------- 2. 仓库内文件路径
  const codes = [...new Set((text.match(/`[^`\n]+`/g) || []).map((c) => c.slice(1, -1)))];
  const paths = codes.filter(looksLikeRepoPath);
  console.log(`\n— 仓库文件路径 ${paths.length} 个 —`);
  for (const p of paths) {
    const clean = p.replace(/[，。、；：]+$/, '').replace(/\/$/, '');
    const exists = fs.existsSync(path.join(ROOT, clean));
    // 白名单里的路径「不在仓库里」是设计如此，不算失败（见上方 EXPECTED_MISSING 说明）
    const expected = expectedMissing(clean);
    if (!exists && expected) {
      add('路径', clean, true, `按设计不入库：${expected[1]}`);
      continue;
    }
    add('路径', clean, exists);
  }

  // ---------------------------------------------------------------- 3. 命令里的脚本
  const cmds = [...new Set((text.match(/node\s+([\w./-]+\.mjs)/g) || []).map((c) => c.replace(/^node\s+/, '')))];
  console.log(`\n— 可执行脚本 ${cmds.length} 个 —`);
  for (const c of cmds) {
    add('脚本', c, fs.existsSync(path.join(ROOT, c)));
  }

  // ---------------------------------------------------------------- 4. 章节引用
  const refs = [...new Set((text.match(/第\s*[一二三四五六七八九十]\s*节/g) || []).map((s) => s.replace(/\s/g, '')))];
  const headings = (text.match(/^##\s*[一二三四五六七八九十]+、/gm) || []).map((h) => h.replace(/^##\s*/, '').replace(/、$/, ''));
  console.log(`\n— 章节引用 ${refs.length} 个（文档实际有 ${headings.length} 个一级章节） —`);
  for (const ref of refs) {
    const num = ref.replace(/[第节]/g, '');
    const ok = CN.includes(num) && headings.some((h) => h.startsWith(num));
    add('章节', ref, ok, ok ? `对应「${headings.find((h) => h.startsWith(num))}」` : `未找到 ${num}、开头的章节`);
  }
}

// ---------------------------------------------------------------- 汇总
const failed = results.filter((r) => !r.ok);
console.log('\n================ 汇总 ================');
console.log(`共 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`);
if (failed.length) {
  console.log('\n失败项：');
  for (const f of failed) console.log(`  ✗ [${f.kind}] ${f.name}　${f.detail}`);
  process.exit(1);
}
console.log('全部通过 ✓\n');

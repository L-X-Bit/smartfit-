/**
 * 一键生成「省赛网盘上传包」（对应提交表单第 5 项：完整作品文件链接）
 * ===========================================================================
 * 用法：
 *   node tools/prepare-submission-package.mjs              # 全量：转 PDF + 整理目录 + 打源码包
 *   node tools/prepare-submission-package.mjs --no-pdf     # 跳过 Markdown → PDF（快，复用已有 PDF）
 *   node tools/prepare-submission-package.mjs --no-zip     # 跳过源码包
 *
 * 产出结构（整个 提交物/ 目录拖进网盘即可，评审按序号一路看下去）：
 *
 *   提交物/传智杯-智护三角-智练SmartFit/
 *   ├── 0-目录与说明.pdf / .md        ← 一页说清每个文件是什么、怎么看、怎么复算
 *   ├── 1-作品文档/
 *   │   ├── 作品介绍文档.pdf（14 页，含真实截图/照片）+ 同源 .docx
 *   │   ├── 作品介绍文档.docx（可编辑）
 *   │   └── 智练SmartFit-技术文档.pdf（28 页，八章）+ .docx 同源
 *   ├── 2-作品源码/
 *   │   ├── 智练SmartFit-源码.zip（可直接 npm install 跑起来）
 *   │   └── 源码运行与复算说明.md
 *   ├── 3-评测证据/            ← 本作品最能打的部分：全部可复算
 *   │   ├── 评测报告-检索.pdf / .md
 *   │   ├── 评测报告-图像识别.pdf / .md
 *   │   ├── 评测报告-真实生活.pdf / .md
 *   │   ├── 失败案例复盘.pdf / .md
 *   │   └── CI-门禁结果.txt（真实运行的 32 项输出）
 *   ├── 4-答辩与演示材料/
 *   │   ├── 省赛-评委质疑应答.pdf / .md
 *   │   ├── 省赛答辩PPT大纲.pdf / .md
 *   │   ├── 演示动线.md
 *   │   └── 演示视频讲解稿.md
 *   ├── 5-界面截图/（桌面端 + 手机端，全部为本项目真实运行截图）
 *   └── 6-在线演示与仓库地址.txt（含 demo 账号、唤醒说明）
 *
 * 为什么要有这个脚本（手工打包的三个常见事故）：
 *   ① 把 node_modules（几百 MB）打进去；② 把 server/.env（真实 API Key）、SQLite 数据库、
 *   用户上传照片一起打进去；③ 漏掉评测标注文件导致评审无法复算。
 *   这里用「白名单 + 黑名单」双保险，结束打印体积与结构，提交前一眼可核。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PKG_NAME = '传智杯-智护三角-智练SmartFit';
const OUT_ROOT = path.join(ROOT, '提交物');
const OUT = path.join(OUT_ROOT, PKG_NAME);
const NO_PDF = process.argv.includes('--no-pdf');
const NO_ZIP = process.argv.includes('--no-zip');

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
const log = (m) => console.log(m);
const dir = (p) => fs.mkdirSync(p, { recursive: true });

/** 打源码包时整体纳入的顶层路径（白名单：宁可少打，不可多打） */
const INCLUDE = [
  'server/src',
  'server/data/kb',
  'server/package.json',
  'server/scripts',
  'web/src',
  'web/public',
  'web/index.html',
  'web/vite.config.js',
  'web/package.json',
  'tools',
  'scripts',
  'docs',
  'eval/vision/labels.json',
  'eval/vision/labels-reallife.json',
  '.github',
  '.env.example',
  '.gitignore',
  '.gitattributes',
  '.dockerignore',
  'Dockerfile',
  'package.json',
  'package-lock.json',
  'render.yaml',
  'README.md',
  '启动智练SmartFit.bat',
  '启动公网访问.bat',
  '打开手机扫码页.bat',
  '启动健康数据自动同步.bat',
];

/** 即使在白名单目录内也要剔除的东西（黑名单） */
const EXCLUDE_DIRS = new Set(['node_modules', '.git', 'uploads', '__pycache__', '提交物', 'dist']);
const EXCLUDE_FILE_RE = [
  /\.db(-shm|-wal)?$/i,
  /^\.env$/,
  /\.print\.html$/i,
  // 成品 PDF / docx 已在「1-作品文档」「3-评测证据」里单独给出，源码包只留文档源文件（.md / .html），
  // 避免同一份 PDF 在网盘包内出现两份（评审会疑惑哪份是最终版）
  /\.pdf$/i,
  /\.docx$/i,
  /^tmp-/,
  /^docs\.zip$/i,
  /\.log$/i,
  // 隧道临时网址与自动同步本地凭证绝不能混进给评审的源码包
  /^tunnel-url\.txt$/i,
  /^\.sync-config\.json$/i,
  /^\.health-sync-state\.json$/i,
];

/**
 * 递归复制（带黑名单过滤），返回复制了多少文件、多少字节
 * @param {Set<string>} [skipPaths] 需要跳过的相对路径（相对仓库根），用于只针对源码包做排除
 */
function copyFiltered(src, dest, acc = { files: 0, bytes: 0, skipped: [] }, skipPaths = null) {
  if (!fs.existsSync(src)) {
    acc.skipped.push(`${rel(src)}（不存在）`);
    return acc;
  }
  const st = fs.statSync(src);
  if (skipPaths && skipPaths.has(rel(src))) {
    acc.skipped.push(`${rel(src)}/（按规则跳过）`);
    return acc;
  }
  if (st.isDirectory()) {
    if (EXCLUDE_DIRS.has(path.basename(src))) {
      acc.skipped.push(`${rel(src)}/`);
      return acc;
    }
    dir(dest);
    for (const entry of fs.readdirSync(src)) copyFiltered(path.join(src, entry), path.join(dest, entry), acc, skipPaths);
    return acc;
  }
  const name = path.basename(src);
  if (EXCLUDE_DIRS.has(name) || EXCLUDE_FILE_RE.some((re) => re.test(name))) {
    acc.skipped.push(rel(src));
    return acc;
  }
  dir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  acc.files += 1;
  acc.bytes += st.size;
  return acc;
}

/** 复制单文件并打印 */
function put(from, toDir, rename, quiet = false) {
  const src = path.join(ROOT, from);
  if (!fs.existsSync(src)) {
    log(`  ✗ 缺少 ${from}`);
    return false;
  }
  dir(toDir);
  const dest = path.join(toDir, rename || path.basename(from));
  fs.copyFileSync(src, dest);
  if (!quiet) log(`  ✓ ${rel(dest)}　${mb(fs.statSync(dest).size)}`);
  return true;
}

/**
 * 纯 Node 写 ZIP（DEFLATE + UTF-8 文件名标志位）
 * ---------------------------------------------------------------------------
 * 为什么会自己写：Windows 自带 bsdtar 的 `tar -a -cf xxx.zip` 会把中文文件名按
 * 本机 ANSI/GBK 字节写入且不置 UTF-8 标志，跨平台解压时 docs 下 20 多个中文文档
 * 变成乱码（国赛整理提交包时实测发现）。这里只依赖 Node 内置 zlib，字节级可控：
 *   · 通用标志位 0x0800 → 解压器明确按 UTF-8 解析路径；
 *   · 逐文件 CRC32、DEFLATE 原始流、本地头 + 中央目录 + EOCD；
 *   · 提交包约 200 个文件 / 几 MB，不涉及 ZIP64。
 */
function writeZipUtf8(sourceDir, zipPath) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const walk = (dir, acc = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, acc);
      else if (entry.isFile()) acc.push(full);
    }
    return acc;
  };
  const files = walk(sourceDir).sort();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const relPath = path.relative(sourceDir, file).split(path.sep).join('/');
    const name = Buffer.from(relPath, 'utf8');
    const raw = fs.readFileSync(file);
    const data = zlib.deflateRawSync(raw, { level: 9 });
    const method = data.length < raw.length ? 8 : 0;
    const body = method === 8 ? data : raw;
    const crc = crc32(raw);
    const stamp = fs.statSync(file).mtime;
    const time = (stamp.getHours() << 11) | (stamp.getMinutes() << 5) | Math.floor(stamp.getSeconds() / 2);
    const date = ((Math.max(1980, stamp.getFullYear()) - 1980) << 9) | ((stamp.getMonth() + 1) << 5) | stamp.getDate();
    const flags = 0x0800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE((3 << 8) | 20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(flags, 8);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt16LE(time, 12);
    dir.writeUInt16LE(date, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += local.length + name.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  fs.writeFileSync(zipPath, Buffer.concat([...chunks, centralBuf, end]));
}

// ================================================================ 0. 建目录
log('\n================ 生成国赛提交包 ================\n');
/**
 * 默认是**增量更新**：只覆盖本脚本管理的文件，不动你手工加进来/删掉的东西。
 * 为什么改成这样：有一次整理包时人在资源管理器里改过目录（删了两个文件、把 4- 目录改了名），
 * 脚本直接 rmSync 整个目录会把人的整理一并抹掉；Windows 下若目录正被资源管理器占用还会 EPERM 中断。
 * 需要回到"干净的标准结构"时显式加 --clean。
 */
const CLEAN = process.argv.includes('--clean');
if (CLEAN) {
  log('（--clean：先清空 提交物/ 再重建）');
  try {
    fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  } catch (e) {
    console.error(`✗ 无法清空 提交物/（${e.code}）。通常是资源管理器正打开着它，关掉窗口后重试，或去掉 --clean 走增量更新。`);
    process.exit(1);
  }
} else if (fs.existsSync(OUT_ROOT)) {
  log('（增量更新：保留已有文件，仅覆盖本脚本生成的文件；要彻底重建加 --clean）');
}
for (const sub of ['1-作品文档', '2-作品源码', '3-评测证据', '4-答辩与演示材料', '5-界面截图']) dir(path.join(OUT, sub));

// ================================================================ 1. Markdown → PDF
/** 需要转成 PDF 的 Markdown（评审多数不会打开 .md，PDF 才算"作品文档"） */
const MD_TO_PDF = [
  'docs/评测报告-检索.md',
  'docs/评测报告-图像识别.md',
  'docs/评测报告-真实生活.md',
  'docs/失败案例复盘.md',
  'docs/省赛-评委质疑应答.md',
  'docs/省赛答辩PPT大纲.md',
  // 国赛新增：逐条回应第三方评估报告的改进说明（3 P0 + 5 P1 + 4 P2）
  'docs/国赛改进报告.md',
  // 二轮评估新增：MCP/工具集成说明 + 社会价值与商业潜力（官方 10% 那一项）
  'docs/MCP与工具集成.md',
  'docs/社会价值与商业潜力.md',
  // 三轮：四份必交材料里的答辩与视频材料（决赛现场答辩占 30%）
  'docs/国赛答辩PPT大纲.md',
  'docs/演示视频讲解稿.md',
  // 国赛体验优化轮：7 条体验发现的根因、改法、复验数字与截图索引
  'docs/国赛体验优化落地报告.md',
];

if (!NO_PDF) {
  log('— 把评测 / 答辩类 Markdown 转成 PDF（Edge 无头打印）—');
  for (const md of MD_TO_PDF) {
    const pdf = md.replace(/\.md$/, '.pdf');
    const abs = path.join(ROOT, md);
    if (!fs.existsSync(abs)) {
      log(`  ✗ 缺少 ${md}`);
      continue;
    }
    // 内容没改就不重复转，省 6 次 Edge 启动时间
    const pdfAbs = path.join(ROOT, pdf);
    if (fs.existsSync(pdfAbs) && fs.statSync(pdfAbs).mtimeMs > fs.statSync(abs).mtimeMs) {
      log(`  = ${pdf}（已是最新，跳过）`);
      continue;
    }
    log(`  … 转换 ${md}`);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'export-doc.mjs'), md, '--pdf-only'], { stdio: 'inherit' });
    if (r.status !== 0) log(`  ✗ ${md} 转换失败（继续，稍后可手动跑 export-doc.mjs）`);
  }
  log('');
}

// ================================================================ 2. 1-作品文档
log('— 1-作品文档 —');
const docDir = path.join(OUT, '1-作品文档');
put('docs/作品介绍文档.pdf', docDir);
put('docs/作品介绍文档.docx', docDir);
put('docs/智练SmartFit-技术文档.pdf', docDir);
// 二轮评估补充的两章（单独成册，便于评审只看这两节）
put('docs/MCP与工具集成.pdf', docDir);
put('docs/社会价值与商业潜力.pdf', docDir);

// ================================================================ 3. 2-作品源码
log('\n— 2-作品源码 —');
const srcDir = path.join(OUT, '2-作品源码');
if (!NO_ZIP) {
  const staging = path.join(os.tmpdir(), `smartfit-submission-${Date.now()}`);
  dir(staging);
  const acc = { files: 0, bytes: 0, skipped: [] };
  // 截图已在「5-界面截图」单独给出，源码包里不重复带（8 MB），避免同一批图片出现两次
  const SKIP = new Set(['docs/screenshots']);
  for (const item of INCLUDE) copyFiltered(path.join(ROOT, item), path.join(staging, item), acc, SKIP);
  log(`  收集 ${acc.files} 个文件，${mb(acc.bytes)}（剔除 ${acc.skipped.length} 项：依赖 / 数据库 / 密钥 / 上传件 / 中间产物）`);

  const zipPath = path.join(srcDir, '智练SmartFit-源码.zip');
  dir(srcDir);
  fs.rmSync(zipPath, { force: true });
  const before = fs.statSync(staging).isDirectory() ? acc.files : 0;
  try {
    writeZipUtf8(staging, zipPath);
  } catch (err) {
    console.error('  ✗ 源码 zip 写入失败：', err.message);
    fs.rmSync(staging, { recursive: true, force: true });
    process.exit(1);
  }
  fs.rmSync(staging, { recursive: true, force: true });
  if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size === 0) {
    log('  ✗ 源码打包失败');
    process.exit(1);
  }
  log(`  ✓ 2-作品源码/智练SmartFit-源码.zip　${mb(fs.statSync(zipPath).size)}（${before} 个文件，UTF-8 文件名）`);
} else {
  log('  （--no-zip：跳过）');
}

const runGuide = `# 源码运行与复算说明

> 源码包：\`智练SmartFit-源码.zip\`（解压后根目录即仓库根目录）
> 在线仓库：https://github.com/L-X-Bit/smartfit- （公开可访问，完整提交历史）

## 一、三分钟跑起来

\`\`\`bash
npm install        # npm workspaces，一次装完前后端
npm run init:db    # 建表 + 导入本地知识库 + 生成演示数据（幂等，可重复执行）
npm run dev        # 后端 :3000 + 前端 :5173 同时启动
\`\`\`

打开 http://localhost:3000 ，用演示账号 **demo / 123456** 登录。

- 环境要求：Node.js ≥ 22.5（自带 \`node:sqlite\`，**不需要装 MySQL / Redis**）；
- 不需要任何 API Key：未配置 \`AI_API_KEY\` 时自动降级到本地规则引擎与检索式问答，界面会标注「离线知识库模式」；
- 想要真实大模型：复制 \`.env.example\` 为 \`server/.env\`，填 \`AI_API_KEY\` 与 \`AI_VISION_MODEL\` 即可。

## 二、全部数字怎么复算（离线，不需要 Key）

| 命令 | 复算什么 | 输出 |
| --- | --- | --- |
| \`node tools/ci.mjs\` | **43 项门禁**：22 个单测 + 食物名匹配回归 25 例 + AI 工具层自检 + 检索基准阈值 + 结构自检 | 控制台（退出码可直接挂流水线） |
| \`node tools/verify-national-qa.mjs\` | **55 项浏览器回归**：7/30/90 天周期联动、AI 口径、识图三态（含故障注入）、体重确认、60 条计划建议、榜单、390px 十二页顶栏 | 控制台 + 12 张真实截图（需先启动本地服务） |
| \`npm run mcp:test\` | 5 个 AI 工具（Function Calling / MCP 共用同一实现）真跑一次，确认都能查出真实数据 | 控制台 |
| \`npm run mcp:list\` | 打印 MCP 工具清单（评审可现场看标准协议暴露了哪些能力） | 控制台 |
| \`node tools/eval-rag.mjs\` | 检索评测：4 种模式 × dev/val/holdout + 食物别名集 932 条 | \`docs/评测报告-检索.md\` |
| \`node tools/test-food-match.mjs\` | 食物名匹配 25 个用例（含"必须拒绝"的负例） | 控制台 |
| \`node tools/eval-vision.mjs --set reallife\` | 图像识别真实集 62 张（**需要 API Key 与本地服务**） | \`docs/评测报告-真实生活.md\` |

## 三、包里刻意剔除的内容（说明，避免误解）

| 剔除项 | 原因 |
| --- | --- |
| \`node_modules/\` | 依赖目录，\`npm install\` 可重建 |
| \`.git/\` | 体积大；完整提交历史在 GitHub 仓库可看 |
| \`server/.env\` | 含真实 AI Key，**绝不外传**；模板见 \`.env.example\` |
| \`server/data/*.db\` | 运行时 SQLite（含演示数据），\`npm run init:db\` 自动生成 |
| \`server/uploads/\` | 用户上传的图片（隐私） |
| \`eval/vision/images/\` | 62 张自摄照片 + 44 道公开菜品照片，约 40 MB；**标注文件已保留**，可复算除"重新调模型"以外的全部指标 |
`;
fs.writeFileSync(path.join(srcDir, '源码运行与复算说明.md'), runGuide, 'utf8');
log('  ✓ 2-作品源码/源码运行与复算说明.md');

// ================================================================ 4. 3-评测证据
log('\n— 3-评测证据 —');
const eviDir = path.join(OUT, '3-评测证据');
const evidence = [
  ['docs/评测报告-检索.pdf', '评测报告-检索.pdf'],
  ['docs/评测报告-检索.md', '评测报告-检索.md'],
  ['docs/评测报告-图像识别.pdf', '评测报告-图像识别.pdf'],
  ['docs/评测报告-图像识别.md', '评测报告-图像识别.md'],
  ['docs/评测报告-真实生活.pdf', '评测报告-真实生活.pdf'],
  ['docs/评测报告-真实生活.md', '评测报告-真实生活.md'],
  ['docs/失败案例复盘.pdf', '失败案例复盘.pdf'],
  ['docs/失败案例复盘.md', '失败案例复盘.md'],
];
for (const [from, to] of evidence) put(from, eviDir, to);

// 真实跑一次 CI，把 32 项输出留成证据（评审能看到"门禁是真的在跑"）
if (!NO_PDF) {
  log('  … 运行 node tools/ci.mjs 并把输出存档为证据');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'ci.mjs')], { cwd: ROOT, encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const header = `# CI 门禁运行结果（真实输出存档）\n\n> 运行时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}\n> 命令：\`node tools/ci.mjs\`　退出码：${r.status}\n> 说明：本文件是脚本真实输出，未做任何编辑；评审可自己重跑同一命令。\n\n\`\`\`\n`;
  fs.writeFileSync(path.join(eviDir, 'CI-门禁结果.txt'), `${header}${out}\n\`\`\`\n`, 'utf8');
  log(`  ✓ 3-评测证据/CI-门禁结果.txt　（退出码 ${r.status}）`);
}
// 体验优化轮的真实浏览器回归输出（脚本默认只读，异常体重步骤点取消、不写库）
const qaLog = path.join(ROOT, 'logs', '验收-体验优化-回归输出.txt');
if (fs.existsSync(qaLog)) {
  fs.copyFileSync(qaLog, path.join(eviDir, '体验优化-浏览器回归-55项.txt'));
  log('  ✓ 3-评测证据/体验优化-浏览器回归-55项.txt');
}

// ================================================================ 5. 4-答辩与演示材料
log('\n— 4-答辩与演示材料 —');
const pptDir = path.join(OUT, '4-答辩与演示材料');
put('docs/省赛-评委质疑应答.pdf', pptDir);
put('docs/省赛-评委质疑应答.md', pptDir, undefined, true);
put('docs/省赛答辩PPT大纲.pdf', pptDir);
put('docs/省赛答辩PPT大纲.md', pptDir, undefined, true);
// 国赛版：12 页大纲 + 30 秒/90 秒/5 分钟三档讲稿 + 20 个追问标准答案
put('docs/国赛答辩PPT大纲.pdf', pptDir);
put('docs/国赛答辩PPT大纲.md', pptDir, undefined, true);
put('docs/演示动线.md', pptDir);
put('docs/演示视频讲解稿.md', pptDir);
put('docs/演示视频讲解稿.pdf', pptDir);
// 国赛改进报告：答辩时最有说服力的材料之一（先说清了什么问题、再说怎么改的）
  put('docs/国赛改进报告.pdf', pptDir);
  put('docs/国赛改进报告.md', pptDir, undefined, true);
  // 本轮体验优化：把 7 条发现逐条落到代码与回归证据，答辩可当场翻开对照
  put('docs/国赛体验优化落地报告.pdf', pptDir, '国赛体验优化落地报告.pdf');
  put('docs/国赛体验优化落地报告.md', pptDir, undefined, true);

// ================================================================ 6. 5-界面截图
log('\n— 5-界面截图 —');
const shotDir = path.join(OUT, '5-界面截图');
const shots = copyFiltered(path.join(ROOT, 'docs/screenshots'), shotDir, { files: 0, bytes: 0, skipped: [] });
log(`  ✓ 5-界面截图/　${shots.files} 张，${mb(shots.bytes)}（桌面端 + 手机端真实运行截图）`);

// ================================================================ 7. 0-目录与说明
log('\n— 0-目录与说明 —');
const README = `# 传智杯国赛 · 参赛作品文件包 · 目录与说明

> **作品名称**：智练 SmartFit —— AI 驱动的个人健康 / 运动管理平台
> **团队名称**：智护三角　**队长**：蔡鑫琪
> **赛道**：2026 第九届传智杯全国大学生数智创新与 AI 应用大赛 · AI WEB 网页开发挑战赛
> **打包时间**：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
> **在线演示**：https://smartfit-qsyh.onrender.com （演示账号 demo / 123456）
> **代码仓库**：https://github.com/L-X-Bit/smartfit- （公开可访问）

---

## 一、包里有什么（按序号看即可）

| 目录 | 内容 | 建议阅读方式 |
| --- | --- | --- |
| **0-目录与说明** | 本文件 | 先看这一页 |
| **1-作品文档** | 作品介绍文档（14 页 PDF + 同源 Word，含真实界面截图与照片）+ 技术文档（28 页 PDF + 同源 .docx，含**工具集成 Function Calling + MCP**、社会价值与商业潜力、评测与可信度验证）+ **MCP 与工具集成**（协议设计与验证）+ **社会价值与商业潜力**（需求 / 政策 / 竞品 / 商业模式，35 条引用） | **评审先看这几份** |
| **2-作品源码** | 完整源码 zip（解压即可 \`npm install && npm run init:db && npm run dev\`）+ 运行与复算说明 | 想看实现细节时解压 |
| **3-评测证据** | 检索评测 / 图像识别评测 / 真实生活评测 / 失败案例复盘 四份报告（PDF+MD）+ **CI 门禁真实输出存档** | 想验证"数字是真是假"时看 |
| **4-答辩与演示材料** | 评委质疑应答 + 答辩 PPT 大纲（12 页）+ 演示动线 + 视频讲解稿 + **国赛改进报告** + **国赛体验优化落地报告**（体验发现 7 条全部关闭，含 55 项回归证据） | 答辩与录屏用 |
| **5-界面截图** | 全部 ${shots.files} 张（原桌面/手机截图 + 本轮 12 张国赛优化验收截图），均为本项目**真实运行**截图 | 快速看产品形态 |
| **6-在线演示与仓库地址** | 演示地址、demo 账号、唤醒说明、仓库地址 | 直接点开体验 |

## 二、30 秒了解这个作品

**它不是"套了大模型的健康打卡 App"，而是把 AI 的不确定性摊开、逐层加护栏、并把每一层护栏都做成可复算数字的系统。**

| 维度 | 关键数字 | 出处 |
| --- | --- | --- |
| 功能完成度 | 12 个页面、40+ 接口、单进程同源部署、**零外部数据库依赖** | 技术文档第三章 |
| 图像识别（团队自摄 62 张真实一餐） | 核心主食材命中 **87.6%**、类别 F1 **75.3%**、库内命中 **84.1%** | 评测报告-真实生活 |
| 图像识别（公开集 44 道菜） | 核心命中 55.3%、类别 F1 46.8%、**非食物拒识 100%（4/4）** | 评测报告-图像识别 |
| 知识库检索（RAG） | dev Recall@1 **88.9%** / @3 **100%**；val 83.3%；**holdout 40%（照报）**；食物别名集 932 条 **96.89%** | 评测报告-检索 |
| 工程质量 | 单测 22 项 + 食物匹配回归 25 例 + AI 工具层自检 + **CI 门禁 43 项**（push 即跑）+ **浏览器回归 55 项** | CI-门禁结果.txt、体验优化-浏览器回归-55项.txt |
| 诚实性 | 最差 6 张照片逐张复盘、公开 Δ=0 与 holdout 40% 两栏不利结果 | 失败案例复盘 |

## 三、怎么验证我们没说假话（三条命令，离线可跑）

\`\`\`bash
node tools/ci.mjs          # 43 项门禁全绿（单测 + 回归 + AI 工具自检 + 基准阈值 + 结构自检）
npm run mcp:test           # 5 个 AI 工具（Function Calling / MCP 共用）真跑一次
node tools/eval-rag.mjs    # 检索评测：4 模式 × dev/val/holdout + 食物别名集
node tools/eval-vision.mjs --set reallife   # 图像识别评测（需 API Key）
\`\`\`

在线也能验：\`GET /api/rag/bench\`（同一套基准）、\`POST /api/rag/explain\`（一次检索的逐词打分全过程）、
\`POST /api/rag/ablation\`（同一问题「给/不给知识库」两份答案对照）。

## 四、包里刻意没有的东西

| 没有 | 原因 |
| --- | --- |
| \`server/.env\`（真实 AI Key） | 密钥不外传，模板见源码包内 \`.env.example\` |
| \`node_modules/\`、\`.git/\` | 依赖可重建、历史在 GitHub |
| 数据库 \`*.db\` 与用户上传图片 | 含用户数据，\`npm run init:db\` 自动生成演示数据 |
| 演示视频原文件 | 视频按要求上传至公开视频平台，链接见提交表单第 7 项 |
| \`eval/vision/images/\` 照片 | 约 40 MB；**标注文件已保留在源码包内**，可复算除"重新调模型"以外的全部指标 |

---

**一句话总结：技术底子够硬、证据链完整、并且愿意把不利的数字一起交出来。**
`;
fs.writeFileSync(path.join(OUT, '0-目录与说明.md'), README, 'utf8');
// 把目录说明也转成 PDF（评审更愿意点 PDF）
if (!NO_PDF) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'export-doc.mjs'), path.join(OUT, '0-目录与说明.md'), '--pdf-only'], { stdio: 'inherit' });
  if (r.status === 0 && fs.existsSync(path.join(OUT, '0-目录与说明.pdf'))) {
    log(`  ✓ 0-目录与说明.pdf　${mb(fs.statSync(path.join(OUT, '0-目录与说明.pdf')).size)}`);
  } else {
    log('  ! 目录说明转 PDF 失败，保留 .md 版本（仍可读）');
  }
}
fs.rmSync(path.join(OUT, '0-目录与说明.print.html'), { force: true });
log('  ✓ 0-目录与说明.md');

// ================================================================ 8. 6-在线演示与仓库
const addr = `传智杯国赛参赛作品 · 访问地址
==================================================

作品：智练 SmartFit —— AI 驱动的个人健康 / 运动管理平台
团队：智护三角（队长 蔡鑫琪）

【在线演示】（推荐，PC 与手机均可打开）
https://smartfit-qsyh.onrender.com
  演示账号：demo
  演示密码：123456
  ⚠️ 部署在免费实例上：15 分钟无访问会休眠，首次打开需等 20~30 秒属正常唤醒，不是打不开。
     我们已用 GitHub Actions 定时保活（北京时间 06:00~23:59 每 10 分钟一次）覆盖绝大多数时段；
     评审期间如遇加载慢，请再等 20 秒或刷新一次。

【代码仓库】（公开可访问，含完整提交历史）
https://github.com/L-X-Bit/smartfit-

【本包内的文档入口】
  1-作品文档/作品介绍文档.pdf        ← 7 项要求 + 界面截图，先看这份
  1-作品文档/智练SmartFit-技术文档.pdf ← 28 页八章（另有同源 .docx），含 AI 技术方案与评测章节
  3-评测证据/                       ← 四份可复算的评测报告 + CI 门禁真实输出
  3-评测证据/体验优化-浏览器回归-55项.txt ← 本轮真实浏览器回归原始输出
  4-答辩与演示材料/                  ← 评委质疑应答 + 答辩大纲 + 演示动线 + 国赛体验优化落地报告

【本地运行】（不需要任何密钥）
  解压 2-作品源码/智练SmartFit-源码.zip
  npm install && npm run init:db && npm run dev
  打开 http://localhost:3000

【演示视频】
  按要求上传至公开视频平台（B 站 / 抖音），链接见提交表单第 7 项。
`;
fs.writeFileSync(path.join(OUT, '6-在线演示与仓库地址.txt'), addr, 'utf8');
log('\n  ✓ 6-在线演示与仓库地址.txt');

// ================================================================ 9. 汇总
const walk = (d, acc = { files: 0, bytes: 0 }) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc);
    else {
      acc.files += 1;
      acc.bytes += fs.statSync(p).size;
    }
  }
  return acc;
};
const total = walk(OUT);
log('\n================ 完成 ================');
log(`目录：${rel(OUT)}/`);
log(`共 ${total.files} 个文件，合计 ${mb(total.bytes)}`);
log('\n结构：');
for (const e of fs.readdirSync(OUT, { withFileTypes: true })) {
  if (e.isDirectory()) {
    const s = walk(path.join(OUT, e.name));
    log(`  ${e.name}/　${s.files} 个文件，${mb(s.bytes)}`);
  } else {
    log(`  ${e.name}　${mb(fs.statSync(path.join(OUT, e.name)).size)}`);
  }
}
log('\n下一步：把「提交物」里的这个文件夹整个拖进网盘 → 分享设为永久有效 + 提取码 → 填表单第 5 项；');
log('        第 6 项上传 1-作品文档/作品介绍文档.pdf；第 7 项填视频平台链接。\n');

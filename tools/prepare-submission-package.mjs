/**
 * 一键生成「网盘上传包」（对应提交表单第 5 项：完整作品文件链接）
 * ===========================================================================
 * 用法：
 *   node tools/prepare-submission-package.mjs            # 生成到 提交物/
 *   node tools/prepare-submission-package.mjs --no-zip   # 只整理文档，不重新打源码包
 *
 * 产出（整个 提交物/ 目录直接拖进网盘即可）：
 *   提交物/
 *   ├── 0-上传说明与表单填写稿.md     ← 网盘链接怎么填、提取码怎么设、上传后怎么自查
 *   ├── 1-作品介绍文档.pdf            ← 表单第 6 项要上传的文档（含界面截图）
 *   ├── 1-作品介绍文档.docx           ← 同内容的可编辑版本（无插图，便于改稿）
 *   ├── 2-智练SmartFit-技术文档.pdf   ← 29 页技术文档
 *   └── 3-智练SmartFit-源码.zip       ← 源码包（已剔除依赖/数据库/上传件/评测大图）
 *
 * 为什么要有这个脚本：
 *   手工打包最容易犯三个错——① 把 node_modules（几百 MB）打进去；② 把 server/.env（含真实
 *   API Key）或 SQLite 数据库、用户上传的照片一起打进去；③ 漏掉评测标注文件导致别人无法复算。
 *   这里用「白名单 + 黑名单」双保险，并在结束时打印体积与关键文件清单，提交前一眼可核。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = path.join(ROOT, '提交物');
const NO_ZIP = process.argv.includes('--no-zip');

/** 打源码包时**整体纳入**的顶层路径（白名单：宁可少打，不可多打） */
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
const EXCLUDE_DIRS = new Set(['node_modules', '.git', 'uploads', '__pycache__', '提交物', '.submission-staging']);
const EXCLUDE_FILE_RE = [
  /\.db(-shm|-wal)?$/i, // SQLite 数据库（含用户数据）
  /^\.env$/, // 真实密钥
  /\.print\.html$/i, // 中间排版稿
  /^tmp-/, // 临时文件
  /^docs\.zip$/i, // 游离压缩包
  /\.log$/i,
];

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const log = (m) => console.log(m);

/** 递归复制（带黑名单过滤），返回复制了多少文件、多少字节 */
function copyFiltered(src, dest, acc = { files: 0, bytes: 0, skipped: [] }) {
  if (!fs.existsSync(src)) {
    acc.skipped.push(`${rel(src)}（不存在）`);
    return acc;
  }
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    if (EXCLUDE_DIRS.has(path.basename(src))) {
      acc.skipped.push(`${rel(src)}/`);
      return acc;
    }
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) copyFiltered(path.join(src, entry), path.join(dest, entry), acc);
    return acc;
  }
  const name = path.basename(src);
  if (EXCLUDE_DIRS.has(name) || EXCLUDE_FILE_RE.some((re) => re.test(name))) {
    acc.skipped.push(rel(src));
    return acc;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  acc.files += 1;
  acc.bytes += st.size;
  return acc;
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

// ---------------------------------------------------------------- 0. 前置检查
log('\n================ 生成提交包 ================\n');

const need = [
  ['docs/作品介绍文档.pdf', '表单第 6 项要上传的文档'],
  ['docs/作品介绍文档.docx', '可编辑版'],
  ['docs/智练SmartFit-技术文档.pdf', '技术文档'],
];
let missing = 0;
for (const [file, why] of need) {
  const ok = fs.existsSync(path.join(ROOT, file));
  log(`${ok ? '✓' : '✗'} ${file}　（${why}）`);
  if (!ok) missing += 1;
}
if (missing) {
  console.error('\n✗ 缺少上面标记 ✗ 的文件。作品介绍文档请先导出：');
  console.error('    node tools/export-doc.mjs docs/作品介绍文档.md');
  process.exit(1);
}

fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- 1. 复制文档
const docs = [
  ['docs/作品介绍文档.pdf', '1-作品介绍文档.pdf'],
  ['docs/作品介绍文档.docx', '1-作品介绍文档.docx'],
  ['docs/智练SmartFit-技术文档.pdf', '2-智练SmartFit-技术文档.pdf'],
];
for (const [from, to] of docs) {
  fs.copyFileSync(path.join(ROOT, from), path.join(OUT, to));
  log(`✓ 提交物/${to}　${mb(fs.statSync(path.join(OUT, to)).size)}`);
}

// ---------------------------------------------------------------- 2. 打源码包
if (!NO_ZIP) {
  const staging = path.join(os.tmpdir(), `smartfit-submission-${Date.now()}`);
  fs.mkdirSync(staging, { recursive: true });
  log('\n— 收集源码（白名单）—');
  const acc = { files: 0, bytes: 0, skipped: [] };
  for (const item of INCLUDE) copyFiltered(path.join(ROOT, item), path.join(staging, item), acc);
  log(`  已收集 ${acc.files} 个文件，${mb(acc.bytes)}`);
  if (acc.skipped.length) {
    log(`  已剔除 ${acc.skipped.length} 项（依赖 / 数据库 / 上传件 / 中间产物），样例：`);
    for (const s of acc.skipped.slice(0, 6)) log(`    - ${s}`);
    if (acc.skipped.length > 6) log(`    …共 ${acc.skipped.length} 项`);
  }

  // 用系统自带 bsdtar 打包（-a 按扩展名自动选 zip），比手工 Compress-Archive 稳且快
  const zipPath = path.join(OUT, '3-智练SmartFit-源码.zip');
  fs.rmSync(zipPath, { force: true });
  const r = spawnSync('tar', ['-a', '-c', '-f', zipPath, '-C', staging, '.'], { stdio: 'inherit' });
  fs.rmSync(staging, { recursive: true, force: true });
  if (r.status !== 0 || !fs.existsSync(zipPath)) {
    console.error('✗ 打包失败（tar 退出码 ' + r.status + '）');
    process.exit(1);
  }
  log(`✓ 提交物/3-智练SmartFit-源码.zip　${mb(fs.statSync(zipPath).size)}`);
}

// ---------------------------------------------------------------- 3. 上传说明
const guide = `# 提交物上传说明（表单第 5 / 6 / 7 项）

> 这个目录里的东西就是**表单第 5 项**要上传到网盘的「完整作品文件」。
> 打包时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}

## 一、目录内容

| 文件 | 用途 | 对应表单 |
| --- | --- | --- |
| \`1-作品介绍文档.pdf\` | 含 7 项要求 + 9 张界面截图，**上传这个** | 第 6 项 |
| \`1-作品介绍文档.docx\` | 同内容可编辑版（无插图），要改稿时用 | 备用 |
| \`2-智练SmartFit-技术文档.pdf\` | 29 页技术文档（八章，含评测与可信度验证） | 第 5 项作品文档 |
| \`3-智练SmartFit-源码.zip\` | 源码包（已剔除 node_modules / 数据库 / 上传件 / 评测大图） | 第 5 项作品源码 |

## 二、上传步骤（网盘）

1. 把**这 4 个文件整体拖进**一个新建文件夹，文件夹命名：\`传智杯-智护三角-智练SmartFit\`；
2. 上传到百度网盘 / 夸克 / 阿里云盘任选其一；
3. **分享设置**：有效期选「永久有效」（或至少 2026-12-31 之后），生成**提取码**；
4. 复制分享链接 + 提取码，按下图格式填到表单第 5 项：

\`\`\`
链接：https://pan.baidu.com/s/1XXXXXXXXXXXX
提取码：abcd
\`\`\`

> 注意：第 5 项是**作品文件**（文档 + 源码），第 7 项是**视频地址**——
> 视频要求「必须上传到 B 站/抖音等可公开访问的视频平台，不要给网盘链接」。

## 三、上传后自查（30 秒）

- [ ] 用**无痕窗口 / 手机 4G** 打开分享链接，能看到 4 个文件（不是需要登录）；
- [ ] 提取码能正常提取，PDF 能直接在网页预览；
- [ ] \`3-智练SmartFit-源码.zip\` 下载后能正常解压，解压后根目录有 \`README.md\`、\`package.json\`、\`server/\`、\`web/\`；
- [ ] 解开 zip 后的目录里**没有** \`.env\`（真实密钥）、**没有** \`smartfit.db\`（用户数据）、**没有** \`node_modules\`；
- [ ] 源码包能跑：\`npm install && npm run init:db && npm run dev\` → 打开 http://localhost:3000。

## 四、源码包里刻意剔除的内容（说明，避免评审误解）

| 剔除项 | 原因 |
| --- | --- |
| \`node_modules/\` | 依赖目录，几百 MB，\`npm install\` 即可重建 |
| \`.git/\` | 体积大；完整提交历史在 GitHub 仓库里可看 |
| \`server/.env\` | 含真实 AI API Key，**绝不外传**；模板见 \`.env.example\` |
| \`server/data/*.db\` | 运行时 SQLite 数据库（含演示账号数据），\`npm run init:db\` 自动生成 |
| \`server/uploads/\` | 用户上传的图片（隐私） |
| \`eval/vision/images/\` | 62 张自摄真实照片 + 44 道公开菜品照片，约 40 MB；标注文件 \`labels*.json\` **已保留**，照片如需可另行说明 |
| \`docs/*.print.html\` | 排版中间产物，可用 \`node tools/export-doc.mjs\` 一键重建 |

## 五、仓库地址（评审也可直接 clone）

\`\`\`
https://github.com/L-X-Bit/smartfit-
\`\`\`
`;

fs.writeFileSync(path.join(OUT, '0-上传说明与表单填写稿.md'), guide, 'utf8');
log(`✓ 提交物/0-上传说明与表单填写稿.md`);

// ---------------------------------------------------------------- 4. 汇总
let total = 0;
for (const f of fs.readdirSync(OUT)) total += fs.statSync(path.join(OUT, f)).size;
log(`\n================ 完成 ================`);
log(`目录：${rel(OUT)}/　共 ${fs.readdirSync(OUT).length} 个文件，合计 ${mb(total)}`);
log('下一步：把 提交物/ 整个目录上传到网盘 → 复制分享链接与提取码 → 填表单第 5 项；');
log('        第 6 项上传 提交物/1-作品介绍文档.pdf；第 7 项填视频平台链接。\n');

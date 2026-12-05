/**
 * 前端纯函数单元测试（node:test，零依赖、零网络、离线可跑）
 * ===========================================================================
 * 用法：node --test "web/test/*.test.mjs"
 *
 * 为什么测这几个文件（省赛「工程质量」这一栏）：
 *   前端最容易出「静默错误」的不是页面布局，而是这几处纯逻辑：
 *     · date.js       —— 日期跨月 / 跨年算错，图表会整体错位，但页面照常渲染；
 *     · inflateRaw.js —— 纯 JS 解压兜底（部分浏览器没有 DecompressionStream），
 *                        解错了「健康」导出 zip 会读出一堆乱码；
 *     · appleHealth.js—— 苹果健康的 XML/CSV 解析与导出表头。
 *   这几件事都没法靠"点一遍页面"发现，只能靠单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import dateUtil from '../src/utils/date.js';
import { inflateRaw } from '../src/utils/inflateRaw.js';
import { rowsToCsv, APPLE_HEALTH_CSV_HEADER, isAppleHealthFile } from '../src/utils/appleHealth.js';
import { isHeicFile, looksLikeImage, dataUrlSize } from '../src/utils/image.js';

test('date.today：格式为 YYYY-MM-DD 且与实际本地日期一致', () => {
  const s = dateUtil.today();
  assert.match(s, /^\d{4}-\d{2}-\d{2}$/);
  const d = new Date();
  assert.equal(s, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
});

test('date.shift：跨月 / 跨年 / 负数都要对', () => {
  assert.equal(dateUtil.shift('2026-01-31', 1), '2026-02-01');
  assert.equal(dateUtil.shift('2026-03-01', -1), '2026-02-28');
  assert.equal(dateUtil.shift('2025-12-31', 1), '2026-01-01');
  assert.equal(dateUtil.shift('2026-11-18', 0), '2026-11-18');
  // 闰年 2 月
  assert.equal(dateUtil.shift('2028-02-28', 1), '2028-02-29');
});

test('date.shift 与 today 互补：往前 N 天再往后 N 天回到原点', () => {
  const t = dateUtil.today();
  for (const n of [1, 7, 30, 365]) {
    assert.equal(dateUtil.shift(dateUtil.shift(t, -n), n), t);
  }
});

test('date.weekday / relative：返回非空字符串，不抛异常', () => {
  assert.equal(typeof dateUtil.weekday(dateUtil.today()), 'string');
  assert.ok(dateUtil.weekday('2026-11-18').length > 0);
  assert.equal(typeof dateUtil.relative(dateUtil.today()), 'string');
});

/**
 * 信息流相对时间（国赛新增 formatFriendly）
 * ---------------------------------------------------------------------------
 * 这个函数有两个容易踩的坑，正是单测要盯住的地方：
 *   ① 跨月/跨年时「今天/昨天」不能靠字符串比较，必须走日历日相减；
 *   ② 23:59 与次日 00:01 只差 2 分钟，但属于不同的「天」，
 *      所以不能拿时间戳差值 / 86400000 直接取整（会算成 0 天 → 误显示"今天"）。
 */
test('date.formatFriendly：今天 / 昨天 / 前天 / N 天前 / 退化到 MM-DD', () => {
  const now = new Date();
  // 今天：带 HH:mm
  const today = dateUtil.formatFriendly(now);
  assert.match(today, /^今天 \d{2}:\d{2}$/);

  // 昨天 / 前天：把日期减一天，时间保持在中午避免跨日边界干扰
  const atNoon = (offsetDays) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 30);
    d.setDate(d.getDate() + offsetDays);
    return d;
  };
  assert.match(dateUtil.formatFriendly(atNoon(-1)), /^昨天 12:30$/);
  assert.match(dateUtil.formatFriendly(atNoon(-2)), /^前天 12:30$/);
  assert.match(dateUtil.formatFriendly(atNoon(-4)), /^4 天前 12:30$/);

  // 超过 7 天：退化成绝对时间 MM-DD HH:mm，不再用"N 天前"
  const old = atNoon(-20);
  const oldText = dateUtil.formatFriendly(old);
  assert.match(oldText, /^\d{2}-\d{2} 12:30$/);

  // 边界：23:59 → 次日 00:01 是"昨天"，不是"今天"
  const late = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59);
  assert.match(dateUtil.formatFriendly(late), /^昨天 23:59$/);

  // 非法输入不应抛异常
  assert.equal(dateUtil.formatFriendly('not-a-date'), '');
});

test('inflateRaw：能解出 zlib 压缩的原始数据（纯 JS 兜底路径）', () => {
  const samples = [
    'SmartFit 智练 - 健康数据导入',
    JSON.stringify({ steps: 8642, restingHr: 58, sleepHours: 7.4 }),
    'a'.repeat(5000), // 高重复内容，检验回溯逻辑
  ];
  for (const text of samples) {
    const raw = Buffer.from(text, 'utf8');
    const deflated = zlib.deflateRawSync(raw);
    const out = inflateRaw(new Uint8Array(deflated));
    assert.equal(Buffer.from(out).toString('utf8'), text);
  }
});

test('inflateRaw：解大文件（64KB 随机数据）不损坏', () => {
  const raw = Buffer.alloc(64 * 1024);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 37 + 11) % 256;
  const out = inflateRaw(new Uint8Array(zlib.deflateRawSync(raw)));
  assert.equal(out.length, raw.length);
  assert.ok(Buffer.from(out).equals(raw), '解压结果应与原始字节完全一致');
});

test('appleHealth.rowsToCsv：表头固定、缺字段留空、行序稳定', () => {
  const rows = [
    { date: '2026-11-17', steps: 8000, restingHr: 60, sleepHours: 7, weightKg: 70, activeMinutes: 40, hrAvg: 72, hrMax: 140, hrMin: 55 },
    { date: '2026-11-18', steps: 1234 },
  ];
  const csv = rowsToCsv(rows);
  const lines = csv.split('\n');
  assert.equal(lines[0], APPLE_HEALTH_CSV_HEADER);
  assert.equal(lines.length, 3);
  assert.equal(lines[1], '2026-11-17,8000,60,7,70,40,72,140,55');
  // 第二行只有 date 与 steps，其余字段应为空而不是 undefined
  assert.equal(lines[2], '2026-11-18,1234,,,,,,,');
  assert.ok(!csv.includes('undefined'));
});

test('appleHealth.isAppleHealthFile：按文件名/MIME 识别导出包与 XML', () => {
  assert.equal(isAppleHealthFile({ name: '导出.zip' }), true);
  assert.equal(isAppleHealthFile({ name: 'export.zip' }), true);
  assert.equal(isAppleHealthFile({ name: 'export.xml' }), true);
  // 中文系统「健康」导出的主文件叫「导出.xml」，上面这条就是它
  assert.equal(isAppleHealthFile({ name: 'x', type: 'application/zip' }), true);
  assert.equal(isAppleHealthFile({ name: 'x', type: 'text/xml' }), true);
  // CSV 不是「健康」原生导出格式（是用户自己整理的表格），不应被识别为健康导出包
  assert.equal(isAppleHealthFile({ name: '健康数据.csv' }), false);
  assert.equal(isAppleHealthFile({ name: 'photo.jpg', type: 'image/jpeg' }), false);
  assert.equal(isAppleHealthFile(null), false);
});

test('image.isHeicFile / looksLikeImage：按扩展名与 MIME 判定', () => {
  assert.equal(isHeicFile({ name: 'IMG_0001.HEIC', type: '' }), true);
  assert.equal(isHeicFile({ name: 'a.img', type: 'image/heic' }), true);
  assert.equal(isHeicFile({ name: 'a.png', type: 'image/png' }), false);
  assert.equal(looksLikeImage({ name: 'a.jpg', type: 'image/jpeg' }), true);
  assert.equal(looksLikeImage({ name: 'a.jpg', type: '' }), true); // MIME 缺失时回退看扩展名
  assert.equal(looksLikeImage({ name: 'a.txt', type: 'text/plain' }), false);
});

test('image.dataUrlSize：按 base64 长度估算解码后体积（单位 KB）', () => {
  // 4 个 base64 字符 = 3 字节，不到 1KB → 取整为 0
  assert.equal(dataUrlSize('data:image/png;base64,AAAA'), 0);
  assert.equal(dataUrlSize(''), 0);
  // 1MB 的 base64（约 1398104 字符）→ 约 1024KB
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(1_398_104);
  const kb = dataUrlSize(big);
  assert.ok(kb > 1000 && kb < 1050, `应约 1024KB，实得 ${kb}`);
});

/**
 * 轻量日期工具（不引入 dayjs，减少依赖体积）
 * ---------------------------------------------------------------------------
 * 统一使用 'YYYY-MM-DD' 字符串在前后端之间传递日期，避免时区问题。
 */

const pad = (n) => String(n).padStart(2, '0');

/** 今天 'YYYY-MM-DD' */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 日期加减天数 */
function shift(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 中文星期 */
function weekday(dateStr) {
  const names = ['日', '一', '二', '三', '四', '五', '六'];
  return `星期${names[new Date(`${dateStr}T00:00:00`).getDay()]}`;
}

/** 相对描述：今天 / 昨天 / 3 天前 */
function relative(dateStr) {
  const diff = Math.round((new Date(`${today()}T00:00:00`) - new Date(`${dateStr}T00:00:00`)) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff === 2) return '前天';
  if (diff > 0) return `${diff} 天前`;
  return `${-diff} 天后`;
}

/** 把时间戳格式化为 'MM-DD HH:mm' */
function formatTime(input) {
  const d = input instanceof Date ? input : new Date(String(input).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 信息流用的友好时间：'今天 21:14' / '昨天 07:26' / '3 天前 12:48' / '11-26 09:18'
 * ---------------------------------------------------------------------------
 * 为什么单独加一个函数而不是改 formatTime：
 *   Checkin / 设备同步等页面需要的是**绝对时间**（"这条记录是哪天的"），
 *   改成相对时间反而不好核对；而社区信息流的阅读习惯是相对时间。
 *   两者用途不同，所以分开，谁需要什么用什么。
 * 国赛改进点（P0-②数据真实感）：只显示 "12-04 19:32" 时，评委需要自己心算
 * 「这是几天前的帖子」；显示成「昨天 19:32」才像一个真人在刷信息流。
 */
function formatFriendly(input) {
  const d = input instanceof Date ? input : new Date(String(input).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return '';
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  // 用「日历日」相减，避免 23:59 与次日 00:01 被算成同一天
  const dayOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((dayOf(new Date()) - dayOf(d)) / 86400000);
  if (diff <= 0) return `今天 ${time}`;
  if (diff === 1) return `昨天 ${time}`;
  if (diff === 2) return `前天 ${time}`;
  if (diff < 7) return `${diff} 天前 ${time}`;
  return formatTime(d);
}

export default { today, shift, weekday, relative, formatTime, formatFriendly, pad };

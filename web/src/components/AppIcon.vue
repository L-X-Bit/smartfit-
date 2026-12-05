<!--
  内联 SVG 图标组件
  ===========================================================================
  为什么要有这个组件（对应国赛评估报告 P1-⑤）：

    原来界面上大量用 emoji 当图标（💪 🔥 👋 🏆 …）。emoji 的渲染完全依赖
    **系统字体**里有没有彩色 emoji 字形（Windows: Segoe UI Emoji / macOS: Apple Color Emoji）。
    一旦在下面这些环境里打开，emoji 会变成空心方框「□」，看起来像乱码，非常掉分：

      · 评委用的精简版系统镜像 / 服务器版 Windows（默认不装 Segoe UI Emoji）
      · 无头浏览器截图（验收脚本、PPT 配图）
      · 部分 Android 定制系统与 Linux 桌面
      · 公司/学校的强制字体策略

    省赛线上验收里就实实在在出现了「你好，小智 □」。

  解决方案：
    把「当图标用」的 emoji 全部换成内联 SVG。SVG 是我们自己的矢量路径，
    不依赖任何字体，任何浏览器、任何系统、放大缩小投影都一定画得出来。
    颜色用 currentColor 继承父级文字色，所以跟主题色、深色背景都能自适应。

  用法：
    <AppIcon name="flame" :size="14" />
    <AppIcon name="dumbbell" :size="20" class="logo-ico" />

  注意：正文里当语气词用的 emoji（例如一句话末尾的 😄）不需要换，
        它们即使画成方框也只是「一个字符」，不影响布局与可读性；
        真正必须换的是**图标位**（logo / 菜单 / 徽标 / 空状态 / 提示条图标 / 头像）。
-->
<template>
  <svg
    class="app-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
    v-html="inner"
  />
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  /** 图标名（见下方 ICONS） */
  name: { type: String, default: 'dot' },
  /** 显示尺寸（px），默认 16 */
  size: { type: [Number, String], default: 16 },
  /** 线宽，小尺寸可调细一点 */
  strokeWidth: { type: [Number, String], default: 1.8 },
});

/**
 * 图标库：全部是 24×24 视图框里的**线描**路径。
 * 线描的好处是：同一套图标在 12px（表格里的状态）到 40px（空状态大图）都清晰，
 * 而且不会有「实心色块在小尺寸糊成一团」的问题。
 * 新增图标只要往这里加一条，没有其他注册步骤。
 */
const ICONS = {
  // ---------------- 品牌 / 运动 ----------------
  dumbbell: '<path d="M3.5 9.5v5M6.5 6.5v11M17.5 6.5v11M20.5 9.5v5M6.5 12h11"/>',
  flame:
    '<path d="M12 3c.7 2.6 2.3 3.7 3.6 5.4A7.3 7.3 0 0 1 17.3 13a5.3 5.3 0 0 1-10.6 0c0-2 .7-3.5 1.8-4.9.2 1.5.8 2.5 1.8 2.8C10.9 8.2 11.3 5.6 12 3Z"/>',
  run: '<circle cx="15" cy="5" r="1.8"/><path d="M5 20.5l3.8-2.6 1.7-4.6 2.6 2 3.4-1.2"/><path d="M10.5 13.3 9.2 8.6l3.1-1 2.2 3.2 2.5.6"/>',
  wave:
    '<path d="M8 12.2V6.6a1.4 1.4 0 0 1 2.8 0v4.4M10.8 10.7V5a1.4 1.4 0 0 1 2.8 0v5.6M13.6 10.8V6.2a1.4 1.4 0 0 1 2.8 0v6.6a5.9 5.9 0 0 1-5.9 5.9h-.7a5.9 5.9 0 0 1-5.1-2.9l-1.4-2.5a1.4 1.4 0 0 1 2.5-1.3l1 1.7"/>',
  heart:
    '<path d="M12 20.3s-7.3-4.5-7.3-9.4A3.9 3.9 0 0 1 12 8.2a3.9 3.9 0 0 1 7.3 2.7c0 4.9-7.3 9.4-7.3 9.4Z"/>',
  trophy:
    '<path d="M8 4h8v5.2a4 4 0 0 1-8 0V4Z"/><path d="M8 5.2H5.6a2.4 2.4 0 0 0 2.3 4.3M16 5.2h2.4a2.4 2.4 0 0 1-2.3 4.3"/><path d="M12 13.2v4.2M9 20.4h6"/>',

  // ---------------- 通用提示 ----------------
  bulb: '<path d="M9 18.2h6M10.2 21h3.6M12 3a6 6 0 0 0-3.5 10.9v2.3h7v-2.3A6 6 0 0 0 12 3Z"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.6"/><circle cx="12" cy="12" r="1"/>',
  warn: '<path d="M12 4.4 21 19.6H3L12 4.4Z"/><path d="M12 10v4.2M12 17.1h.01"/>',
  check: '<path d="M5 12.6 9.4 17 19 7.2"/>',
  clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.4V12l3.1 1.9"/>',
  bolt: '<path d="M13.4 3 6 13.6h5.1L10.6 21 18 10.4h-5.1L13.4 3Z"/>',
  shield: '<path d="M12 3.4 20 6.4v5c0 4.4-3.2 7.6-8 9.1-4.8-1.5-8-4.7-8-9.1v-5l8-3Z"/><path d="M9 12.1l2.2 2.2 4.3-4.4"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.2v2.3M12 18.5v2.3M4.3 7.6l2 1.2M17.7 15.2l2 1.2M19.7 7.6l-2 1.2M6.3 15.2l-2 1.2"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',

  // ---------------- AI / 知识 ----------------
  bot: '<rect x="3.6" y="8" width="16.8" height="11.4" rx="3.2"/><path d="M12 4.6v3.4"/><circle cx="8.8" cy="13.3" r="1.05"/><circle cx="15.2" cy="13.3" r="1.05"/><path d="M9.6 16.6h4.8"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20.4a7 7 0 0 1 14 0"/>',
  book: '<path d="M4 5.6A2.6 2.6 0 0 1 6.6 3H19v15.6H6.6A2.6 2.6 0 0 0 4 21.2V5.6Z"/><path d="M19 15.4H6.6A2.6 2.6 0 0 0 4 18"/>',
  flask: '<path d="M9.2 3h5.6M10 3v6.1l-5 8.4A2 2 0 0 0 6.8 20.5h10.4a2 2 0 0 0 1.8-3L14 9.1V3"/>',
  chart: '<path d="M4 20.5V10.5M9.3 20.5V4.8M14.7 20.5v-7.2M20 20.5V8.6"/>',
  clipboard: '<rect x="5.5" y="5" width="13" height="15.6" rx="2.2"/><path d="M9 5V3.4h6V5"/><path d="M8.6 10h6.8M8.6 13.6h6.8M8.6 17.2h4"/>',

  // ---------------- 设备 / 媒体 ----------------
  watch: '<rect x="6.6" y="6.6" width="10.8" height="10.8" rx="3"/><path d="M9.2 6.6 9.7 3.2h4.6l.5 3.4M9.2 17.4l.5 3.4h4.6l.5-3.4"/>',
  camera: '<path d="M4 9a2.2 2.2 0 0 1 2.2-2.2h1.6l1.2-1.9h6L16.2 6.8h1.8A2.2 2.2 0 0 1 20.2 9v7.8a2.2 2.2 0 0 1-2.2 2.2H6.2A2.2 2.2 0 0 1 4 16.8V9Z"/><circle cx="12" cy="12.9" r="3.2"/>',
  image: '<rect x="3.6" y="5" width="16.8" height="14" rx="2.6"/><path d="M4.2 16.2 8.8 11.6l3.5 3.5 3-3 4.5 4.5"/><circle cx="8.6" cy="9.4" r="1.15"/>',
  search: '<circle cx="11" cy="11" r="6.1"/><path d="M15.5 15.5 20 20"/>',
  plate: '<path d="M3.4 11.2h17.2a8.6 8.6 0 0 1-17.2 0Z"/><path d="M8.2 7.6c0-1.4 1.7-2.5 3.8-2.5s3.8 1.1 3.8 2.5"/>',
  apple: '<path d="M12 8.6c1-1.6 2.6-2 3.8-1.4 1.9.9 2.6 3.4 2 6.1-.6 2.9-2.6 5.3-4.6 5.3-.6 0-1-.2-1.2-.2s-.6.2-1.2.2c-2 0-4-2.4-4.6-5.3-.6-2.7.1-5.2 2-6.1 1.2-.6 2.8-.2 3.8 1.4Z"/><path d="M12 8.6V6a3 3 0 0 1 3-3"/>',
  laptop: '<rect x="4.2" y="6" width="15.6" height="9.6" rx="2"/><path d="M2.6 19h18.8"/>',
  pen: '<path d="M4 20l1-4L16.4 4.6a2.1 2.1 0 0 1 3 3L8 19l-4 1Z"/><path d="M14.6 6.4 17.6 9.4"/>',
  ruler: '<rect x="2.6" y="8" width="18.8" height="8" rx="1.9"/><path d="M7.2 8v3M11.2 8v4M15.2 8v3M19.2 8v4"/>',
  scale: '<path d="M12 4v3.2M6.4 20.4h11.2M3.4 10.4h17.2"/><path d="M7.4 10.4 4.4 16.6h6L7.4 10.4ZM16.6 10.4l-3 6.2h6l-3-6.2Z"/>',
  inbox: '<path d="M3.6 12.4h3.9l1.2 2.4h6.6l1.2-2.4h3.9"/><path d="M5.2 5.8h13.6l2 6.6v4.2a2.2 2.2 0 0 1-2.2 2.2H5.4a2.2 2.2 0 0 1-2.2-2.2v-4.2l2-6.6Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3.2v2M12 18.8v2M4.4 4.4l1.5 1.5M18.1 18.1l1.5 1.5M3.2 12h2M18.8 12h2M4.4 19.6l1.5-1.5M18.1 5.9l1.5-1.5"/>',
  moon: '<path d="M20 14.6A8.6 8.6 0 0 1 9.4 4a8.6 8.6 0 1 0 10.6 10.6Z"/>',
};

const inner = computed(() => ICONS[props.name] || ICONS.dot);
</script>

<style scoped>
.app-icon {
  display: inline-block;
  vertical-align: -0.15em;
  flex: none;
}
</style>

#!/usr/bin/env python
"""
PDF 页面体检：找出空白页 / 近空白页，并给出每页的文字量与图片数
===========================================================================
用法：
  python tools/check-pdf-pages.py docs/智练SmartFit-技术文档.pdf
  python tools/check-pdf-pages.py docs/xxx.pdf --min-chars 40      # 自定义"空白"阈值
  python tools/check-pdf-pages.py docs/xxx.pdf --strict            # 有任何空白页就返回退出码 1

为什么要有它：
  HTML 打印成 PDF 时，`break-before: page` / `break-inside: avoid` / 大表格 / 长图片
  很容易多撑出一页——那一页往往只有页眉页码，看起来像"文档坏了"。
  人工翻 29 页很容易漏，脚本一次就能定位到第几页。
"""
import sys
import argparse

try:
    import pymupdf as fitz  # PyMuPDF >= 1.24 的新名字
except ImportError:  # 兼容旧版本
    import fitz


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--min-chars", type=int, default=25, help="正文文字少于该值视为近空白页")
    ap.add_argument("--strict", action="store_true", help="发现空白页时返回退出码 1")
    args = ap.parse_args()

    doc = fitz.open(args.pdf)
    print(f"\n页面体检：{args.pdf}　共 {doc.page_count} 页\n")
    print("页码 | 正文字符 | 图片 | 判定")
    print("-----+----------+------+------------------")

    blanks = []
    for i, page in enumerate(doc, start=1):
        text = page.get_text("text").strip()
        chars = len("".join(text.split()))
        # 统计图片：页面上的位图对象
        images = len(page.get_images(full=True))
        # 判定：正文很少且没有图片 → 空白页
        if chars < args.min_chars and images == 0:
            verdict = "★ 空白页（只有页眉/页码）"
            blanks.append(i)
        elif chars < args.min_chars:
            verdict = "近空白（含 1 张图片）"
        else:
            verdict = "正常"
        print(f"{i:>4} | {chars:>8} | {images:>4} | {verdict}")

    doc.close()
    print()
    if blanks:
        print(f"发现 {len(blanks)} 个空白页：第 {'、'.join(str(b) for b in blanks)} 页")
        if args.strict:
            sys.exit(1)
    else:
        print("没有空白页 ✓")


if __name__ == "__main__":
    main()

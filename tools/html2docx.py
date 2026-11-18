#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
HTML 技术文档 → Word（.docx）转换器
===========================================================================
用法：
  python tools/html2docx.py docs/技术文档.html docs/智练SmartFit-技术文档.docx

为什么不用 Word 直接打开 HTML 另存：
  Word 的 HTML 导入会丢掉本项目的打印样式（品牌绿标题、左侧色条、代码块深色底、
  提示框、流程图、图片尺寸），出来是一篇"能读但不像"的文档，和 PDF 差得远。
  这里按 PDF 的版式规则逐类映射，保证 **同一份内容、同样的层级、同样带图**。

映射关系（与 docs/技术文档.html 的 CSS 一一对应）：
  @page 12/11mm          → A4 + 上下左右页边距
  h1（19pt / 绿色 / 下边框 / 分页）→ Heading1 样式 + 段前分页
  h2（12.4pt / 左色条）  → Heading2 + 左边框
  h3 / h4                → Heading3 / Heading4
  p / ul / ol / li       → 正文 / 项目符号 / 编号（沿用列表样式）
  pre                    → 深色底等宽段落（保留换行与缩进）
  table                  → Word 表格（表头浅绿底、0.5pt 灰边框、按 th 的宽度百分比设列宽）
  figure > img + figcaption → 内嵌图片（限高 49mm，与 PDF 一致）+ 居中小字图注
  .tip / .warn / .box    → 单格底纹表（绿 / 琥珀 / 青）+ 左侧色条
  .flow / .arch          → 单行多格表，一格一步（还原横向流水线）
  .chip                  → 【标签】内联文本
  .cover                 → 封面：居中大标题 + 信息块
  .toc                   → 目录列表

依赖：python-docx（已确认本机可用）、Pillow（量图片尺寸），无需 Word。
"""
import os
import sys

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Mm, Pt, RGBColor
from PIL import Image

try:
    from lxml import html as LH
except ImportError:  # pragma: no cover
    print('✗ 需要 lxml：python -m pip install lxml', file=sys.stderr)
    sys.exit(1)

# ---------------------------------------------------------------- 版式常量（对齐 PDF 的 CSS）
PAGE_W, PAGE_H = Cm(21), Cm(29.7)
MARGIN_TOP, MARGIN_OTHER = Mm(12), Mm(11)
BODY_FONT = 'Microsoft YaHei'
BODY_SIZE = Pt(9.0)
LINE_SPACING = 1.08
MONO_FONT = 'Consolas'
IMG_MAX_H = Mm(49)
CONTENT_W = Cm(21) - Mm(11) * 2

C_DARK = RGBColor(0x1F, 0x29, 0x37)
C_H1 = RGBColor(0x06, 0x5F, 0x46)
C_H3 = RGBColor(0x0F, 0x76, 0x6E)
C_H4 = RGBColor(0x33, 0x41, 0x55)
C_CODE = RGBColor(0x0F, 0x76, 0x6E)
C_GRAY = RGBColor(0x64, 0x74, 0x8B)
C_PRE_FG = RGBColor(0xD1, 0xFA, 0xE5)

BG_H1_LINE = '10B981'
BG_TH = 'EEF6F1'
BG_TIP = 'F0FDF4'
BG_WARN = 'FFFBEB'
BG_BOX = 'F0FDFA'
BG_PRE = '0F172A'
BG_CODE = 'F1F5F9'
BG_QUOTE = 'F8FAFC'
C_QUOTE = RGBColor(0x47, 0x55, 0x69)
BORDER_GRAY = 'CBD5E1'
TABLE_FONT = Pt(8.0)
H1_SIZE, H2_SIZE, H3_SIZE, H4_SIZE = Pt(19), Pt(12.4), Pt(11), Pt(10.2)
PRE_SIZE = Pt(8)
CODE_SIZE = Pt(8.6)


# ---------------------------------------------------------------- 主题（两套版式）
PROFILES = {
    # 技术文档（docs/技术文档.html）：深色代码块 + 品牌绿 #065F46 + 9pt 正文
    'tech': {},
    # Markdown 导出稿（docs/*.md 经 export-doc.mjs 生成的 print.html）：
    # 浅色代码块 + #0F9D58 绿 + 10.5pt 正文 + 1.62 行高，跟它的打印 CSS 保持一致
    'md': {
        'BODY_SIZE': Pt(10.5),
        'LINE_SPACING': 1.42,
        'IMG_MAX_H': Mm(62),
        'C_DARK': RGBColor(0x1F, 0x2A, 0x37),
        'C_H1': RGBColor(0x0F, 0x9D, 0x58),
        'C_H3': RGBColor(0x1F, 0x2A, 0x37),
        'C_H4': RGBColor(0x33, 0x41, 0x55),
        'C_CODE': RGBColor(0xBE, 0x12, 0x3C),
        'BG_H1_LINE': '0F9D58',
        'BG_PRE': 'F8FAFC',
        'C_PRE_FG': RGBColor(0x33, 0x41, 0x55),
        'PRE_SIZE': Pt(8.5),
        'CODE_SIZE': Pt(9),
        'H1_SIZE': Pt(18),
        'H2_SIZE': Pt(14),
        'H3_SIZE': Pt(12),
        'H4_SIZE': Pt(11),
        'TABLE_FONT': Pt(9),
        'BG_QUOTE': 'F8FAFC',
        'C_QUOTE': RGBColor(0x47, 0x55, 0x69),
    },
}


def apply_profile(name):
    """按主题覆盖模块级常量（方法在调用时读取全局，所以这里重绑定即生效）"""
    global BODY_SIZE, LINE_SPACING, IMG_MAX_H, C_DARK, C_H1, C_H3, C_H4, C_CODE
    global BG_H1_LINE, BG_PRE, C_PRE_FG, PRE_SIZE, CODE_SIZE
    global H1_SIZE, H2_SIZE, H3_SIZE, H4_SIZE, TABLE_FONT, BG_QUOTE, C_QUOTE
    for key, val in PROFILES.get(name, {}).items():
        globals()[key] = val



# ---------------------------------------------------------------- 低层工具
def set_run(run, size=None, bold=None, color=None, font=None, italic=None):
    if font:
        run.font.name = font
        rpr = run._element.get_or_add_rPr()
        rfonts = rpr.find(qn('w:rFonts'))
        if rfonts is None:
            rfonts = OxmlElement('w:rFonts')
            rpr.append(rfonts)
        rfonts.set(qn('w:ascii'), font)
        rfonts.set(qn('w:hAnsi'), font)
        rfonts.set(qn('w:eastAsia'), font)
    if size is not None:
        run.font.size = size
    if bold is not None:
        run.font.bold = bold
    if italic is not None:
        run.font.italic = italic
    if color is not None:
        run.font.color.rgb = color
    return run


def shade(element, hex_fill):
    """给段落（pPr）或单元格（tcPr）加底纹"""
    props = element.get_or_add_pPr() if element.tag.endswith('}p') else element._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_fill)
    props.append(shd)


def cell_shade(cell, hex_fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), hex_fill)
    tc_pr.append(shd)


def para_border(paragraph, side='left', size=18, color=BG_H1_LINE, space=4):
    """给段落加边框（size 单位 1/8 pt，18 ≈ 2.25pt）"""
    p_pr = paragraph._p.get_or_add_pPr()
    pbdr = p_pr.find(qn('w:pBdr'))
    if pbdr is None:
        pbdr = OxmlElement('w:pBdr')
        p_pr.append(pbdr)
    el = OxmlElement(f'w:{side}')
    el.set(qn('w:val'), 'single')
    el.set(qn('w:sz'), str(size))
    el.set(qn('w:space'), str(space))
    el.set(qn('w:color'), color)
    pbdr.append(el)


def table_full_width(table):
    """让表格撑满正文宽度并按内容自动分配列宽（否则 Word 默认窄列会把行拉得很高）"""
    tbl_pr = table._tbl.tblPr
    tbl_w = OxmlElement('w:tblW')
    tbl_w.set(qn('w:w'), '5000')
    tbl_w.set(qn('w:type'), 'pct')
    tbl_pr.append(tbl_w)
    layout = OxmlElement('w:tblLayout')
    layout.set(qn('w:type'), 'autofit')
    tbl_pr.append(layout)


def table_borders(table, color=BORDER_GRAY, size=4):
    tbl_pr = table._tbl.tblPr
    borders = OxmlElement('w:tblBorders')
    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        el = OxmlElement(f'w:{edge}')
        el.set(qn('w:val'), 'single')
        el.set(qn('w:sz'), str(size))
        el.set(qn('w:space'), '0')
        el.set(qn('w:color'), color)
        borders.append(el)
    tbl_pr.append(borders)


def cell_margins(table, top=12, bottom=12, left=55, right=55):
    tbl_pr = table._tbl.tblPr
    mar = OxmlElement('w:tblCellMar')
    for side, val in (('top', top), ('left', left), ('bottom', bottom), ('right', right)):
        el = OxmlElement(f'w:{side}')
        el.set(qn('w:w'), str(val))
        el.set(qn('w:type'), 'dxa')
        mar.append(el)
    tbl_pr.append(mar)


def add_page_number_footer(section):
    footer = section.footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run('智练 SmartFit · 技术文档　　')
    set_run(run, size=Pt(8), color=C_GRAY)
    run2 = p.add_run()
    set_run(run2, size=Pt(8), color=C_GRAY)
    fld = OxmlElement('w:fldSimple')
    fld.set(qn('w:instr'), 'PAGE')
    run2._element.addnext(fld)
    run3 = p.add_run(' / ')
    set_run(run3, size=Pt(8), color=C_GRAY)
    run4 = p.add_run()
    set_run(run4, size=Pt(8), color=C_GRAY)
    fld2 = OxmlElement('w:fldSimple')
    fld2.set(qn('w:instr'), 'NUMPAGES')
    run4._element.addnext(fld2)


# ---------------------------------------------------------------- 内联渲染
def render_inline(paragraph, node, base_size=None, base_color=None, bold=False):
    base_size = base_size or BODY_SIZE
    base_color = base_color or C_DARK
    """把一段 HTML 的子节点渲染成 Word run（递归处理 b/code/span 等）"""
    tag = node.tag.lower() if isinstance(node.tag, str) else ''
    cls = node.get('class', '') or ''
    text_src = node.text

    if tag in ('b', 'strong'):
        bold = True
    if tag == 'code':
        if text_src:
            r = paragraph.add_run(text_src)
            set_run(r, size=CODE_SIZE, font=MONO_FONT, color=C_CODE, bold=bold)
            r.font.highlight_color = None
        # code 内一般不嵌套，直接返回
        if node.tail:
            r = paragraph.add_run(node.tail)
            set_run(r, size=base_size, color=base_color, bold=bold)
        return
    if tag == 'span' and 'small' in cls:
        if text_src:
            r = paragraph.add_run(text_src)
            set_run(r, size=Pt(8.3), color=C_GRAY, bold=bold)
    elif tag == 'span' and 'en' in cls:
        if text_src:
            r = paragraph.add_run(text_src)
            set_run(r, size=Pt(8), color=C_GRAY)
    elif tag == 'span' and 'chip' in cls:
        if text_src:
            r = paragraph.add_run(f'【{text_src.strip()}】')
            set_run(r, size=Pt(8.6), color=C_H3, bold=True)
    elif tag == 'br':
        paragraph.add_run().add_break(WD_BREAK.LINE)
    elif tag in ('a',):
        if text_src:
            r = paragraph.add_run(text_src)
            set_run(r, size=base_size, color=RGBColor(0x1D, 0x4E, 0xD8), bold=bold)
    else:
        if text_src:
            r = paragraph.add_run(text_src)
            set_run(r, size=base_size, color=base_color, bold=bold)

    for child in node:
        if isinstance(child.tag, str):
            render_inline(paragraph, child, base_size, base_color, bold)
        if child.tail:
            r = paragraph.add_run(child.tail)
            set_run(r, size=base_size, color=base_color, bold=bold)


def text_of(node):
    return ' '.join(''.join(node.itertext()).split())


# ---------------------------------------------------------------- 块级渲染
class Converter:
    def __init__(self, html_path):
        self.doc = Document()
        self.html_path = html_path
        self.base_dir = os.path.dirname(os.path.abspath(html_path))
        self._setup_page()
        tree = LH.parse(html_path)
        self.body = tree.find('body')

    def _setup_page(self):
        sec = self.doc.sections[0]
        sec.page_width, sec.page_height = PAGE_W, PAGE_H
        sec.top_margin = MARGIN_TOP
        sec.bottom_margin = MARGIN_OTHER
        sec.left_margin = MARGIN_OTHER
        sec.right_margin = MARGIN_OTHER
        # 正文默认样式
        style = self.doc.styles['Normal']
        style.font.name = BODY_FONT
        style.font.size = BODY_SIZE
        style.font.color.rgb = C_DARK
        rpr = style.element.get_or_add_rPr()
        rfonts = rpr.find(qn('w:rFonts'))
        if rfonts is None:
            rfonts = OxmlElement('w:rFonts')
            rpr.append(rfonts)
        rfonts.set(qn('w:eastAsia'), BODY_FONT)
        pf = style.paragraph_format
        pf.line_spacing = LINE_SPACING
        pf.space_before = Pt(0)
        pf.space_after = Pt(2)
        add_page_number_footer(sec)

    # ------------- 各类块
    def heading(self, node, level):
        text = text_of(node)
        p = self.doc.add_paragraph()
        pf = p.paragraph_format
        if level == 1:
            p.style = self.doc.styles['Heading 1']
            pf.page_break_before = True
            pf.space_before = Pt(0)
            pf.space_after = Pt(10)
            r = p.add_run(text)
            set_run(r, size=H1_SIZE, bold=True, color=C_H1)
            para_border(p, 'bottom', size=20, color=BG_H1_LINE, space=4)
        elif level == 2:
            p.style = self.doc.styles['Heading 2']
            pf.space_before = Pt(9)
            pf.space_after = Pt(4)
            pf.left_indent = Pt(8)
            r = p.add_run(text)
            set_run(r, size=H2_SIZE, bold=True, color=C_H1)
            para_border(p, 'left', size=30, color=BG_H1_LINE, space=6)
        elif level == 3:
            p.style = self.doc.styles['Heading 3']
            pf.space_before = Pt(9)
            pf.space_after = Pt(4)
            r = p.add_run(text)
            set_run(r, size=H3_SIZE, bold=True, color=C_H3)
        else:
            p.style = self.doc.styles['Heading 4']
            pf.space_before = Pt(9)
            pf.space_after = Pt(4)
            r = p.add_run(text)
            set_run(r, size=H4_SIZE, bold=True, color=C_H4)
        return p

    def para(self, node, align=None, size=BODY_SIZE, color=C_DARK, style=None):
        p = self.doc.add_paragraph(style=style)
        if align:
            p.alignment = align
        p.paragraph_format.space_before = Pt(1)
        p.paragraph_format.space_after = Pt(2)
        render_inline(p, node, size, color)
        return p

    def pre(self, node):
        code = node.text_content().rstrip('\n')
        p = self.doc.add_paragraph()
        pf = p.paragraph_format
        pf.space_before = Pt(4)
        pf.space_after = Pt(4)
        pf.left_indent = Pt(0)
        pf.line_spacing = 1.1
        shade(p._p, BG_PRE)
        lines = code.split('\n')
        for idx, line in enumerate(lines):
            r = p.add_run(line)
            set_run(r, size=PRE_SIZE, font=MONO_FONT, color=C_PRE_FG)
            if idx < len(lines) - 1:
                r.add_break(WD_BREAK.LINE)
        return p

    def list_block(self, node, ordered=False):
        for li in node.findall('li'):
            p = self.doc.add_paragraph(style='List Number' if ordered else 'List Bullet')
            p.paragraph_format.space_before = Pt(1)
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.left_indent = Pt(14)
            render_inline(p, li)

    def table(self, node):
        rows = node.findall('.//tr')
        if not rows:
            return
        ncols = max(len(r.findall('./th')) + len(r.findall('./td')) for r in rows)
        t = self.doc.add_table(rows=0, cols=ncols)
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        t.autofit = True
        table_borders(t)
        cell_margins(t)
        table_full_width(t)
        # 列宽：按首个含 th 的行里的 style="width: X%"
        widths = []
        for th in node.findall('.//th'):
            style = th.get('style', '')
            if 'width' in style:
                try:
                    pct = float(style.split('width:')[1].split('%')[0].strip())
                    widths.append(pct)
                except Exception:
                    pass
        for tr in rows:
            cells_html = tr.findall('./th') + tr.findall('./td')
            if not cells_html:
                continue
            row = t.add_row()
            for i, cell_html in enumerate(cells_html[:ncols]):
                cell = row.cells[i]
                cell.text = ''
                p = cell.paragraphs[0]
                p.paragraph_format.space_before = Pt(0)
                p.paragraph_format.space_after = Pt(0)
                p.paragraph_format.line_spacing = 1.2
                render_inline(p, cell_html, TABLE_FONT)
                if cell_html.tag.lower() == 'th' or (tr.findall('./th') and cell_html in tr.findall('./th')):
                    cell_shade(cell, BG_TH)
                    for r in p.runs:
                        r.font.bold = True
        if widths and len(widths) == ncols:
            for i, pct in enumerate(widths):
                w = int(CONTENT_W * pct / 100)
                for row in t.rows:
                    row.cells[i].width = w
        self._spacer()

    def figure(self, node):
        img = node.find('.//img')
        if img is None:
            return
        src = img.get('src', '')
        path = os.path.join(self.base_dir, src)
        if os.path.exists(path):
            with Image.open(path) as im:
                w_px, h_px = im.size
            # 限高 49mm，同时不超过正文宽度
            h = IMG_MAX_H
            w = int(h * w_px / h_px)
            if w > CONTENT_W:
                w = CONTENT_W
                h = int(w * h_px / w_px)
            p = self.doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = Pt(4)
            p.add_run().add_picture(path, width=w, height=h)
        cap = node.find('figcaption')
        if cap is not None and text_of(cap):
            cp = self.doc.add_paragraph()
            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
            cp.paragraph_format.space_after = Pt(6)
            r = cp.add_run(text_of(cap))
            set_run(r, size=Pt(8.2), color=C_GRAY)

    def callout(self, node, fill):
        """提示框：单格底纹表 + 左侧色条"""
        t = self.doc.add_table(rows=1, cols=1)
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        cell = t.rows[0].cells[0]
        cell.width = CONTENT_W
        cell_shade(cell, fill)
        self._no_borders(t)
        table_full_width(t)
        cell.text = ''
        first = True
        # 框内每个块级子元素渲染成一个段落
        for child in node:
            if not isinstance(child.tag, str):
                continue
            tag = child.tag.lower()
            if tag in ('ul', 'ol'):
                for li in child.findall('li'):
                    p = cell.paragraphs[0] if first else cell.add_paragraph()
                    first = False
                    p.paragraph_format.space_after = Pt(1)
                    r = p.add_run('· ')
                    set_run(r, size=Pt(9), color=C_DARK)
                    render_inline(p, li, Pt(9))
            else:
                p = cell.paragraphs[0] if first else cell.add_paragraph()
                first = False
                p.paragraph_format.space_after = Pt(1)
                render_inline(p, child, Pt(9))
        if first and text_of(node):
            render_inline(cell.paragraphs[0], node, Pt(9))
        self._spacer()

    @staticmethod
    def _no_borders(table, color='E2E8F0'):
        tbl_pr = table._tbl.tblPr
        borders = OxmlElement('w:tblBorders')
        for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
            el = OxmlElement(f'w:{edge}')
            el.set(qn('w:val'), 'single')
            el.set(qn('w:sz'), '4')
            el.set(qn('w:space'), '0')
            el.set(qn('w:color'), color)
            borders.append(el)
        tbl_pr.append(borders)

    def flow(self, node):
        """横向流水线 → 单行多格表（一格一步）"""
        steps = node.findall('.//div[@class="step"]') or [
            d for d in node.findall('.//div') if 'step' in (d.get('class') or '')
        ]
        if not steps:
            self.paragraph_from_node(node)
            return
        t = self.doc.add_table(rows=1, cols=len(steps))
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        table_borders(t, color=BG_H1_LINE, size=4)
        cell_margins(t, 40, 40, 50, 50)
        table_full_width(t)
        for i, step in enumerate(steps):
            cell = t.rows[0].cells[i]
            cell.width = int(CONTENT_W / len(steps))
            cell.text = ''
            n = step.find("./div[@class='n']")
            ti = step.find("./div[@class='t']")
            d = step.find("./div[@class='d']")
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_after = Pt(0)
            if n is not None:
                r = p.add_run(text_of(n))
                set_run(r, size=Pt(7.5), color=C_GRAY)
            if ti is not None:
                p2 = cell.add_paragraph()
                p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p2.paragraph_format.space_after = Pt(0)
                r = p2.add_run(text_of(ti))
                set_run(r, size=Pt(8.4), bold=True, color=C_H1)
            if d is not None:
                p3 = cell.add_paragraph()
                p3.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p3.paragraph_format.space_after = Pt(0)
                r = p3.add_run(text_of(d).replace('  ', ' '))
                set_run(r, size=Pt(7.4), color=C_GRAY)
        self._spacer()

    def cover(self, node):
        for child in node:
            if not isinstance(child.tag, str):
                continue
            cls = child.get('class', '') or ''
            tag = child.tag.lower()
            if tag == 'h1' or 'cover-title' in cls:
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p.paragraph_format.space_before = Pt(60)
                p.paragraph_format.space_after = Pt(6)
                r = p.add_run(text_of(child))
                set_run(r, size=Pt(34), bold=True, color=RGBColor(0x06, 0x4E, 0x3B))
            elif 'badge' in cls:
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                r = p.add_run(text_of(child))
                set_run(r, size=Pt(10.5), color=C_GRAY)
            elif 'divider' in cls:
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                para_border(p, 'bottom', size=12, color=BG_H1_LINE)
            elif 'meta' in cls:
                for line in child:
                    if not isinstance(line.tag, str):
                        continue
                    p = self.doc.add_paragraph()
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    p.paragraph_format.space_after = Pt(2)
                    render_inline(p, line, Pt(9.6))
            elif 'foot' in cls:
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p.paragraph_format.space_before = Pt(30)
                r = p.add_run(text_of(child))
                set_run(r, size=Pt(8.4), color=C_GRAY)
            else:
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                render_inline(p, child, Pt(12))


    def _pic_size(self, src):
        """按限高与正文宽度算图片尺寸（保持比例）"""
        path = src if os.path.isabs(src) else os.path.join(self.base_dir, src)
        if not os.path.exists(path):
            return {}
        with Image.open(path) as im:
            w_px, h_px = im.size
        h = IMG_MAX_H
        w = int(h * w_px / h_px)
        if w > CONTENT_W:
            w = CONTENT_W
            h = int(w * h_px / w_px)
        return {'width': w, 'height': h}

    def image_para(self, src, alt=''):
        """独占一段的图片（Markdown 的 ![](x) 常见形态）"""
        path = src if os.path.isabs(src) else os.path.join(self.base_dir, src)
        if not os.path.exists(path):
            return None
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(4)
        p.add_run().add_picture(path, **self._pic_size(src))
        if alt:
            cp = self.doc.add_paragraph()
            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
            cp.paragraph_format.space_after = Pt(6)
            r = cp.add_run(alt)
            set_run(r, size=Pt(8.6), color=C_GRAY)
        return p

    def blockquote(self, node):
        """引用块：浅底 + 左侧绿条（对应打印 CSS 的 blockquote）"""
        texts = []
        for child in node:
            if isinstance(child.tag, str) and child.tag.lower() == 'p':
                texts.append(text_of(child))
            elif isinstance(child.tag, str):
                texts.append(text_of(child))
        body = [t for t in texts if t]
        if not body and text_of(node):
            body = [text_of(node)]
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(4)
        p.paragraph_format.space_after = Pt(4)
        p.paragraph_format.left_indent = Pt(6)
        shade(p._p, BG_QUOTE)
        para_border(p, 'left', size=18, color=BG_H1_LINE, space=6)
        for i, t in enumerate(body):
            r = p.add_run(t)
            set_run(r, size=Pt(9.6), color=C_QUOTE)
            if i < len(body) - 1:
                r.add_break(WD_BREAK.LINE)

    def _spacer(self):
        p = self.doc.add_paragraph()
        p.paragraph_format.space_before = Pt(0)
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 0.4
        return p

    def paragraph_from_node(self, node):
        p = self.doc.add_paragraph()
        render_inline(p, node)

    def section(self, node):
        cls = node.get('class', '') or ''
        if 'cover' in cls:
            self.cover(node)
            return
        for child in node:
            if isinstance(child.tag, str):
                self.block(child)

    def block(self, node):
        tag = node.tag.lower()
        cls = node.get('class', '') or ''
        if tag in ('h1', 'h2', 'h3', 'h4', 'h5', 'h6'):
            self.heading(node, int(tag[1]))
        elif tag == 'p':
            imgs = [c for c in node if isinstance(c.tag, str) and c.tag.lower() == 'img']
            if imgs and not ''.join(node.itertext()).strip():
                for im in imgs:
                    self.image_para(im.get('src', ''), im.get('alt', ''))
                return
            self.para(node)
        elif tag == 'ul':
            self.list_block(node, ordered=False)
        elif tag == 'ol':
            self.list_block(node, ordered=True)
        elif tag == 'table':
            self.table(node)
        elif tag == 'pre':
            self.pre(node)
        elif tag == 'figure':
            self.figure(node)
        elif tag == 'img':
            fake = LH.fromstring(f'<figure>{LH.tostring(node, encoding="unicode")}</figure>')
            self.figure(fake)
        elif tag == 'blockquote':
            self.blockquote(node)
        elif tag == 'hr':
            self.doc.add_paragraph()
        elif tag in ('div', 'section', 'article'):
            if 'tip' in cls:
                return self.callout(node, BG_TIP)
            if 'warn' in cls:
                return self.callout(node, BG_WARN)
            if 'box' in cls:
                return self.callout(node, BG_BOX)
            if 'flow' in cls or 'arch' in cls:
                return self.flow(node)
            if 'cover' in cls:
                return self.cover(node)
            # 普通容器：优先当段落，内含块级元素则递归
            if any(isinstance(c.tag, str) and c.tag.lower() in
                   ('div', 'p', 'ul', 'ol', 'table', 'pre', 'figure', 'h1', 'h2', 'h3', 'h4', 'section')
                   for c in node):
                for child in node:
                    if isinstance(child.tag, str):
                        self.block(child)
            else:
                self.paragraph_from_node(node)
        elif tag == 'li':
            p = self.doc.add_paragraph(style='List Bullet')
            render_inline(p, node)
        else:
            self.paragraph_from_node(node)

    def run(self):
        self.section(self.body)
        return self.doc


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    profile = 'tech'
    for a in sys.argv[1:]:
        if a.startswith('--profile='):
            profile = a.split('=', 1)[1]
    if len(args) < 2:
        print('用法: python tools/html2docx.py <input.html> <output.docx> [--profile=tech|md]', file=sys.stderr)
        sys.exit(2)
    apply_profile(profile)
    src, out = args[0], args[1]
    if not os.path.exists(src):
        print(f'✗ 找不到 {src}', file=sys.stderr)
        sys.exit(1)
    conv = Converter(src)
    doc = conv.run()
    doc.save(out)
    size = os.path.getsize(out)
    print(f'✓ Word：{out}（{size / 1024:.0f} KB）')


if __name__ == '__main__':
    main()

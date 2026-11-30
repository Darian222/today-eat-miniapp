# -*- coding: utf-8 -*-
"""Convert 开题报告.md to a formatted .docx (Chinese academic style)."""
import re
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn

SRC = r"D:\Documents\New project 2-微信小程序-今天吃食\output\开题报告.md"
DST = r"D:\Documents\New project 2-微信小程序-今天吃食\output\开题报告.docx"

doc = Document()

# ---- base style: Chinese font ----
style = doc.styles['Normal']
style.font.name = 'Times New Roman'
style.font.size = Pt(12)
style.element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')

# page margins
for section in doc.sections:
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(3.18)
    section.right_margin = Cm(3.18)


def set_cn_font(run, font='宋体', size=12, bold=False):
    run.font.name = 'Times New Roman'
    run._element.rPr.rFonts.set(qn('w:eastAsia'), font)
    run.font.size = Pt(size)
    run.bold = bold


def add_heading(text, level):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(12)
    p.paragraph_format.space_after = Pt(6)
    run = p.add_run(text)
    if level == 0:
        set_cn_font(run, '黑体', 18, True)
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    elif level == 1:
        set_cn_font(run, '黑体', 16, True)
    elif level == 2:
        set_cn_font(run, '黑体', 14, True)
    else:
        set_cn_font(run, '黑体', 12, True)
    return p


def add_body(text, indent=True):
    p = doc.add_paragraph()
    p.paragraph_format.line_spacing = 1.5
    if indent:
        p.paragraph_format.first_line_indent = Pt(24)
    # bold inline **xxx**
    parts = re.split(r'(\*\*[^*]+\*\*)', text)
    for part in parts:
        if part.startswith('**') and part.endswith('**'):
            r = p.add_run(part[2:-2])
            set_cn_font(r, '宋体', 12, True)
        else:
            r = p.add_run(part)
            set_cn_font(r, '宋体', 12, False)
    return p


def add_list_item(text, ordered=False):
    p = doc.add_paragraph(style='List Number' if ordered else 'List Bullet')
    p.paragraph_format.line_spacing = 1.5
    parts = re.split(r'(\*\*[^*]+\*\*)', text)
    for part in parts:
        if part.startswith('**') and part.endswith('**'):
            r = p.add_run(part[2:-2]); set_cn_font(r, '宋体', 12, True)
        else:
            r = p.add_run(part); set_cn_font(r, '宋体', 12, False)
    return p


def add_table(rows):
    if not rows:
        return
    cols = len(rows[0])
    t = doc.add_table(rows=len(rows), cols=cols)
    t.style = 'Table Grid'
    for i, row in enumerate(rows):
        for j, cell in enumerate(row):
            c = t.cell(i, j)
            c.text = ''
            p = c.paragraphs[0]
            r = p.add_run(cell.strip())
            set_cn_font(r, '宋体', 10.5, bold=(i == 0))
    doc.add_paragraph()


# ---- parse markdown ----
with open(SRC, encoding='utf-8') as f:
    lines = f.read().splitlines()

i = 0
while i < len(lines):
    line = lines[i].rstrip()

    # table block
    if line.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:|-]+\|$', lines[i+1].strip()):
        tbl = []
        while i < len(lines) and lines[i].strip().startswith('|'):
            cells = [c.strip() for c in lines[i].strip().strip('|').split('|')]
            tbl.append(cells)
            i += 1
        # drop separator row
        tbl = [r for r in tbl if not re.match(r'^[\s:-]+$', ''.join(r))]
        add_table(tbl)
        continue

    if not line.strip():
        i += 1
        continue

    m = re.match(r'^(#{1,4})\s+(.*)$', line)
    if m:
        level = len(m.group(1))
        add_heading(m.group(2).strip(), level)
        i += 1
        continue

    # horizontal rule
    if re.match(r'^-{3,}$', line.strip()):
        i += 1
        continue

    # ordered list
    m = re.match(r'^\d+\.\s+(.*)$', line)
    if m:
        add_list_item(m.group(1), ordered=True)
        i += 1
        continue

    # bullet list
    m = re.match(r'^[-*]\s+(.*)$', line)
    if m:
        add_list_item(m.group(1), ordered=False)
        i += 1
        continue

    # blockquote
    if line.startswith('>'):
        text = line.lstrip('>').strip()
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Pt(24)
        p.paragraph_format.line_spacing = 1.5
        r = p.add_run(text)
        set_cn_font(r, '楷体', 12, False)
        i += 1
        continue

    add_body(line)
    i += 1

doc.save(DST)
print('OK ->', DST)

# -*- coding: utf-8 -*-
from docx import Document
from docx.oxml.ns import qn
d = Document(r'D:\Desktop\计科2303班_234030312_蔡道涵_毕业设计开题.docx')

def show(cell, label, n=6):
    print(f'=== {label} ===')
    for i, p in enumerate(cell.paragraphs[:n]):
        print(f'[{i}] align={p.alignment} style={p.style.name!r} text={p.text!r}')
        for r in p.runs:
            ea = None
            if r._element.rPr is not None and r._element.rPr.rFonts is not None:
                ea = r._element.rPr.rFonts.get(qn('w:eastAsia'))
            print(f'    run: name={r.font.name} size={r.font.size} bold={r.bold} eastAsia={ea}')

show(d.tables[2].rows[0].cells[0], 'table2 (实验过程)')
show(d.tables[0].rows[0].cells[0], 'table0 (实验目的)')
show(d.tables[3].rows[0].cells[0], 'table3 (实验总结)')

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, Cm, RGBColor

OUT = r"C:\\Users\\14491\\Desktop\\本科毕业设计项目现状总结.docx"

def font(run, size=11, bold=False, color=None):
    run.font.name = '宋体'
    run._element.rPr.rFonts.set(qn('w:eastAsia'), '宋体')
    run._element.rPr.rFonts.set(qn('w:ascii'), 'Times New Roman')
    run._element.rPr.rFonts.set(qn('w:hAnsi'), 'Times New Roman')
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.underline = False
    run.font.color.rgb = RGBColor(*(color or (0, 0, 0)))

def shade(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:fill'), fill)
    tc_pr.append(shd)

def heading(doc, text):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(9)
    p.paragraph_format.space_after = Pt(4)
    font(p.add_run(text), 14, True)

def body(doc, text):
    p = doc.add_paragraph()
    p.paragraph_format.first_line_indent = Cm(0.74)
    p.paragraph_format.line_spacing = 1.35
    p.paragraph_format.space_after = Pt(5)
    font(p.add_run(text))

def bullets(doc, items):
    for item in items:
        p = doc.add_paragraph(style='List Bullet')
        p.paragraph_format.line_spacing = 1.25
        p.paragraph_format.space_after = Pt(2)
        font(p.add_run(item))

doc = Document()
section = doc.sections[0]
section.top_margin = Cm(2.2); section.bottom_margin = Cm(2.2)
section.left_margin = Cm(2.7); section.right_margin = Cm(2.7)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_after = Pt(14)
font(p.add_run('本科毕业设计项目现状总结'), 20, True)

p = doc.add_paragraph()
p.paragraph_format.line_spacing = 1.5; p.paragraph_format.space_after = Pt(12)
font(p.add_run('本文总结“今天吃什么”微信小程序的当前完成情况、主要优势、存在问题，以及将其升级为本科毕业设计完整系统的建议。结论是：项目主体已具备应用型本科毕业设计基础，但需要补充云端协同、测试实验与工程文档，以增强系统完整性和答辩说服力。'))

heading(doc, '一、项目基本情况')
body(doc, '当前项目为微信小程序“今天吃什么”，定位为面向个人日常饮食选择场景的轻量化决策辅助工具。系统围绕“在多种饮食偏好和现实限制下，如何快速做出用餐决策”展开，采用微信小程序原生技术开发，目前以本地存储和前端本地算法为主，不依赖后端服务或网络接口。')

heading(doc, '二、已完成的功能')
table = doc.add_table(rows=1, cols=2)
table.alignment = WD_TABLE_ALIGNMENT.CENTER; table.style = 'Table Grid'
for i, text in enumerate(('模块', '已实现内容')):
    cell = table.rows[0].cells[i]; cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER; shade(cell, '1F4E78')
    cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER; font(cell.paragraphs[0].add_run(text), 10.5, True, (255,255,255))
rows = [
 ('推荐决策', '分类、辣度、荤素、餐段、人数五维筛选；近期避重；收藏加权与“不想吃”降权；倒计时和滚动动效；结果确认并写入历史。'),
 ('菜单管理', '内置约 100 条菜品，覆盖中餐、西餐、面食、火锅、甜品、饮料；支持搜索、收藏、新增、编辑、删除和恢复。'),
 ('历史统计', '记录用餐结果及消费金额；支持周、月、年统计，连续打卡、高频分类和自定义日期区间查询。'),
 ('设置与数据', '支持默认筛选条件、避重天数、加权推荐开关，以及备份、导入、偏好重置和数据清空。')]
for n, (name, detail) in enumerate(rows):
    cells = table.add_row().cells
    for i, text in enumerate((name, detail)):
        cells[i].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        if n % 2: shade(cells[i], 'EAF2F8')
        font(cells[i].paragraphs[0].add_run(text), 10.5, i == 0)

heading(doc, '三、已有技术特点')
body(doc, '项目已形成“数据层、算法层、交互层、统计层”的基本结构。推荐逻辑由多维约束筛选、近期用餐避重、候选集空缺降级、收藏加权、不想吃降权和加权随机抽样组成。该方案适用于低数据量、无后端场景，具有逻辑清晰、结果可解释和便于实验对比的特点。')
heading(doc, '四、当前优势')
bullets(doc, ['选题贴近日常生活，使用场景明确，能够解决实际的用餐决策问题。', '已形成推荐、菜单、记录、统计、数据管理的完整使用闭环。', '具备独立推荐逻辑、历史统计和本地数据治理，不是简单随机抽签工具。', '离线可用、响应快、无需上传个人饮食记录，具有一定隐私友好性。', '已有开题思路，能够围绕算法设计、功能测试、对照实验和效果评价展开论文。'])
heading(doc, '五、目前存在的主要问题')
bullets(doc, ['系统主要依赖前端和本地存储，缺少用户体系、云端数据库、跨设备同步、权限控制和服务端逻辑，可能被部分答辩老师认为系统架构偏轻。', '当前算法属于可解释的规则筛选与权重随机模型，适合定位为轻量化决策推荐，不宜夸大为复杂机器学习或人工智能模型。', '尚需补齐自动化测试、真机测试报告、用户调研数据、对照实验数据及统计分析结果。', '项目还需补充 README、系统架构图、数据库设计、测试报告、部署说明和规范的版本提交记录。'])
heading(doc, '六、建议的升级方向')
body(doc, '建议在不推翻现有系统的前提下，将项目升级为“本地优先、云端协同”的饮食决策系统。本地端保留离线筛选、推荐和缓存能力；云端增加用户身份、数据同步、公共菜品库和多人协同决策能力。')
bullets(doc, ['接入微信云开发：同步用户偏好、自定义菜品、历史记录和设置，实现跨设备数据迁移。', '建立公共菜品库：将内置菜品迁移至云数据库，支持公共菜品、个人菜品和标签化维护。', '增加饭搭子协同房间：多人提交口味、忌口、预算和偏好后，由云端汇总并给出共同可接受的推荐结果。', '实现群体推荐解释：说明结果满足了哪些成员的偏好、避开了哪些限制，以及为何分歧较小。', '增加实验模式：记录任务耗时、重抽次数、推荐序列、确认结果和满意度，为论文实验提供可导出的数据。'])
heading(doc, '七、初步结论')
body(doc, '当前项目可以作为本科毕业设计的基础，功能规模和技术内容已经达到应用型本科项目的基本要求。若进一步补充云端同步、多人协同决策、自动化测试、真实用户实验和规范工程文档，项目将从“本地功能型小程序”提升为具有完整系统架构和明确创新点的毕业设计。建议最终定位为：面向个人与多人用餐场景的本地优先饮食协同决策微信小程序。')
doc.save(OUT)

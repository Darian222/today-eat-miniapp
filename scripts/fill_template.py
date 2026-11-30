# -*- coding: utf-8 -*-
"""Re-fill template: de-attribution literature review, honest references."""
import shutil
from docx import Document
from docx.shared import Pt
from docx.oxml.ns import qn
from docx.enum.text import WD_ALIGN_PARAGRAPH

SRC = r'D:\Desktop\计科2303班_234030312_蔡道涵_毕业设计开题.docx'
DST = r'D:\Documents\New project 2-微信小程序-今天吃食\output\计科2303班_234030312_蔡道涵_毕业设计开题.docx'

shutil.copyfile(SRC, DST)
d = Document(DST)

FS = '仿宋'
SIZE = Pt(14)


def style_run(r, bold=False):
    r.font.name = FS
    r._element.rPr.rFonts.set(qn('w:eastAsia'), FS)
    r.font.size = SIZE
    r.bold = bold


def clear_after_title(cell):
    for p in cell.paragraphs[1:]:
        p._element.getparent().remove(p._element)


def add_para(cell, text, bold=False, indent=True, center=False):
    p = cell.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER if center else WD_ALIGN_PARAGRAPH.LEFT
    p.paragraph_format.line_spacing = 1.5
    if indent and not center:
        p.paragraph_format.first_line_indent = Pt(28)
    r = p.add_run(text)
    style_run(r, bold=bold)
    return p


cell_proc = d.tables[2].rows[0].cells[0]
clear_after_title(cell_proc)

add_para(cell_proc, '课题名称：基于微信小程序的个性化饮食决策推荐系统设计与实现——"今天吃什么"', bold=True)
add_para(cell_proc, '学生：计科2303班  蔡道涵    学号：234030312', indent=False)
add_para(cell_proc, '')

# 一、选题背景与意义
add_para(cell_proc, '一、选题背景与意义', bold=True, indent=False)
add_para(cell_proc, '"中午吃什么""晚上吃什么"是当代城市上班族和大学生每天都要面对的高频问题。外卖和美食选择虽然很多，但真到了饭点，不少人还是会对着手机翻很久拿不定主意。现有的美食类 App 大多功能很重，要登录、要联网，主要用来查菜谱、看点评或点外卖，很少有一款工具是纯粹"帮你快速做个决定"的。')
add_para(cell_proc, '微信小程序不需要下载安装、点开即用，很适合做这种轻量工具。本课题做的就是一个本地运行的"今天吃什么"决策小程序：用户设好口味、荤素、餐次、几个人吃等条件，程序就从本地菜库里随机给出一个选项，用户可以收藏、点"不想吃"，也可以确认吃并记入记录，后续还能看到自己这一周、一个月吃了什么、花了多少钱。所有数据都存在手机本地，不上传服务器，既快又不用担心里程碑数据泄露。')
add_para(cell_proc, '这个题目的意义在于：一方面能切实解决日常"选择困难"的小麻烦，另一方面通过这个小程序完整走一遍前端页面、本地数据存储、推荐逻辑和统计分析的开发流程，锻炼微信小程序原生开发的工程能力。')

# 二、国内外研究现状（不点名具体论文，只做领域概括）
add_para(cell_proc, '二、国内外研究现状', bold=True, indent=False)
add_para(cell_proc, '在食物和餐饮推荐方向，国内外已经有不少研究和应用。国外起步较早，相关研究普遍认为，食物推荐不能只看用户长期喜欢吃什么，还要结合当下是早中晚餐、有几个人、想吃什么口味等上下文条件；在手机端也出现过面向普通用户和老年群体的食谱/餐食推荐应用，强调根据用户反馈不断调整推荐结果。在推荐算法方面，常见做法包括协同过滤、基于内容的推荐，以及根据用户点击行为在线调整推荐结果的方法，并且都注意到"用户最近常吃的东西不应该再重复推"这一规律。')
add_para(cell_proc, '国内随着微信小程序生态的成熟，也出现了一些基于小程序的美食、点餐、食堂推荐类应用。这些应用大多配合后端服务器，根据用户历史浏览和点餐记录来推荐菜品，有的还结合菜品拍照识别做健康记录和卡路里统计。整体上，这类系统在用户量较大、有后端支持的场景下效果较好。')
add_para(cell_proc, '结合现有情况可以看出几个不足：第一，多数系统都要后端服务器和用户账号，使用门槛偏高；第二，推荐算法通常需要较多用户历史数据才能工作，一个新用户刚打开时几乎没有个性化能力；第三，现有应用主要是"给你列一串菜"，而没有真正解决"帮你拍板"的问题，缺少"最近吃过的别再推""点一次不想吃就往后放一放""用一个随机抽签的动画把结果定下来"这类辅助决策的设计；第四，饮食和偏好数据大多存在服务器上，对个人隐私的考虑相对较少。')
add_para(cell_proc, '本课题就是针对这些不足，在不连后端、只在本地运行的条件下，用"条件筛选 + 近期去重 + 按收藏和不喜欢加权随机"的简单思路，做一个面向个人日常三餐决策的轻量小程序。')

# 三、研究内容
add_para(cell_proc, '三、研究内容', bold=True, indent=False)
add_para(cell_proc, '本课题以"今天吃什么"微信小程序为载体，主要完成以下内容：')
add_para(cell_proc, '1. 食物库与菜品属性。建立本地菜品数据，每条记录包含名称、分类（中餐、西餐、面食、火锅、甜品、饮料）、图标和简单介绍，并补充辣度、荤素、适合什么餐次、适合几个人吃等属性；对录入不全的菜品，根据菜名关键词自动推断辣度和荤素。', indent=False)
add_para(cell_proc, '2. 条件筛选。按分类、最大辣度、荤素、餐次、同行人数五个条件同时筛选，从全部菜品中得到当前可选的候选集。', indent=False)
add_para(cell_proc, '3. 加权随机推荐（核心）。先把最近 N 天已经吃过的菜从候选里去掉（可以设置天数）；再根据用户是否收藏、点过几次"不想吃"来给每道菜算一个权重，收藏过的更容易被抽中，点过"不想吃"的按次数往后放；最后按权重随机抽一个，同时保证重抽时不跟上一次结果重复。', indent=False)
add_para(cell_proc, '4. 决策动画与反馈。做一个 3 秒倒计时加老虎机式滚动动画把结果抽出来；结果出来后可以收藏、点"不想吃"（自动重抽）、确认吃，所有反馈都存到本地，影响以后的推荐。', indent=False)
add_para(cell_proc, '5. 饮食记录与统计。记录每次"确认吃"的菜品，支持填花费；按周、月、年统计吃了多少次、花了多少钱、连续打卡几天、最近最常吃哪一类。', indent=False)
add_para(cell_proc, '6. 本地存储与自定义。用微信小程序本地存储接口保存设置、收藏、不喜欢次数、历史记录；支持用户自己加菜品、屏蔽不喜欢的内置菜品。', indent=False)
add_para(cell_proc, '7. 四个页面实现。用微信小程序原生开发推荐、菜单、记录、设置四个 Tab 页面。', indent=False)

# 四、研究方法与技术路线
add_para(cell_proc, '四、研究方法与技术路线', bold=True, indent=False)
add_para(cell_proc, '研究方法上，首先通过查阅微信小程序官方开发文档和相关资料，了解小程序的页面结构、组件和本地存储接口；然后采用原型迭代的方式开发，先把"筛选 + 随机抽一个 + 记下来"的最小版本做出来，再逐步加上收藏/不喜欢反馈、动画、统计等功能；最后通过自己反复使用和边界情况测试（条件筛得太窄、连续点不想吃、跨天跨周统计等）检查有没有问题。')
add_para(cell_proc, '技术选型：前端使用微信小程序原生开发（WXML、WXSS、JavaScript），本地数据用 wx.Storage 存储，不使用后端服务器和网络请求；推荐逻辑就是"条件筛选—近期去重—加权随机"，动画用定时器实现。')
add_para(cell_proc, '技术路线按"需求分析 → 设计 → 编码 → 测试修改"进行：先想清楚用户打开后怎么一步步操作；再设计菜品数据结构、本地存储的键和推荐流程；编码时先写好存储、推荐、统计这几个工具模块，再做四个页面；最后把"推荐—反馈—记录—统计"整条链路跑通并修复问题。')
add_para(cell_proc, '整体流程是：读取本地设置和菜品库 → 按当前条件筛选 → 去掉最近吃过的 → 按收藏和不喜欢次数算权重 → 加权随机抽一个 → 用动画展示 → 用户反馈写回本地，影响下一次推荐。')

# 五、参考文献（只保留真用得到的，其余留占位）
add_para(cell_proc, '五、参考文献', bold=True, indent=False)
refs = [
    '[1] 腾讯公司. 微信小程序官方开发文档[EB/OL]. https://developers.weixin.qq.com/miniprogram/dev/framework/.',
    '[2] 刘勇, 李永杰. 基于协同过滤算法的微信小程序智能助手[J]. 计算机系统应用, 2019.',
    '[3] 宋丹丹. 基于微信小程序的美食点餐推荐系统的设计与实现[J]. 信息通信.',
    '[4] 陈沁仪, 冲蕾, 于泽昊, 等. 基于深度学习与百度AI的菜谱推荐与健康分析微信小程序设计[J]. 智能计算机与应用.',
    '[5] 任捷, 贾昀峰, 李萌, 等. 智能高校健康食堂系统应用设计与实现[J]. 科技创新与应用.',
    '[6] 杨凯利, 杨武峰, 卢玉. 基于AI和用户画像的微信小程序零工平台推荐系统设计与实现[J]. 电脑知识与技术.',
]
for r in refs:
    add_para(cell_proc, r, indent=False)

# 实验总结
cell_sum = d.tables[3].rows[0].cells[0]
clear_after_title(cell_sum)
add_para(cell_sum, '本次实验完成了"今天吃什么"微信小程序的任务书与开题报告撰写，理清了选题背景、要做的功能、用什么技术以及开发步骤。')
add_para(cell_sum, '过程中主要的问题是：一开始把题目想得太大，想写成"智能推荐系统"，后来结合自己实际做的东西，把范围收回到"本地、帮个人快速做决定"这个点上；参考文献部分也经过了删减，只保留自己真正参考过的资料，没有去堆砌没读过的论文。')
add_para(cell_sum, '通过这次实验，我熟悉了开题报告的写作结构，也意识到一个小工具背后同样需要把数据结构、推荐流程和用户反馈想清楚。后续会把参考文献补充成自己真正看过的资料，再按老师要求调整格式。')

d.save(DST)
print('OK ->', DST)

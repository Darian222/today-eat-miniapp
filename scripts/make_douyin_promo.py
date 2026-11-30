from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "promo" / "douyin"
OUT_DIR.mkdir(parents=True, exist_ok=True)

SCREENSHOTS = [
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-7f36611d-5453-4705-bd61-3e974d240d43.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-5620640a-8469-4e05-a8d2-b30e34c88e4f.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-b5df8440-588c-40fd-9196-914c76638472.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-6b543b21-d0f9-4505-b111-6f995960c08f.png"),
]

W, H = 1080, 1440
ORANGE = (255, 98, 55, 255)
ORANGE_DARK = (231, 78, 38, 255)
PEACH = (255, 247, 243, 255)
DARK = (42, 39, 37, 255)
MUTED = (122, 113, 108, 255)
WHITE = (255, 255, 255, 255)


def font(size, bold=False):
    candidates = [
        r"C:\Windows\Fonts\msyhbd.ttc" if bold else r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ]
    for candidate in candidates:
        path = Path(candidate)
        if path.exists():
            return ImageFont.truetype(str(path), size)
    return ImageFont.load_default()


def rounded(draw, box, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def wrap(draw, xy, text, fnt, fill, max_width, gap=10):
    x, y = xy
    line = ""
    for ch in text:
        probe = line + ch
        if draw.textlength(probe, font=fnt) <= max_width or not line:
            line = probe
        else:
            draw.text((x, y), line, font=fnt, fill=fill)
            y += fnt.size + gap
            line = ch
    if line:
        draw.text((x, y), line, font=fnt, fill=fill)
    return y + fnt.size + gap


def base():
    img = Image.new("RGBA", (W, H), PEACH)
    draw = ImageDraw.Draw(img)
    for y in range(H):
        t = y / H
        draw.line((0, y, W, y), fill=(255, int(241 + t * 12), int(235 + t * 12), 255))
    draw.rounded_rectangle((-280, -260, 760, 520), radius=360, fill=ORANGE)
    draw.rounded_rectangle((720, 70, 1320, 620), radius=280, fill=(255, 132, 86, 72))
    draw.rounded_rectangle((-220, 1110, 520, 1570), radius=300, fill=(255, 98, 55, 42))
    return img


def screenshot(path, target_w, crop=None):
    img = Image.open(path).convert("RGBA")
    if crop:
        img = img.crop(crop)
    ratio = target_w / img.width
    img = img.resize((target_w, round(img.height * ratio)), Image.Resampling.LANCZOS)
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, img.width, img.height), radius=32, fill=255)
    img.putalpha(mask)
    return img


def paste_card(bg, img, xy, alpha=34):
    x, y = xy
    shadow = Image.new("RGBA", img.size, (210, 88, 48, alpha))
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, img.width, img.height), radius=32, fill=255)
    shadow.putalpha(mask.filter(ImageFilter.GaussianBlur(24)))
    bg.alpha_composite(shadow, (x, y + 16))
    bg.alpha_composite(img, xy)


def cta(draw, text):
    rounded(draw, (86, 1318, 994, 1392), 37, (255, 128, 82, 255))
    draw.text((540, 1355), text, font=font(34, True), fill=WHITE, anchor="mm")


def make_cover():
    img = base()
    d = ImageDraw.Draw(img)
    d.text((76, 94), "每天最难的事", font=font(70, True), fill=WHITE)
    d.text((76, 188), "不是吃饭，是决定吃什么", font=font(48, True), fill=WHITE)
    wrap(d, (78, 268), "把口味、人数、最近吃过什么都交给小程序，下一餐直接给答案。", font(30), (255, 239, 232, 255), 760)
    d.text((88, 438), "今天吃食", font=font(82, True), fill=DARK)
    d.text((92, 536), "选择困难时，点一下", font=font(40, True), fill=ORANGE_DARK)
    shot = screenshot(SCREENSHOTS[0], 420, crop=(0, 0, 483, 900))
    paste_card(img, shot, (565, 430), 28)
    rounded(d, (82, 1120, 490, 1192), 36, WHITE)
    d.text((286, 1156), "真实使用截图", font=font(34, True), fill=ORANGE, anchor="mm")
    rounded(d, (520, 1120, 862, 1192), 36, WHITE)
    d.text((691, 1156), "微信小程序", font=font(34, True), fill=ORANGE, anchor="mm")
    cta(d, "今天吃什么，打开就知道")
    return img


def make_recommend():
    img = base()
    d = ImageDraw.Draw(img)
    d.text((76, 86), "01", font=font(42, True), fill=WHITE)
    d.text((76, 146), "按条件筛，推荐更合适", font=font(58, True), fill=WHITE)
    wrap(d, (78, 232), "中餐、西餐、面食、火锅；辣度、荤素、人数、时段都能选。", font(31), (255, 239, 232, 255), 790)
    shot = screenshot(SCREENSHOTS[0], 548, crop=(0, 68, 483, 888))
    paste_card(img, shot, (76, 360), 26)
    rounded(d, (664, 506, 1004, 818), 34, (255, 255, 255, 246))
    d.text((700, 554), "不用反复纠结", font=font(38, True), fill=DARK)
    wrap(d, (700, 620), "先把选择范围缩小，再让小程序替你做最后决定。", font(28), MUTED, 250)
    cta(d, "下一餐不用猜")
    return img


def make_menu_record():
    img = base()
    d = ImageDraw.Draw(img)
    d.text((76, 86), "02", font=font(42, True), fill=WHITE)
    d.text((76, 146), "菜单和记录，都能管起来", font=font(58, True), fill=WHITE)
    wrap(d, (78, 232), "常吃菜可以维护，吃过什么、花了多少也能顺手记录。", font(31), (255, 239, 232, 255), 790)
    menu = screenshot(SCREENSHOTS[1], 420, crop=(0, 66, 487, 800))
    record = screenshot(SCREENSHOTS[2], 420, crop=(0, 50, 481, 860))
    paste_card(img, menu, (86, 382), 24)
    paste_card(img, record, (574, 382), 24)
    rounded(d, (112, 1118, 968, 1228), 32, (255, 255, 255, 246))
    d.text((150, 1146), "适合：自己做饭、点外卖、家庭吃饭、日常记账", font=font(30, True), fill=DARK)
    d.text((150, 1188), "不用复杂操作，只保留每天会用到的功能。", font=font(27), fill=MUTED)
    cta(d, "吃过什么也有记录")
    return img


def make_settings():
    img = base()
    d = ImageDraw.Draw(img)
    d.text((76, 86), "03", font=font(42, True), fill=WHITE)
    d.text((76, 146), "推荐逻辑可以自己调", font=font(58, True), fill=WHITE)
    wrap(d, (78, 232), "近期不重复、学习反馈权重、默认人数和默认时段，都能按自己的习惯设置。", font(31), (255, 239, 232, 255), 820)
    settings = screenshot(SCREENSHOTS[3], 452, crop=(0, 56, 484, 918))
    paste_card(img, settings, (112, 358), 26)
    rounded(d, (620, 500, 978, 810), 34, (255, 255, 255, 246))
    d.text((656, 550), "越用越顺手", font=font(40, True), fill=DARK)
    wrap(d, (656, 620), "不想近期重复，就让它避开；有偏好的菜，也可以提高权重。", font(28), MUTED, 260)
    cta(d, "把选择交给今天吃食")
    return img


def write_caption():
    caption = """抖音图文标题：
每天不知道吃什么？这个小程序直接帮你决定

正文文案：
选择困难真的太常见了。
想点外卖、想做饭、想和家人一起吃，但每次都卡在“吃什么”。

我做了一个微信小程序：今天吃食。
可以按分类、辣度、荤素、用餐时段、人数筛选；
也能维护自己的常吃菜单；
吃过什么、消费多少也能顺手记录。

适合：
一个人吃饭不知道点什么
情侣/家庭每天讨论吃什么
想记录饮食和消费
想避开最近重复吃过的菜

下一餐吃什么，打开就有答案。

话题：
#今天吃什么 #选择困难症 #微信小程序 #吃饭日常 #实用工具 #菜单管理 #生活小工具
"""
    path = OUT_DIR / "douyin-copy.txt"
    path.write_text(caption, encoding="utf-8")
    return path


def build():
    pages = [
        ("01-cover.png", make_cover()),
        ("02-recommend.png", make_recommend()),
        ("03-menu-record.png", make_menu_record()),
        ("04-settings.png", make_settings()),
    ]
    for name, image in pages:
        image.convert("RGB").save(OUT_DIR / name, quality=96)
    copy_path = write_caption()
    print(OUT_DIR)
    print(copy_path)


if __name__ == "__main__":
    build()

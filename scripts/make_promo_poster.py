from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "promo"
OUT_DIR.mkdir(exist_ok=True)

SCREENSHOTS = [
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-7f36611d-5453-4705-bd61-3e974d240d43.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-5620640a-8469-4e05-a8d2-b30e34c88e4f.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-b5df8440-588c-40fd-9196-914c76638472.png"),
    Path(r"C:\Users\14491\AppData\Local\Temp\codex-clipboard-6b543b21-d0f9-4505-b111-6f995960c08f.png"),
]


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


def rounded_rect(draw, box, radius, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def fit_image(path, target_w, crop_h=None):
    img = Image.open(path).convert("RGBA")
    ratio = target_w / img.width
    img = img.resize((target_w, round(img.height * ratio)), Image.Resampling.LANCZOS)
    if crop_h and img.height > crop_h:
        img = img.crop((0, 0, img.width, crop_h))
    mask = Image.new("L", img.size, 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, img.width, img.height), radius=28, fill=255)
    img.putalpha(mask)
    return img


def paste_shadowed(base, img, xy, radius=28, blur=22, alpha=30, offset=(0, 14)):
    x, y = xy
    shadow = Image.new("RGBA", img.size, (210, 88, 48, alpha))
    mask = Image.new("L", img.size, 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle((0, 0, img.width, img.height), radius=radius, fill=255)
    shadow.putalpha(mask.filter(ImageFilter.GaussianBlur(blur)))
    base.alpha_composite(shadow, (x + offset[0], y + offset[1]))
    base.alpha_composite(img, xy)


def draw_wrapped(draw, xy, text, fnt, fill, max_width, line_gap=8):
    x, y = xy
    line = ""
    for ch in text:
        probe = line + ch
        if draw.textlength(probe, font=fnt) <= max_width or not line:
            line = probe
        else:
            draw.text((x, y), line, font=fnt, fill=fill)
            y += fnt.size + line_gap
            line = ch
    if line:
        draw.text((x, y), line, font=fnt, fill=fill)
        y += fnt.size + line_gap
    return y


def tag(draw, xy, text, fill, text_fill):
    f = font(27, True)
    pad_x, pad_y = 20, 8
    box = draw.textbbox((0, 0), text, font=f)
    w = box[2] - box[0] + pad_x * 2
    h = box[3] - box[1] + pad_y * 2
    x, y = xy
    rounded_rect(draw, (x, y, x + w, y + h), h // 2, fill)
    draw.text((x + w / 2, y + h / 2 - 1), text, font=f, fill=text_fill, anchor="mm")
    return w


def feature_card(draw, x, y, title, desc, icon_text, accent):
    rounded_rect(draw, (x, y, x + 280, y + 250), 28, (255, 248, 244, 255), (255, 221, 207, 255), 2)
    draw.ellipse((x + 28, y + 28, x + 84, y + 84), fill=(255, 230, 218, 255))
    draw.text((x + 56, y + 56), icon_text, font=font(26, True), fill=accent, anchor="mm")
    draw.text((x + 28, y + 108), title, font=font(34, True), fill=(42, 40, 38, 255))
    draw_wrapped(draw, (x + 28, y + 158), desc, font(24), (122, 113, 108, 255), 220, 7)


def build():
    W, H = 1080, 1920
    bg = Image.new("RGBA", (W, H), (255, 249, 246, 255))
    draw = ImageDraw.Draw(bg)

    for y in range(H):
        t = y / H
        draw.line((0, y, W, y), fill=(255, int(241 + 11 * t), int(235 + 13 * t), 255))

    orange = (255, 99, 55, 255)
    orange_soft = (255, 128, 82, 255)
    dark = (43, 40, 38, 255)
    muted = (123, 114, 109, 255)
    white = (255, 255, 255, 255)

    draw.rounded_rectangle((-210, -210, 760, 560), radius=320, fill=orange)
    draw.rounded_rectangle((690, 108, 1280, 640), radius=260, fill=(255, 128, 82, 72))
    draw.rounded_rectangle((-220, 1320, 520, 2050), radius=320, fill=(255, 99, 55, 44))

    draw.text((72, 88), "今天吃食", font=font(78, True), fill=white)
    draw.text((74, 186), "选择困难时，给你一个答案", font=font(42, True), fill=white)
    draw_wrapped(
        draw,
        (76, 258),
        "按口味、人数和最近记录推荐吃什么；还能维护菜单、记录消费、调整推荐逻辑。",
        font(29),
        (255, 238, 232, 255),
        700,
        10,
    )
    x = 76
    x += tag(draw, (x, 352), "真实使用截图", white, orange) + 14
    tag(draw, (x, 352), "微信小程序", white, orange)

    main = fit_image(SCREENSHOTS[0], 392, 785)
    menu = fit_image(SCREENSHOTS[1], 318, 318)
    record = fit_image(SCREENSHOTS[2], 318, 370)
    settings = fit_image(SCREENSHOTS[3], 252, 282)

    paste_shadowed(bg, main, (76, 438), radius=30, blur=24, alpha=28)
    paste_shadowed(bg, menu, (596, 426), radius=28, blur=22, alpha=22)
    paste_shadowed(bg, record, (596, 766), radius=28, blur=22, alpha=20)
    paste_shadowed(bg, settings, (744, 1056), radius=26, blur=18, alpha=18)

    panel = Image.new("RGBA", (936, 558), (255, 255, 255, 255))
    pd = ImageDraw.Draw(panel)
    rounded_rect(pd, (0, 0, 936, 558), 36, (255, 255, 255, 255))
    pd.text((48, 42), "一个专门解决今天吃什么的小工具", font=font(44, True), fill=dark)
    draw_wrapped(
        pd,
        (50, 108),
        "少一点纠结，多一点确定。打开推荐页选条件，点一下就能得到适合当前场景的用餐建议。",
        font(28),
        muted,
        820,
        8,
    )
    feature_card(pd, 48, 244, "智能推荐", "分类、辣度、荤素、时段和人数都能筛。", "荐", orange)
    feature_card(pd, 328, 244, "我的菜单", "常吃菜可维护，备注、收藏和自定义都保留。", "菜", orange)
    feature_card(pd, 608, 244, "饮食记录", "确认吃过才记录，消费和次数一眼看清。", "记", orange)
    bg.alpha_composite(panel, (72, 1210))

    rounded_rect(draw, (72, 1810, 1008, 1884), 37, orange_soft)
    draw.text((540, 1847), "下一餐吃什么，打开就有答案", font=font(34, True), fill=white, anchor="mm")

    out = OUT_DIR / "today-food-promo-poster.png"
    bg.convert("RGB").save(out, quality=96)
    print(out)


if __name__ == "__main__":
    build()

# -*- coding: utf-8 -*-
"""生成扩展图标：深色圆角块 + 橙色声波。"""
from PIL import Image, ImageDraw

OUT = r"G:\ChromeExtensions\GeminiIrodori\icons"
DARK = (26, 27, 32)
ACCENT = (255, 138, 61)
LIGHT = (255, 214, 180)


def rounded(size, radius_ratio=0.24):
    s = size * 4
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = int(s * radius_ratio)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=DARK)
    return img, d, s


def bars(d, s, ratios, color, w_ratio=0.072, gap_ratio=0.055):
    """在中间画一组竖条声波。ratios: 每条的高度比例。"""
    n = len(ratios)
    gap = s * gap_ratio
    total = n * (s * w_ratio) + (n - 1) * gap
    x = (s - total) / 2
    cy = s / 2
    for h in ratios:
        hh = s * h
        d.rounded_rectangle(
            [x, cy - hh / 2, x + s * w_ratio, cy + hh / 2],
            radius=s * w_ratio / 2,
            fill=color,
        )
        x += s * w_ratio + gap


def make(size, path, ratios, color=ACCENT):
    img, d, s = rounded(size)
    bars(d, s, ratios, color)
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path, "PNG")
    print("wrote", path)


if __name__ == "__main__":
    patterns = {
        16: [0.30, 0.56, 0.30],
        48: [0.26, 0.52, 0.82, 0.52, 0.26],
        128: [0.26, 0.52, 0.82, 0.52, 0.26],
    }
    for size, ratios in patterns.items():
        make(size, rf"{OUT}\icon{size}.png", ratios)

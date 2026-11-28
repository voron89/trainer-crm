#!/usr/bin/env python3
"""
appstore/make_screenshots.py

Превращает сырые скриншоты с устройства в файлы точного размера,
который принимает App Store Connect. Ручной ресайз в редакторе почти
всегда даёт ±1 пиксель и загрузку отклоняют.

Как пользоваться:
  1. Снимите экраны на реальном устройстве или в симуляторе:
     Главная, Клиенты, Карточка клиента, Расписание, Оплаты, Статистика.
  2. Положите PNG в appstore/raw/ и назовите по порядку показа:
     01-dashboard.png, 02-clients.png, ...
  3. python3 appstore/make_screenshots.py
  4. Готовое — в appstore/out/6.9/ и appstore/out/6.5/

Подписи задаются в CAPTIONS: ключ — начало имени файла.
Строка без подписи выводится без плашки.

Требуется Pillow: pip install pillow
"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).parent
RAW = ROOT / "raw"
OUT = ROOT / "out"

# Размеры, которые App Store Connect принимает по состоянию на 2026 год.
# 6.9" обязателен; 6.5" нужен, если поддерживаете старые устройства.
# Apple периодически меняет требования — сверьтесь перед загрузкой.
TARGETS = {
    "6.9": (1320, 2868),
    "6.5": (1242, 2688),
}

BG = (13, 13, 13)          # --bg-primary
ACCENT = (232, 74, 26)     # --accent
TEXT = (255, 255, 255)

CAPTIONS = {
    "01": "Все клиенты и их прогресс на одном экране",
    "02": "Программы тренировок — импорт текстом за секунды",
    "03": "Расписание с напоминаниями клиентам",
    "04": "Абонементы и оплаты без таблиц в блокноте",
    "05": "Статистика по объёму и посещаемости",
    "06": "Клиент видит свой план в личном кабинете",
}

CAPTION_BAND = 0.19  # доля высоты под подпись сверху


def load_font(size):
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/Library/Fonts/Arial Bold.ttf",
    ):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def wrap(draw, text, font, max_width):
    words, lines, current = text.split(), [], ""
    for w in words:
        trial = f"{current} {w}".strip()
        if draw.textlength(trial, font=font) <= max_width:
            current = trial
        else:
            if current:
                lines.append(current)
            current = w
    if current:
        lines.append(current)
    return lines


def compose(src: Path, size, caption):
    tw, th = size
    canvas = Image.new("RGB", (tw, th), BG)
    draw = ImageDraw.Draw(canvas)

    band = int(th * CAPTION_BAND) if caption else int(th * 0.04)

    shot = Image.open(src).convert("RGB")
    # Вписываем скриншот под полосу с подписью, сохраняя пропорции
    avail_h = th - band - int(th * 0.04)
    avail_w = int(tw * 0.86)
    ratio = min(avail_w / shot.width, avail_h / shot.height)
    shot = shot.resize((round(shot.width * ratio), round(shot.height * ratio)), Image.LANCZOS)

    canvas.paste(shot, ((tw - shot.width) // 2, band))

    if caption:
        font = load_font(int(tw * 0.052))
        lines = wrap(draw, caption, font, int(tw * 0.84))
        line_h = int(font.size * 1.32)
        total = line_h * len(lines)
        y = (band - total) // 2

        for line in lines:
            w = draw.textlength(line, font=font)
            draw.text(((tw - w) / 2, y), line, font=font, fill=TEXT)
            y += line_h

        # Тонкая акцентная черта под подписью
        bar_w = int(tw * 0.09)
        draw.rounded_rectangle(
            [(tw - bar_w) // 2, band - int(th * 0.028), (tw + bar_w) // 2, band - int(th * 0.0245)],
            radius=6, fill=ACCENT,
        )

    return canvas


def main():
    if not RAW.exists() or not any(RAW.glob("*.png")):
        print(f"Положите PNG-скриншоты в {RAW} и запустите снова.")
        RAW.mkdir(parents=True, exist_ok=True)
        return

    files = sorted(RAW.glob("*.png"))
    for label, size in TARGETS.items():
        dest = OUT / label
        dest.mkdir(parents=True, exist_ok=True)
        for f in files:
            caption = CAPTIONS.get(f.stem.split("-")[0], "")
            compose(f, size, caption).save(dest / f.name, "PNG", optimize=True)
            print(f"{label}  {f.name}  {size[0]}x{size[1]}")

    print(f"\nГотово. Загружайте содержимое {OUT} в App Store Connect.")
    print("Apple требует минимум 3 скриншота на размер, максимум 10.")


if __name__ == "__main__":
    main()

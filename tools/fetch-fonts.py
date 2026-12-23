"""Tai font Nunito (tu Google Fonts) ve ui/public/fonts va sinh ui/src/styles/fonts.css.

Chi lay cac subset can cho tieng Viet + tieng Anh: latin, latin-ext, vietnamese.
Chay: python tools/fetch-fonts.py
"""

import os
import re
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_DIR = os.path.join(ROOT, "ui", "public", "fonts")
CSS_PATH = os.path.join(ROOT, "ui", "src", "styles", "fonts.css")

FAMILY = "Nunito"
WEIGHTS = [400, 600, 700, 800]
SUBSETS = {"latin", "latin-ext", "vietnamese"}

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def fetch(url, binary=False):
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=30) as response:
        data = response.read()
    return data if binary else data.decode("utf-8")


def main():
    os.makedirs(FONT_DIR, exist_ok=True)
    url = (
        "https://fonts.googleapis.com/css2?family="
        + FAMILY.replace(" ", "+")
        + ":wght@"
        + ";".join(str(w) for w in WEIGHTS)
        + "&display=swap"
    )
    css = fetch(url)

    blocks = re.findall(
        r"/\*\s*([a-z-]+)\s*\*/\s*@font-face\s*\{(.*?)\}",
        css,
        flags=re.S,
    )

    rules = []
    for subset, body in blocks:
        if subset not in SUBSETS:
            continue
        weight = re.search(r"font-weight:\s*(\d+)", body).group(1)
        src = re.search(r"url\((https://[^)]+)\)", body).group(1)
        unicode_range = re.search(r"unicode-range:\s*([^;]+);", body).group(1).strip()

        filename = f"{FAMILY.lower().replace(' ', '-')}-{weight}-{subset}.woff2"
        target = os.path.join(FONT_DIR, filename)
        if not os.path.exists(target):
            with open(target, "wb") as handle:
                handle.write(fetch(src, binary=True))
            print("tai", filename, os.path.getsize(target) // 1024, "KB")

        rules.append(
            "@font-face {\n"
            f"  font-family: '{FAMILY}';\n"
            "  font-style: normal;\n"
            f"  font-weight: {weight};\n"
            "  font-display: swap;\n"
            f"  src: url('/fonts/{filename}') format('woff2');\n"
            f"  unicode-range: {unicode_range};\n"
            "}\n"
        )

    header = (
        "/* Font Nunito tu Google Fonts (giay phep OFL), tai san trong du an\n"
        "   de chay duoc ca khi may khong co internet. */\n\n"
    )
    with open(CSS_PATH, "w", encoding="utf-8") as handle:
        handle.write(header + "\n".join(rules))
    print("xong:", len(rules), "font-face")


if __name__ == "__main__":
    main()

"""PNGs of some pages of a PDF, for a person to compare by eye.

Usage:  python3 render_pages.py FILE.pdf 1,2,9 OUT_PREFIX     (writes OUT_PREFIX-p1.png ...)
Requires: pdfplumber (its pypdfium2 renderer).
"""

import os
import sys

import pdfplumber


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    src, pages, prefix = sys.argv[1], [int(p) for p in sys.argv[2].split(",")], sys.argv[3]
    os.makedirs(os.path.dirname(os.path.abspath(prefix)), exist_ok=True)
    with pdfplumber.open(src) as pdf:
        for n in pages:
            if 1 <= n <= len(pdf.pages):
                pdf.pages[n - 1].to_image(resolution=110).save(f"{prefix}-p{n}.png")


if __name__ == "__main__":
    main()

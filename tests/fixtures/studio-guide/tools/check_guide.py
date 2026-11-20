#!/usr/bin/env python3
"""Check the Bifrost Studio user guide PDF built by build_guide.py.

Usage:  python3 check_guide.py GUIDE.pdf
Requires: pdfplumber.

Checks the page number in the footer of every page after the cover, the cover contents against
the pages where each part opens, the chapter and appendix sequence, every paragraph numbering
series (P-, I-, 1-, A-), cross-references to paragraphs, chapters, appendixes, and figures, title
bands or opening headers stranded at a page bottom, and prohibited wording (including other editors'
product names). Exits non-zero and lists each failure when any check fails.
"""

import re
import sys

import pdfplumber

LEGACY = [r"\b25\s?ID\b", r"\b25th\b", r"\b25\s?AD\b", r"\b96th\b", r"Infantry Division",
          r"Armored Division", r"Reference doctrine is retained", r"\bTODO\b", r"\bTBD\b",
          r"\{Unclassified\}", r"\[Unclassified\]", r"Task Force Halberd", r"\bTFH\b",
          r"Distribution:", r"not an official Department of the Army publication"]
NAMED = [r"Da[V]inci", r"\bR[e]solve\b"]   # another editor's name; matched with case, so the verb "resolve" is allowed
LEFT = 69.4                     # left edge of the text block
FOOTER_TOP = 750                # the footer sits below this line
LINE_PITCH = 14.2               # body leading; a larger gap above a line starts a paragraph
HEADER_SIZE = 30                # opening headers of chapters and appendixes are larger than this
AMBER = (0.851, 0.537, 0.169)   # the amber edge of every title band
EXTERNAL = re.compile(r"\b(ATP|TC|FM|ADP|AR|GTA)\s?\d")   # citation of outside doctrine


def lines(page):
    """Return (text, x0, top, size) for each text line on the page, top to bottom.

    Characters whose tops are within 1 pt share a line: the monospaced page numbers sit a
    fraction of a point off the sans-serif text beside them.
    """
    rows = []
    for c in sorted(page.chars, key=lambda c: c["top"]):
        if rows and c["top"] - rows[-1][0] <= 1.0:
            rows[-1][1].append(c)
        else:
            rows.append((c["top"], [c]))
    out = []
    for top, row in rows:
        chars = sorted(row, key=lambda c: c["x0"])
        text, prev = "", None
        for c in chars:
            if prev is not None and c["x0"] - prev > 1.5:
                text += " "
            text += c["text"]
            prev = c["x1"]
        out.append((text.strip(), chars[0]["x0"], top, round(chars[0]["size"], 1)))
    return out


def is_amber(fill):
    return isinstance(fill, (tuple, list)) and len(fill) == 3 and all(abs(a - b) < 0.02 for a, b in zip(fill, AMBER))


def check(path):
    errors = []
    pdf = pdfplumber.open(path)
    pages = [lines(p) for p in pdf.pages]

    for n, (page, raw) in enumerate(zip(pages, pdf.pages), 1):
        if n > 1:
            footer = [t for t, _, top, _ in page if top >= FOOTER_TOP]
            if not any(t == str(n) or t.endswith(" " + str(n)) for t in footer):
                errors.append(f"page {n}: page number wrong or missing: {footer!r}")
        full = " ".join(t for t, *_ in page)
        for pattern in LEGACY:
            for m in re.finditer(pattern, full, re.I):
                errors.append(f"page {n}: prohibited wording {m.group(0)!r}")
        for pattern in NAMED:
            for m in re.finditer(pattern, full):
                errors.append(f"page {n}: prohibited wording {m.group(0)!r}")
        # Nothing but the footer may follow a title band or an opening header.
        body = [line for line in page if 85 < line[2] < FOOTER_TOP]
        if body and n < len(pages):
            last_top = body[-1][2]
            for r in raw.rects:
                if is_amber(r.get("non_stroking_color")) and r["width"] <= 4 and r["height"] >= 18 \
                        and r["top"] >= last_top - 25:
                    errors.append(f"page {n}: title band at page bottom: {body[-1][0]!r}")
            text, _, _, size = body[-1]
            if size >= HEADER_SIZE:
                errors.append(f"page {n}: opening header at page bottom: {text!r}")

    # Contents on the cover: rows between "CONTENT" and "STATUS", each [number] title page.
    cover = [t for t, *_ in pages[0]]
    contents = []
    if "CONTENT" in cover:
        for t in cover[cover.index("CONTENT") + 1:]:
            if t == "STATUS":
                break
            if m := re.fullmatch(r"(?:(\d{2}|[A-Z]) )?(.+?) (\d+)", t):
                contents.append((m.group(1) or "", m.group(2), int(m.group(3))))

    parts, series, refs = [], {}, []
    for n, page in enumerate(pages, 1):
        prev_top = 0
        for t, x0, top, size in page:
            if n > 1 and size >= 19.5 and t.upper() in ("PREFACE", "INTRODUCTION"):
                parts.append((t.title(), n))
            elif n > 1 and size >= HEADER_SIZE:
                parts.append((t, n))
            elif abs(x0 - LEFT) < 1 and top - prev_top > LINE_PITCH + 0.5 \
                    and (m := re.match(r"([PI]|\d+|[A-Z])-(\d+)\. ", t)):
                series.setdefault(m.group(1), []).append(int(m.group(2)))
            prev_top = top
        text = re.sub(r"\s+", " ", " ".join(t for t, *_ in page))
        for m in re.finditer(r"(paragraphs?|Chapters?|Appendix|Figure) ([A-Z0-9]+(?:-\d+)?)", text):
            sentence = re.split(r"\.\s", text[:m.start()])[-1]
            if not EXTERNAL.search(sentence):          # skip citations of outside doctrine
                refs.append((n, m))

    chapters = [int(num) for num, *_ in contents if num.isdigit()]
    if chapters != list(range(1, len(chapters) + 1)):
        errors.append(f"chapters are not 1..{len(chapters)} in order: {chapters}")
    appendixes = [num for num, *_ in contents if num.isalpha()]
    if appendixes != [chr(65 + k) for k in range(len(appendixes))]:
        errors.append(f"appendixes are not A, B, C... in order: {appendixes}")
    for prefix, seq in series.items():
        if seq != list(range(1, len(seq) + 1)):
            errors.append(f"paragraph series {prefix}- is not consecutive: {seq}")
        if prefix.isdigit() and int(prefix) not in chapters:
            errors.append(f"paragraphs {prefix}-x have no Chapter {prefix}")
        if prefix.isalpha() and len(prefix) == 1 and prefix not in "PI" + "".join(appendixes):
            errors.append(f"paragraphs {prefix}-x have no Appendix {prefix}")

    figures = {m.group(1) for page in pages for t, *_ in page
               for m in [re.match(r"Figure ([A-Z0-9]+-\d+)\. ", t)] if m}
    for n, m in refs:
        kind, ref = m.group(1).rstrip("s").lower(), m.group(2)
        if kind == "paragraph" and (pm := re.fullmatch(r"([PI]|\d+|[A-Z])-(\d+)", ref)):
            if int(pm.group(2)) not in series.get(pm.group(1), []):
                errors.append(f"page {n}: reference to missing paragraph {ref}")
        elif kind == "chapter" and ref.isdigit() and int(ref) not in chapters:
            errors.append(f"page {n}: reference to missing Chapter {ref}")
        elif kind == "appendix" and len(ref) == 1 and ref not in appendixes:
            errors.append(f"page {n}: reference to missing Appendix {ref}")
        elif kind == "figure" and "-" in ref and ref not in figures:
            errors.append(f"page {n}: reference to missing Figure {ref}")

    if contents:
        if len(contents) != len(parts):
            errors.append(f"contents list {len(contents)} parts but {len(parts)} open in the guide: "
                          f"{[p for p, _ in parts]}")
        for (num, title, listed), (opened, actual) in zip(contents, parts):
            if listed != actual:
                errors.append(f"contents: {num} {title!r} listed on page {listed}, "
                              f"but {opened!r} opens on page {actual}")
    else:
        errors.append("cover contents not found")

    print(f"{path}: {len(pages)} pages, {len(chapters)} chapters, {len(appendixes)} appendixes, "
          f"{sum(len(s) for s in series.values())} numbered paragraphs, {len(refs)} cross-references")
    for e in errors:
        print("FAIL", e)
    if not errors:
        print("OK: page number, contents, numbering, cross-reference, page-bottom, "
              "and wording checks passed")
    return not errors


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    sys.exit(0 if check(sys.argv[1]) else 1)

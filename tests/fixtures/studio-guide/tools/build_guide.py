#!/usr/bin/env python3
"""Build the Bifrost Studio user guide PDF from TG Markdown.

Usage:  python3 build_guide.py SOURCE.md OUTPUT.pdf
Requires: reportlab, pillow. Uses Liberation Sans, Sans Narrow, and Mono when installed.

The structure is the TG format: a cover with the contents and a Status block, a Preface and an
Introduction, then chapters and appendixes with numbered paragraphs (P-1, I-1, 1-1, A-1), tables with
captions, and figures. The look is Bifrost's "pane head" style: the app's charcoal and amber tokens
(src/styles.css), title bands drawn like the app's pane heads, and a running footer. There is no unit
name, insignia, watermark, classification line, or distribution header.

Front matter needs title, cover_title ("A | B" for two lines), cover_subtitle, authority (the Status
text), and date; pdf_subject and author are optional. Every chapter and appendix heading is followed by
a line <!-- header: A Few Words --> giving the large header (one to three words) that opens it.
"""

import calendar
import os
import re
import sys
import time
from pathlib import Path

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Flowable, Frame, Image, KeepTogether, PageBreak, PageTemplate,
    Paragraph, Spacer, Table, TableStyle,
)

PAGE_W, PAGE_H = LETTER
LEFT = 69.36                    # text block: x 69.36 to 554.64 pt
TEXT_W = 485.28
TOP = 720.0                     # 1.0 in top margin
BOTTOM = 56.4                   # 0.70 in bottom margin plus frame padding

# The app's tokens (src/styles.css), set on white paper.
INK = colors.HexColor("#12161b")        # --surface: bands, table heads, headers
AMBER = colors.HexColor("#d9892b")      # --accent
WASH = colors.HexColor("#f4dcbf")       # --band (the accent at 30%) over white
DIM = colors.HexColor("#6c7884")        # --dim: footer text
LINE = colors.HexColor("#d3d8dd")       # table and footer rules
ZEBRA = colors.HexColor("#f6f4f1")      # alternate table rows
CAPTION = colors.HexColor("#5b6570")
SUBTLE = colors.Color(0.356863, 0.356863, 0.356863)    # status text
LINK = "#1f4e9c"

FONT_DIR = Path("C:/Windows/Fonts")


def register_fonts():
    """Return (regular, bold, italic, narrow bold, mono), preferring the Liberation families."""
    faces = {"GuideSans": "LiberationSans-Regular.ttf", "GuideSans-Bold": "LiberationSans-Bold.ttf",
             "GuideSans-Italic": "LiberationSans-Italic.ttf",
             "GuideSans-BoldItalic": "LiberationSans-BoldItalic.ttf",
             "GuideNarrow-Bold": "LiberationSansNarrow-Bold.ttf", "GuideMono": "LiberationMono-Regular.ttf"}
    if not all((FONT_DIR / f).exists() for f in faces.values()):
        return "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-Bold", "Courier"
    for name, file in faces.items():
        pdfmetrics.registerFont(TTFont(name, str(FONT_DIR / file)))
    pdfmetrics.registerFontFamily("GuideSans", normal="GuideSans", bold="GuideSans-Bold",
                                  italic="GuideSans-Italic", boldItalic="GuideSans-BoldItalic")
    return "GuideSans", "GuideSans-Bold", "GuideSans-Italic", "GuideNarrow-Bold", "GuideMono"


REGULAR, BOLD, ITALIC, NARROW, MONO = register_fonts()

# ---------------------------------------------------------------- type styles
body = ParagraphStyle("body", fontName=REGULAR, fontSize=10.5, leading=14.2,
                      alignment=TA_JUSTIFY, spaceAfter=8)
body_keep = ParagraphStyle("body_keep", parent=body, keepWithNext=1)
deck = ParagraphStyle("deck", parent=body, fontSize=10.6, leading=14, spaceBefore=7, spaceAfter=16,
                      keepWithNext=1)              # an opening header never ends a page without its first paragraph
subhead = ParagraphStyle("subhead", parent=body, fontName=BOLD, alignment=TA_LEFT,
                         spaceBefore=4, spaceAfter=4, keepWithNext=1)
note = ParagraphStyle("note", parent=body, leftIndent=18, rightIndent=18)
bullet = ParagraphStyle("bullet", parent=body, leftIndent=24, bulletIndent=10,
                        bulletFontName=REGULAR, spaceAfter=3)
bullet2 = ParagraphStyle("bullet2", parent=bullet, leftIndent=42, bulletIndent=28)
table_caption = ParagraphStyle("table_caption", fontName=ITALIC, fontSize=8.5, leading=10.5,
                               alignment=TA_CENTER, spaceAfter=10, textColor=CAPTION)
front_title = ParagraphStyle("front_title", fontName=NARROW, fontSize=22, leading=26, textColor=INK,
                             alignment=TA_CENTER, spaceAfter=22, textTransform="uppercase")
part_header = ParagraphStyle("part_header", fontName=NARROW, fontSize=34, leading=39, textColor=INK,
                             alignment=TA_CENTER, spaceBefore=14.4, spaceAfter=8, keepWithNext=1,
                             textTransform="uppercase")
caption = ParagraphStyle("caption", fontName=REGULAR, fontSize=9, leading=11, textColor=CAPTION,
                         alignment=TA_CENTER, spaceBefore=6, spaceAfter=8)
cell = ParagraphStyle("cell", fontName=REGULAR, fontSize=7.8, leading=9.3)
cell_head = ParagraphStyle("cell_head", fontName=NARROW, fontSize=8.4, leading=9.7,
                           textColor=colors.white, textTransform="uppercase")
toc_num = ParagraphStyle("toc_num", fontName=MONO, fontSize=9.5, leading=13, textColor=AMBER)
toc_entry = ParagraphStyle("toc_entry", fontName=REGULAR, fontSize=10.1, leading=13)
toc_page = ParagraphStyle("toc_page", fontName=MONO, fontSize=9.5, leading=13, alignment=TA_RIGHT)
authority = ParagraphStyle("authority", fontName=REGULAR, fontSize=8.7, leading=11.2,
                           alignment=TA_JUSTIFY, textColor=SUBTLE, spaceBefore=4)

LABEL = re.compile(r"((?:[PI]|\d+|[A-Z])-\d+\.)\s+(.*)", re.S)
SHORT_LIST = 7                  # a list this short is never split across pages


# ---------------------------------------------------------------- source parsing
def inline(text):
    """Escape text and convert **bold**, *italic*, and [links](https://...)."""
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"\[(.+?)\]\((https?://[^)\s]+)\)", rf'<a href="\2" color="{LINK}">\1</a>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", text)
    return text


def parse(source):
    """Split TG Markdown into front-matter fields and a list of blocks."""
    lines = source.splitlines()
    meta = {}
    if lines and lines[0].strip() == "---":
        end = lines.index("---", 1)
        for raw in lines[1:end]:
            if raw.strip() and not raw.lstrip().startswith("#"):
                key, _, value = raw.partition(":")
                meta[key.strip()] = value.strip()
        lines = lines[end + 1:]

    blocks, para, i = [], [], 0

    def flush():
        if para:
            blocks.append(("para", " ".join(para)))
            para.clear()

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if not stripped:
            flush()
        elif m := re.fullmatch(r"<!--\s*widths:\s*([\d.\s]+)-->", stripped):
            flush()
            blocks.append(("widths", [float(w) for w in m.group(1).split()]))
        elif m := re.fullmatch(r"<!--\s*header:\s*(.+?)\s*-->", stripped):
            flush()
            if not blocks or blocks[-1][0] != "part" or len(blocks[-1][1]) != 2:
                sys.exit(f"header comment must follow a chapter or appendix heading: {stripped!r}")
            blocks[-1] = ("part", blocks[-1][1] + (m.group(1),))
        elif re.fullmatch(r"<!--\s*pagebreak\s*-->", stripped):
            flush()
            blocks.append(("pagebreak", None))
        elif stripped.startswith("<!--"):
            flush()                                  # editorial comment; not published
        elif m := re.fullmatch(r"#\s+(Preface|Introduction)", stripped):
            flush()
            blocks.append(("front", m.group(1)))
        elif m := re.fullmatch(r"#\s+(Chapter\s+\d+|Appendix\s+[A-Z])\s+-\s+(.+)", stripped):
            flush()
            blocks.append(("part", (m.group(1).upper(), m.group(2))))
        elif stripped.startswith("## "):
            flush()
            blocks.append(("band", stripped[3:].strip()))
        elif stripped.startswith("### "):
            flush()
            blocks.append(("subhead", stripped[4:].strip()))
        elif stripped.startswith("Table: "):
            flush()
            blocks.append(("caption", stripped[7:].strip()))
        elif stripped.startswith("> "):
            flush()
            text = [stripped[2:]]
            while i + 1 < len(lines) and lines[i + 1].strip().startswith("> "):
                i += 1
                text.append(lines[i].strip()[2:])
            blocks.append(("note", " ".join(text)))
        elif m := re.match(r"( *)- (.*)", line):
            flush()
            level = 2 if len(m.group(1)) >= 2 else 1
            text = [m.group(2).strip()]
            while i + 1 < len(lines) and re.match(r" {2,}\S", lines[i + 1]) \
                    and not re.match(r" *- ", lines[i + 1]):
                i += 1
                text.append(lines[i].strip())
            blocks.append(("bullet", (level, " ".join(text))))
        elif m := re.fullmatch(r"!\[(.+)\]\((.+?)\)(?:\{width=(\d+)\})?", stripped):
            flush()
            blocks.append(("figure", (m.group(1), m.group(2), int(m.group(3) or 100))))
        elif stripped.startswith("|"):
            flush()
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
                    rows.append(cells)
                i += 1
            blocks.append(("table", rows))
            continue
        elif stripped.startswith(("#", "- ", "* ")):
            sys.exit(f"unsupported TG markup: {stripped!r}")
        else:
            para.append(stripped)
        i += 1
    flush()
    for kind, value in blocks:
        if kind == "part" and len(value) != 3:
            sys.exit(f"{value[0]} has no <!-- header: ... --> line after its heading")
    return meta, blocks


# ---------------------------------------------------------------- drawing helpers
def tracked_width(text, font, size, track):
    return pdfmetrics.stringWidth(text, font, size) + size * track * max(0, len(text) - 1)


def draw_tracked(canv, x, y, text, font, size, color, track=0.08):
    """Capitals with letter spacing, as the app sets titles, tabs, and labels."""
    t = canv.beginText(x, y)
    t.setFont(font, size)
    t.setCharSpace(size * track)
    t.setFillColor(color)
    t.textOut(text)
    canv.drawText(t)


def draw_logo(canv, x, y, size):
    """The app's mark (src/index.html): amber triangle, inner chevron, amber base bar. x, y = bottom left."""
    s = size / 40
    pt = lambda px, py: (x + px * s, y + (40 - py) * s)
    canv.saveState()
    canv.setLineJoin(1)
    canv.setStrokeColor(AMBER)
    canv.setLineWidth(3 * s)
    p = canv.beginPath()
    p.moveTo(*pt(6, 30)); p.lineTo(*pt(20, 6)); p.lineTo(*pt(34, 30)); p.close()
    canv.drawPath(p, stroke=1, fill=0)
    canv.setStrokeColor(INK)
    canv.setLineWidth(2.5 * s)
    p = canv.beginPath()
    p.moveTo(*pt(13, 30)); p.lineTo(*pt(20, 18)); p.lineTo(*pt(27, 30))
    canv.drawPath(p, stroke=1, fill=0)
    canv.setFillColor(AMBER)
    canv.roundRect(*pt(4, 35), 32 * s, 3 * s, 1 * s, stroke=0, fill=1)
    canv.restoreState()


class Marker(Flowable):
    """Zero-size flowable that records the page it lands on, for the contents list."""

    def __init__(self, key, pages):
        super().__init__()
        self.key, self.pages = key, pages
        self.keepWithNext = 1

    def wrap(self, *_):
        return 0, 0

    def draw(self):
        self.pages[self.key] = self.canv.getPageNumber()


class Logo(Flowable):
    def __init__(self, size):
        super().__init__()
        self.size = size

    def wrap(self, aw, ah):
        self.aw = aw
        return aw, self.size

    def draw(self):
        draw_logo(self.canv, (self.aw - self.size) / 2, 0, self.size)


class Tracked(Flowable):
    """One centred line of letter-spaced capitals."""

    def __init__(self, text, size, color, track, after=0):
        super().__init__()
        self.text, self.size, self.color, self.track, self.after = text.upper(), size, color, track, after

    def wrap(self, aw, ah):
        self.aw = aw
        return aw, self.size * 1.2 + self.after

    def draw(self):
        w = tracked_width(self.text, NARROW, self.size, self.track)
        draw_tracked(self.canv, (self.aw - w) / 2, self.after + self.size * 0.25, self.text,
                     NARROW, self.size, self.color, self.track)


class Pane(Flowable):
    """A title band drawn like the app's pane heads: an amber wash that fades out by 70% of the
    width, an amber edge on the left, and letter-spaced capitals."""

    def __init__(self, text, height, size):
        super().__init__()
        self.text, self.h, self.size = text.upper(), height, size
        self.keepWithNext = 1

    def wrap(self, aw, ah):
        self.aw = aw
        return aw, self.h

    def draw(self):
        canv, w, h = self.canv, self.aw, self.h
        canv.saveState()
        clip = canv.beginPath()
        clip.rect(0, 0, w, h)
        canv.clipPath(clip, stroke=0, fill=0)
        canv.linearGradient(0, 0, w * 0.7, 0, (WASH, colors.white), extend=True)
        canv.restoreState()
        canv.setFillColor(AMBER)
        canv.rect(0, 0, 3, h, stroke=0, fill=1)
        size = self.size
        while tracked_width(self.text, NARROW, size, 0.08) > w - 24 and size > 9:
            size -= 0.5
        draw_tracked(canv, 12, (h - size * 0.72) / 2, self.text, NARROW, size, INK)


def band(text, chapter=False):
    """A chapter title band (taller) or a section band."""
    return Pane(text, 30, 17) if chapter else Pane(text, 23, 13)


def data_table(rows, widths):
    if widths is None:
        widths = [100 / len(rows[0])] * len(rows[0])
    if len(widths) != len(rows[0]):
        sys.exit(f"widths {widths} do not match table header {rows[0]}")
    col_w = [TEXT_W * w / sum(widths) for w in widths]
    data = [[Paragraph(inline(c), cell_head) for c in rows[0]]]
    for row in rows[1:]:
        if len(row) != len(rows[0]):
            sys.exit(f"table row {row} does not match header {rows[0]}")
        data.append([Paragraph(inline(c) or "&nbsp;", cell) for c in row])
    t = Table(data, colWidths=col_w, repeatRows=1, hAlign="CENTER", spaceBefore=0, spaceAfter=8)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("LINEBELOW", (0, 0), (-1, 0), 1.5, AMBER),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, ZEBRA]),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 3.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
    ]))
    return t


def figure(text, path, percent, base):
    path = (base / path).resolve()
    with PILImage.open(path) as im:
        w, h = im.size
    width = TEXT_W * percent / 100
    img = Image(str(path), width=width, height=width * h / w)
    img.hAlign = "CENTER"
    img.keepWithNext = 1
    return [img, Paragraph(inline(text), caption)]


def label_paragraph(text, style):
    if m := LABEL.fullmatch(text):
        text = f"{m.group(1)}&nbsp; {inline(m.group(2))}"
    else:
        text = inline(text)
    return Paragraph(text, style)


def keep_with_lead(out, start):
    """Wrap out[start:] in one KeepTogether, with the bands and lead-ins before it.

    ReportLab does not chain a keep-with-next flowable to a KeepTogether, so a band or
    lead-in that introduces a kept table or list is moved inside the group instead.
    """
    while start and _kt_allowed(out[start - 1]) and out[start - 1].getKeepWithNext():
        start -= 1
    out[start:] = [KeepTogether(out[start:])]


def _kt_allowed(flowable):
    return not isinstance(flowable, (KeepTogether, PageBreak))


def cover(meta, contents, pages):
    """Logo, title, subtitle, then the contents (number, title, page) and the Status block."""
    out = [Spacer(0, 22), Logo(52), Spacer(0, 12)]
    out += [Tracked(s.strip(), 32, INK, 0.05) for s in meta["cover_title"].split("|")]
    out += [Tracked(meta["cover_subtitle"], 11, AMBER, 0.16, after=22), Pane("Content", 19, 10.5)]
    rows = [[Paragraph(num, toc_num), Paragraph(inline(label), toc_entry),
             Paragraph(str(pages.get(key, 0)), toc_page)] for key, num, label in contents]
    t = Table(rows, colWidths=[30, TEXT_W - 90, 60], rowHeights=23)
    t.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                           ("TOPPADDING", (0, 0), (-1, -1), 8),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                           ("LINEBELOW", (0, 0), (-1, -1), 0.5, LINE),
                           ("VALIGN", (0, 0), (-1, -1), "BOTTOM")]))
    out += [t, Spacer(0, 16), Pane("Status", 19, 10.5), Paragraph(inline(meta["authority"]), authority)]
    return out


def story(meta, blocks, pages, base):
    """Return the flowables for one build pass, using last pass's page numbers."""
    contents = []
    for n, (kind, value) in enumerate(blocks):
        if kind == "front":
            contents.append((f"b{n}", "", value))
        elif kind == "part":
            num = value[0].split()[1]
            contents.append((f"b{n}", f"{int(num):02d}" if num.isdigit() else num, value[1]))
    out = cover(meta, contents, pages)

    widths, first_chapter_done, after_part, list_start = None, False, False, 0
    for n, (kind, value) in enumerate(blocks):
        if kind == "widths":
            widths = value
            continue
        if kind == "pagebreak":
            out.append(PageBreak())
        elif kind == "front":
            out += [PageBreak(), Marker(f"b{n}", pages), Paragraph(value, front_title)]
        elif kind == "part":
            ident, title, header = value
            # Chapter 1 and every appendix start a new page; later chapters flow after
            # the preceding one and move only to stay with their opening content.
            if ident.startswith("APPENDIX") or not first_chapter_done:
                out.append(PageBreak())
            first_chapter_done = first_chapter_done or ident.startswith("CHAPTER")
            out += [Marker(f"b{n}", pages), Paragraph(inline(header), part_header), band(title, chapter=True)]
            after_part = True
            continue
        elif kind == "band":
            out.append(band(value))
        elif kind == "para":
            if after_part and not LABEL.fullmatch(value):
                out.append(Paragraph(inline(value), deck))
            else:
                # A lead-in ending in ':' stays with the list or table it introduces.
                out.append(label_paragraph(value, body_keep if value.endswith(":") else body))
        elif kind == "subhead":
            out.append(Paragraph(inline(value), subhead))
        elif kind == "note":
            out.append(Paragraph(inline(value), note))
        elif kind == "bullet":
            level, text = value
            first = blocks[n - 1][0] != "bullet"
            last = n + 1 == len(blocks) or blocks[n + 1][0] != "bullet"
            style = bullet if level == 1 else bullet2
            if last:
                style = ParagraphStyle(style.name + "_last", parent=style, spaceAfter=8)
            if first:
                list_start = len(out)
            out.append(Paragraph(inline(text), style, bulletText="\u2022"))
            if last and len(out) - list_start <= SHORT_LIST:
                keep_with_lead(out, list_start)
        elif kind == "table":
            out.append(data_table(value, widths))   # split only if taller than a page
            keep_with_lead(out, len(out) - 1)
            widths = None
        elif kind == "caption":
            group = out.pop()                       # the table's KeepTogether
            out.append(KeepTogether(group._content + [Paragraph(inline(value), table_caption)]))
        elif kind == "figure":
            out += figure(*value, base)
        after_part = False
    return out


# ---------------------------------------------------------------- page furniture
def page_furniture(meta):
    """Every page after the cover: a rule, the guide's name, and the page number."""

    def draw(canv, doc):
        n = canv.getPageNumber()
        if n == 1:
            return
        canv.saveState()
        canv.setStrokeColor(LINE)
        canv.setLineWidth(0.5)
        canv.line(LEFT, 40, LEFT + TEXT_W, 40)
        draw_tracked(canv, LEFT, 27.36, "BIFROST STUDIO  USER GUIDE", NARROW, 7.5, DIM, 0.1)
        canv.setFont(MONO, 8.5)
        canv.setFillColor(INK)
        canv.drawRightString(LEFT + TEXT_W, 27.36, str(n))
        canv.restoreState()

    return draw


# ---------------------------------------------------------------- build
def build(source_path, output_path):
    source_path = Path(source_path)
    meta, blocks = parse(source_path.read_text(encoding="utf-8"))
    for key in ("title", "cover_title", "cover_subtitle", "authority", "date"):
        if key not in meta:
            sys.exit(f"{source_path}: front matter is missing '{key}'")

    # Date the PDF by the publication date so rebuilding the same source is byte-identical.
    os.environ["SOURCE_DATE_EPOCH"] = str(
        calendar.timegm(time.strptime(meta["date"] + " 12", "%d %B %Y %H")))
    pages, previous = {}, None
    for _ in range(5):                       # repeat until contents page numbers settle
        doc = BaseDocTemplate(
            str(output_path), pagesize=LETTER,
            leftMargin=LEFT - 6, rightMargin=PAGE_W - LEFT - TEXT_W - 6,
            topMargin=PAGE_H - TOP - 6, bottomMargin=BOTTOM - 6,
            title=meta["title"], author=meta.get("author", ""),
            subject=meta.get("pdf_subject", ""), invariant=1,
        )
        frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="body")
        doc.addPageTemplates([PageTemplate(id="guide", frames=[frame], onPage=page_furniture(meta))])
        doc.build(story(meta, blocks, pages, source_path.parent))
        if pages == previous:
            break
        previous = dict(pages)
    return doc.page


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    count = build(sys.argv[1], sys.argv[2])
    print(f"wrote {sys.argv[2]} ({count} pages)")

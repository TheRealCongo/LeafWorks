#!/usr/bin/env python3
"""Print build_guide.py's parse() of a TG Markdown file as JSON, for Press's parser parity test.

Usage:
  python3 -I tools/dump_blocks.py FILE.md                      print {"meta": {...}, "blocks": [[kind, value], ...]}
  python3 -I tools/dump_blocks.py FILE.md --out OUT.json       write it to OUT.json
  python3 -I tools/dump_blocks.py FILE.md --check EXPECTED.json   exit 1 if the output differs from EXPECTED.json
  python3 -I tools/dump_blocks.py --check-dir DIR              check every DIR/parity/<name>.json against DIR/<name>.md
  python3 -I tools/dump_blocks.py --write-dir DIR              regenerate every DIR/parity/<name>.json

parse() comes from the Studio guide's own tools (tests/fixtures/studio-guide/tools/build_guide.py, ClipWorks
commit 8c67469). Importing it runs its reportlab setup, so reportlab and pillow must be installed
(tools/requirements.txt). The file is read the way build_guide.py's build() reads it: UTF-8, universal newlines.
Tuples become arrays and None becomes null. One block per line keeps the diffs readable.
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True   # leave the copied fixture folder as it is
sys.path.insert(0, str(ROOT / "tests" / "fixtures" / "studio-guide" / "tools"))

from build_guide import parse  # noqa: E402  (needs the path above)


def dump(path):
    """The parity JSON text for one Markdown file."""
    meta, blocks = parse(Path(path).read_text(encoding="utf-8"))
    lines = ",\n".join(" " + json.dumps([kind, value]) for kind, value in blocks)
    return '{"meta": ' + json.dumps(meta) + ',\n "blocks": [\n' + lines + "\n]}\n"


def write(text, out):
    Path(out).write_bytes(text.encode("utf-8"))


def first_difference(got, want):
    """A short description of where two parity dumps differ."""
    if got["meta"] != want["meta"]:
        return f"meta differs: {got['meta']!r} != {want['meta']!r}"
    for n, (a, b) in enumerate(zip(got["blocks"], want["blocks"])):
        if a != b:
            return f"block {n} differs:\n  now:      {a!r}\n  expected: {b!r}"
    return f"block count differs: now {len(got['blocks'])}, expected {len(want['blocks'])}"


def check(md, expected):
    got = json.loads(dump(md))
    want = json.loads(Path(expected).read_text(encoding="utf-8"))
    if got == want:
        print(f"OK {md}")
        return True
    print(f"FAIL {md} differs from {expected}: {first_difference(got, want)}")
    print(f"Regenerate with: python3 -I tools/dump_blocks.py \"{md}\" --out \"{expected}\", then check the diff.")
    return False


def pairs(directory):
    d = Path(directory)
    for expected in sorted((d / "parity").glob("*.json")):
        yield d / (expected.stem + ".md"), expected


def main(argv):
    if len(argv) == 2 and argv[0] in ("--check-dir", "--write-dir"):
        found = list(pairs(argv[1]))
        if not found:
            sys.exit(f"no parity files in {Path(argv[1]) / 'parity'}")
        if argv[0] == "--write-dir":
            for md, expected in found:
                write(dump(md), expected)
                print(f"wrote {expected}")
            return 0
        return 0 if all([check(md, expected) for md, expected in found]) else 1
    if len(argv) == 1:
        sys.stdout.write(dump(argv[0]))
        return 0
    if len(argv) == 3 and argv[1] == "--out":
        write(dump(argv[0]), argv[2])
        return 0
    if len(argv) == 3 and argv[1] == "--check":
        return 0 if check(argv[0], argv[2]) else 1
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

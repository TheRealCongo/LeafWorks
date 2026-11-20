#!/usr/bin/env python3
"""Print build_guide.py's inline() of each line of a cases file, for Press's inline parity test.

Usage:
  python3 -I tools/dump_inline.py CASES.txt                       print [[source, inline(source)], ...] as JSON
  python3 -I tools/dump_inline.py CASES.txt --out OUT.json
  python3 -I tools/dump_inline.py CASES.txt --check EXPECTED.json  exit 1 if the output differs

Each line of CASES.txt is one case (UTF-8; the file's last line break ends the last case).
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "tests" / "fixtures" / "studio-guide" / "tools"))

from build_guide import inline  # noqa: E402


def dump(path):
    cases = Path(path).read_text(encoding="utf-8").split("\n")
    if cases and cases[-1] == "":
        cases.pop()
    return "[\n" + ",\n".join(json.dumps([c, inline(c)]) for c in cases) + "\n]\n"


def main(argv):
    if len(argv) == 1:
        sys.stdout.write(dump(argv[0]))
        return 0
    if len(argv) == 3 and argv[1] == "--out":
        Path(argv[2]).write_bytes(dump(argv[0]).encode("utf-8"))
        return 0
    if len(argv) == 3 and argv[1] == "--check":
        got = json.loads(dump(argv[0]))
        want = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
        if got == want:
            print(f"OK {argv[0]}")
            return 0
        for a, b in zip(got, want):
            if a != b:
                print(f"FAIL {argv[0]}: now {a!r}, expected {b!r}")
                break
        else:
            print(f"FAIL {argv[0]}: {len(got)} cases now, {len(want)} expected")
        return 1
    sys.exit(__doc__)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

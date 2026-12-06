#!/usr/bin/env python3
"""Standing contract: canonry SEO integration must be Unbrowse-only (no api.dataforseo.com HTTP calls)."""

from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PKG = REPO / "packages" / "integration-dataforseo" / "src"

REQUIRED_FILES = [
    PKG / "unbrowse-sign.ts",
    PKG / "unbrowse.ts",
    PKG / "client.ts",
]

FORBIDDEN_RX = re.compile(
    r"api\.dataforseo\.com|sandbox\.dataforseo\.com|\bDATAFORSEO_LOGIN\b|\bDATAFORSEO_PASSWORD\b",
)


def main() -> int:
    errors: list[str] = []
    for req in REQUIRED_FILES:
        if not req.is_file():
            errors.append(f"MISSING required file: {req.relative_to(REPO)}")

    scanned = 0
    for base in (REPO / "packages", REPO / "apps"):
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if not p.is_file() or p.suffix not in (".ts", ".tsx", ".js", ".mjs"):
                continue
            rel = p.relative_to(REPO).as_posix()
            if "/test/" in rel or rel.endswith(".test.ts") or rel.endswith(".test.tsx"):
                continue
            scanned += 1
            txt = p.read_text(encoding="utf-8", errors="ignore")
            for m in FORBIDDEN_RX.finditer(txt):
                ln = txt.count("\n", 0, m.start()) + 1
                errors.append(f"FORBIDDEN token {m.group(0)!r} in {rel}:{ln}")
                if len(errors) > 40:
                    break

    if errors:
        print(f"FAIL: canonry unbrowse-only check found {len(errors)} issue(s):")
        for e in errors[:40]:
            print(f"  - {e}")
        return 1

    print(
        f"PASS: canonry is Unbrowse-only "
        f"(mutual-auth unbrowse.ts added, {scanned} non-test TS/JS files scanned, zero api.dataforseo.com endpoints)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

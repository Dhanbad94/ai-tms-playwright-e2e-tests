#!/usr/bin/env python3
"""Per-area counts for the Slack report, as GitHub Actions `key=value` lines.

Same idea as the rider repo's helpers/parse-stats.py (its ASAP vs Future
Booking split): every test in Playwright's test-results.json is put in an area
by its spec file's folder under tests/, and the areas are emitted as ONE line:

    areas=FRPickMe:100:15:0;TMSOnboarding:20:0:1

(area:passed:failed:flaky, only areas that ran a test, in the order below).
"passed" is Playwright's "expected", so a known bug that fails as expected
(test.fail) counts as passed, as in the totals. Skipped tests are left out of
the split, as in the rider report. helpers/slack-notify.py reads the line.

Usage (in CI):  python3 helpers/parse-stats.py >> "$GITHUB_OUTPUT"
Missing or unreadable test-results.json: prints `areas=` (no split).
"""
import json
import sys

REPORT = sys.argv[1] if len(sys.argv) > 1 else "test-results.json"
# Folder under tests/ -> kept in this order in the report.
AREAS = ["ASAPSettings", "ASAPOperationMode", "TMSOnboarding", "FRPickMe"]
BUCKET = {"expected": 0, "unexpected": 1, "flaky": 2}


def area_of(file_path: str):
    for area in AREAS:
        if f"{area}/" in file_path.replace("\\", "/"):
            return area
    return None


def main() -> None:
    try:
        with open(REPORT, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        print("areas=")
        return

    counts = {area: [0, 0, 0] for area in AREAS}

    def walk(node: dict, file_path: str = "") -> None:
        file_path = node.get("file", file_path)
        area = area_of(file_path)
        for spec in node.get("specs", []):
            for test in spec.get("tests", []):
                i = BUCKET.get(test.get("status"))
                if area is not None and i is not None:
                    counts[area][i] += 1
        for child in node.get("suites", []):
            walk(child, file_path)

    for suite in data.get("suites", []):
        walk(suite)

    parts = [f"{a}:{c[0]}:{c[1]}:{c[2]}" for a, c in counts.items() if sum(c)]
    print("areas=" + ";".join(parts))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Post a run's result to Slack in the rider repo's report design.

The rider repo (ai-tms-riderapp-playwright-e2e-tests, rider-staging.yml
"Send Slack notification") settled these rules; every workflow here now uses
them through this one script:

- Passed or failed comes from the FAILED test count, not the job result: a
  non-test step (e.g. the GitHub Pages publish losing a push race) must never
  show an all-passed run as failed. Passed only when FAILED is a whole number
  equal to 0 and the run wasn't cancelled; anything else (missing results, a
  crash, cancellation) is failed, so a real problem is never hidden.
- The "View Report Results" button links the per-run dashboard on GitHub
  Pages. Pages can lag minutes behind the publish (the URL 404s meanwhile), so
  the URL is polled (18 x 10 s); if it isn't live, the button links the
  Actions run page instead and never dead-links.
- One attachment: a coloured header, the fields (Environment, Test Type,
  Total, Duration, Passed | Failed, Flaky, then one line per area:
  "N ✅  N ❌  N ⚠️"), and the button.

Environment (all optional except SLACK_WEBHOOK_URL for a real post):
  SLACK_WEBHOOK_URL  Incoming webhook. Unset: DRY RUN, the payload is printed.
  TITLE              Header subject, e.g. "Staging" -> "✅ Staging Tests Passed".
  ENVIRONMENT        "Staging", "Preproduction", "Production".
  TEST_TYPE          e.g. "smoke", "regression", "scheduled".
  RESULT             The test job's result (success / failure / cancelled).
  TOTAL PASSED FAILED FLAKY DURATION   Counts from report-summary.json.
  AREAS              helpers/parse-stats.py's line: "Area:p:f:fl;...".
  REPORT_URL         Per-run dashboard URL; RUN_URL is the fallback.
  RUN_URL            The Actions run page.
  POLL_TRIES         Pages polls before falling back (default 18, 10 s apart).
  SUMMARY_FILE       report-summary.json: fills TOTAL / PASSED / FAILED / FLAKY /
                     DURATION when they aren't passed (scheduled-full, local runs).
  AREAS_FILE         A file holding parse-stats.py's "areas=..." line.

Never prints the webhook.
"""
import json
import os
import re
import time
import urllib.error
import urllib.request

AREA_LABELS = {
    "ASAPSettings": "ASAP Settings",
    "ASAPOperationMode": "ASAP Operation Mode",
    "TMSOnboarding": "Onboarding",
    "FRPickMe": "Pick Me",
}


def env(name: str, default: str = "") -> str:
    value = os.environ.get(name, "").strip()
    return value if value else default


def load_files() -> None:
    """Fill counts the workflow didn't pass from SUMMARY_FILE (report-summary.json) and AREAS from AREAS_FILE."""
    summary = env("SUMMARY_FILE")
    if summary and os.path.isfile(summary):
        try:
            with open(summary, encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            data = {}
        for key, field in (("TOTAL", "total"), ("PASSED", "passed"), ("FAILED", "failed"), ("FLAKY", "flaky"), ("DURATION", "duration")):
            if not env(key) and data.get(field) is not None:
                os.environ[key] = str(data[field])
    areas = env("AREAS_FILE")
    if not env("AREAS") and areas and os.path.isfile(areas):
        with open(areas, encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("areas="):
                    os.environ["AREAS"] = line.strip()[len("areas="):]


def url_is_live(url: str) -> bool:
    try:
        req = urllib.request.Request(url, method="GET", headers={"User-Agent": "tms-ci-report"})
        with urllib.request.urlopen(req, timeout=15) as res:
            return res.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def report_link(report_url: str, run_url: str) -> str:
    if not report_url:
        return run_url
    if re.match(r"^https://[^/]+\.github\.io/", report_url):
        tries = int(env("POLL_TRIES", "18"))
        for i in range(tries):
            if url_is_live(report_url):
                return report_url
            if i < tries - 1:
                time.sleep(10)
        return run_url or report_url
    return report_url


def area_fields(areas: str) -> list:
    fields = []
    for part in filter(None, areas.split(";")):
        bits = part.split(":")
        if len(bits) != 4:
            continue
        name, passed, failed, flaky = bits
        label = AREA_LABELS.get(name, name)
        fields.append({"type": "mrkdwn", "text": f"*{label}:* {passed} ✅  {failed} ❌  {flaky} ⚠️"})
    return fields


def build_payload(link: str) -> dict:
    failed = env("FAILED")
    result = env("RESULT")
    title = env("TITLE", env("ENVIRONMENT", "Operator"))
    if re.fullmatch(r"[0-9]+", failed) and int(failed) == 0 and result != "cancelled":
        emoji, color, header = "✅", "#36a64f", f"{title} Tests Passed"
    else:
        emoji, color, header = "❌", "#dc3545", f"{title} Tests Failed"

    fields = [
        {"type": "mrkdwn", "text": f"*Environment:*\n{env('ENVIRONMENT', 'Staging')}"},
        {"type": "mrkdwn", "text": f"*Test Type:*\n{env('TEST_TYPE', 'scheduled')}"},
        {"type": "mrkdwn", "text": f"*Total:* {env('TOTAL', 'N/A')}"},
        {"type": "mrkdwn", "text": f"*Duration:* {env('DURATION', 'N/A')}"},
        {"type": "mrkdwn", "text": f"*Passed:* {env('PASSED', 'N/A')} | *Failed:* {failed or 'N/A'}"},
        {"type": "mrkdwn", "text": f"*Flaky:* {env('FLAKY', '0')}"},
    ]
    # A Slack section takes at most 10 fields.
    fields += area_fields(env("AREAS"))[: 10 - len(fields)]

    blocks = [
        {"type": "header", "text": {"type": "plain_text", "text": f"{emoji} {header}", "emoji": True}},
        {"type": "section", "fields": fields},
    ]
    if link:
        blocks.append({
            "type": "actions",
            "elements": [{
                "type": "button",
                "text": {"type": "plain_text", "text": "View Report Results", "emoji": True},
                "url": link,
            }],
        })
    return {
        "text": f"{emoji} {header}: {env('PASSED', 'N/A')}/{env('TOTAL', 'N/A')} passed",
        "attachments": [{"color": color, "blocks": blocks}],
    }


def main() -> None:
    load_files()
    webhook = env("SLACK_WEBHOOK_URL")
    run_url = env("RUN_URL")
    link = report_link(env("REPORT_URL"), run_url) if webhook else (env("REPORT_URL") or run_url)
    payload = build_payload(link)

    if not webhook:
        print("SLACK_WEBHOOK_URL not set: DRY RUN, payload below.")
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return

    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(webhook, data=body, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            print(f"Slack answered {res.status}; button -> {link or '(none)'}")
    except urllib.error.HTTPError as error:
        print(f"Slack answered {error.code}: {error.read().decode('utf-8', 'replace')[:200]}")
        raise SystemExit(1)


if __name__ == "__main__":
    main()

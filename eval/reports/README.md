# Eval reports

`npm run eval` writes `<date>-report.md` + `latest.json` here.

The first full GREEN run is the **baseline** — commit it as-is (hard-case
failures included) and link it from the root README. Every prompt/model/
guardrail change is compared against it. No prompt change merges without
a green run.

# sq-match

Map an incoming vendor security questionnaire to **your own** answer library. Zero dependencies, Node 18+.

Every company that answers security questionnaires ends up with a spreadsheet of approved answers. The work then becomes retrieval: a buyer sends 150 rows, and you need to know which of those rows you already have a reviewed answer for, which need a human, and which are genuinely new.

`sq-match` does that in one command:

```bash
node sq-match.mjs --questions questionnaire.csv --library answer-library.csv --out triage.csv
```

```
sq-match: 10 questions -> 7 auto, 0 by id, 1 review, 2 no match, 2 duplicate -> triage.csv
```

It **never writes new answers**. It copies the matched answer from your library verbatim, attaches a similarity score, and puts every questionable row in `REVIEW` or `NO_MATCH` for a human to look at.

## Why this is safe to run

- No network calls, no telemetry, no model. Your questionnaire and your answers never leave the machine.
- Output is a plain CSV you can open in Excel, Google Sheets or Notion.
- An answer is only reused verbatim from your library; the tool cannot invent a claim.
- Rows below the confidence floor are left empty rather than guessed.

## Input

Both files need a header row. Columns are detected by name, so you do not need to rename anything.

| File | Required columns | Example headers |
| --- | --- | --- |
| Questionnaire | question (id optional) | `QID, Question` or `Question` |
| Answer library | question + answer (id optional) | `ID, Question, Answer` or `Ref, Buyer Prompt, Paste-Ready Sample Answer` |

Quoted fields, embedded commas, CRLF and UTF-8 with BOM are handled. Use `--delimiter ';'` for semicolon exports.

## Output columns

| Column | Meaning |
| --- | --- |
| `q_id` | id from the questionnaire (or `Q<row>` if the file has no id column) |
| `status` | `ID_MATCH`, `AUTOMATCH`, `REVIEW`, `NO_MATCH`, plus `+DUP` when the same question appears more than once |
| `score` | 0.00–1.00 similarity of the question text |
| `question` | the incoming question |
| `matched_id`, `matched_question` | the library row it was matched to |
| `matched_answer` | that library row's answer, verbatim (empty when `NO_MATCH`) |

Only `AUTOMATCH` and `ID_MATCH` rows are ready to paste back. `REVIEW` means the words overlap but the question may be asking something narrower — read it. `NO_MATCH` means you have no approved answer and it needs a person.

## Options

```
--questions <file>   incoming questionnaire CSV (required)
--library   <file>   your answer library CSV (required)
--out       <file>   write CSV here; omit for stdout
--high      <0..1>   AUTOMATCH threshold, default 0.62
--review    <0..1>   REVIEW threshold, default 0.42
--delimiter <char>   field delimiter, default ,
--fail-on-nomatch    exit 2 if any row has no match (for CI)
```

Exit codes: `0` ok, `1` bad input, `2` `--fail-on-nomatch` triggered.

## What the score means

`0.55 * F1(token overlap after light stemming) + 0.45 * Dice(bigram)`. Tokens are lowercased, stop-words dropped, and simple suffixes (`-s`, `-ed`, `-ing`) stripped so "encrypted" and "encrypt" meet. Identical ids always win (`ID_MATCH`).

Two consequences worth knowing:

- Paraphrases with the same nouns score high. "Do you encrypt customer data at rest?" → `Is customer data encrypted at rest?` scores 0.90.
- A question that is **broader or narrower** than the library row still scores on shared nouns, so read every `REVIEW` row. That is what the band is for.

## Typical loop

1. Paste the buyer's Question column into `questionnaire.csv` (never paste their reply column or your prior draft into a tool).
2. Run `sq-match` against your library.
3. Fill `AUTOMATCH` rows, write the `NO_MATCH` rows once, and **append the new answers back to the library** so next quarter's run auto-matches them.
4. Run your answers through a linter before sending — the companion CLI is [sq-lint](https://github.com/dev-tivokit/sq-lint): 11 rules for bare affirmatives, absolute claims, gaps without dates, and other things reviewers bounce.

## Sample run

```bash
node sq-match.mjs \
  --questions examples/questionnaire.sample.csv \
  --library examples/answer-library.sample.csv \
  --out triage.sample.csv
```

Produces 7 `AUTOMATCH` (one flagged `+DUP`), 1 `REVIEW`, 2 `NO_MATCH` from the 10-row sample questionnaire in `examples/`.

## Links

- [Vendor Security Questionnaire Answer Library — 80 audit-grade answers with SOC 2 TSC, ISO 27001:2022 and CAIQ v4 mappings](https://www.tivokit.com/packs/vendor-security-answer-library) — the library this tool was built to read (one-time $9, CSV + playbook + subprocessor template).
- [Security Questionnaire Responder](https://www.tivokit.com/tools/security-questionnaire-responder) — drafts a four-part answer (objective → current state → evidence → gap) for rows you do not have; free 10 answers/day.
- [Free 45-question template](https://www.tivokit.com/sites/security-questionnaire-template) — the question shape buyers actually send.
- [How to answer a vendor security questionnaire](https://www.tivokit.com/guides/how-to-answer-a-vendor-security-questionnaire)
- [Subprocessor list for security questionnaires](https://www.tivokit.com/guides/security-questionnaire-subprocessor-list)
- [sq-lint](https://github.com/dev-tivokit/sq-lint) — lint the answer sheet before you send it.
- [vendor-security-audit](https://github.com/dev-tivokit/vendor-security-audit) — check what a vendor's public trust page actually proves.

## License

MIT

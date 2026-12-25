# Redacted activity period export

The Activity page can download a user's decisions for an optional UTC date
range as CSV. The endpoint is `GET /api/audit/export/period`; it always scopes
the query to the authenticated session user and streams results in stable
sequence order, 250 rows at a time. A sequence ceiling is captured when the
export starts, so new audit events do not shift or enter later pages.

The export is capped at 10,000 rows. The response includes
`X-Audit-Export-Count` and `X-Audit-Export-Truncated` headers; the Activity page
shows a warning when the cap makes the file incomplete. A browser cancellation
aborts the stream, and HTTP or stream errors are shown instead of saving a
partial file.

Only these columns are exported:

```text
timestamp,decision,domain,actionName,amountXLM
```

Account identifiers, destinations, memos, prompts, transaction payloads,
policy internals, and hash-chain material are not included. Text cells are
escaped against spreadsheet formula execution.

## Reproducible example

With an authenticated session cookie in `/tmp/fortexa-cookies.txt`, request a
single UTC day:

```bash
curl -sS -b /tmp/fortexa-cookies.txt \
  'http://localhost:3001/api/audit/export/period?from=2026-03-10T00%3A00%3A00.000Z&to=2026-03-10T23%3A59%3A59.999Z' \
  -o activity.csv
```

For one decision with a formula-like action name, the resulting CSV is:

```csv
"timestamp","decision","domain","actionName","amountXLM"
"2026-03-10T12:00:00.000Z","APPROVE","stellar.example","'=IMPORTXML(""https://example.invalid"",""A1"")","4.5"
```

Omit either date parameter for an open-ended range. If `from` is later than
`to`, the endpoint returns HTTP 400 and no CSV.

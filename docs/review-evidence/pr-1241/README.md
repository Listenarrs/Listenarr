# Library Import UI screenshot evidence

Captured from the compiled production frontend for PR #1241 revision `b618179e`, served by the isolated Docker image `listenarr-1241-author-verified`. The audio files, embedded tag parsing, scanner, backend and database are real. Search and full-metadata replies are controlled to reproduce each case. Screenshots are unaltered browser captures. No books were imported.

| Scanned book | Controlled response | Verified UI outcome |
| --- | --- | --- |
| Slow Horses — Mick Herron | Same title and named author | Matched and checked |
| A Storm of Swords — George R.R. Martin | American Film — American Film Institute | No match; unchecked |
| Looking Good Dead — Peter James | Same title, missing author names; full record identifies Stephen Puleston | No match; unchecked |
| The Overlook — Michael Connelly | Same title, missing author names; full record confirms Michael Connelly | Matched and checked |
| Dune — Frank Herbert | Same title, missing author names; metadata returns 404 | No match; unchecked |
| Good Omens — Terry Pratchett, Neil Gaiman | Both authors listed individually | Matched and checked |
| The Primal Hunter 4 — Zogarth | The Primal Hunter 5 — Zogarth | No match; unchecked |

Exactly three automatic full-metadata requests were observed: Looking Good Dead, The Overlook and Dune, all in region `us`. The Overlook request was deliberately held to capture the existing Searching state during verification. The UI does not expose a separate author-verification label or detailed rejection reason: rejected cases display No match found. The request/response log in `evidence.json` establishes the distinctions that the screenshots alone cannot show.

The manual fallback opens Find Match for the rejected A Storm of Swords row, prefilled with the scanned title and author. A controlled correct result is selected, Use this match is enabled, and confirming checks that row. This exercises explicit manual selection after automatic rejection.

## Captures

- `01-scanned-before-matching.png`: seven real scanned rows before matching.
- `02-verifying-metadata.png`: processing while full author metadata is pending.
- `03-automatic-outcomes.png`: all seven automatic outcomes; three selected, four unmatched.
- `case-01.png` through `case-07.png`: individual row details in the table order above.
- `04-manual-find-match.png`: correct result selected in Find Match, ready to confirm.
- `05-manual-match-applied.png`: manual match applied; four rows selected.
- `evidence.json`: scenario inputs, observed row states and controlled matching requests/responses.

The existing row display shows the first catalogue author for a collaboration; the selection check verified both coauthors.

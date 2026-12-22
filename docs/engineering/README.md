# Engineering docs

Records of engineering decisions for the workout logging service: what we chose, the options we looked at, and the trade-offs we accepted.

Each doc covers one decision. Number docs in order (`0001-`, `0002-`, ...). Don't rewrite a decided doc. To change a decision, add a new doc and mark the old one `Superseded by NNNN`.

Every doc has these sections: Status, Context, Options, Decision, Consequences. Options lists exactly the three best choices, each with its pros and cons. Weaker ideas get at most a sentence in Context saying why they were left out.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-date-time-storage.md) | How we store and accept dates and times | Accepted |
| [0002](0002-performed-at.md) | Recording when a workout happened (`performedAt`) | Accepted |
| [0003](0003-muscle-groups.md) | How we store muscle groups | Accepted |
| [0004](0004-idempotent-logging.md) | Idempotent workout logging | Accepted |
| [0005](0005-ci-cd.md) | Continuous integration and image publishing | Accepted |
| [0006](0006-database-timeouts.md) | Database timeouts and answering 503 when the database is unavailable | Accepted |

## Agent skills

### Effect and reference repositories

For Effect work, read `docs/agents/effect.md`. Upstream sources in `repos/` are read-only references. Import runtime dependencies from their installed packages.

### Database queries

Always use Drizzle's query builder for application queries. Never use raw SQL strings, `sql.raw`, or string concatenation to build queries. Bind values with Drizzle. See [SQLite compatibility](docs/agents/database.md) for the existing driver and schema constraints.

### Issue tracker

Issues and specs live in GitHub Issues; use the `gh` CLI. See `docs/agents/issueTracker.md`.

### Triage labels

Use the default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triageLabels.md`.

### Domain docs

This is a multi-context repo; use the root map to find relevant package context docs. See `docs/agents/domain.md`.

### Pull request titles

When creating or retitling a PR, follow `docs/agents/pullRequests.md`. Craft uses PR titles for changelog entries and automatic version bumps.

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

### Verification on shared machines

- During edits, use `pnpm typecheck <package>` and run the affected tests first. For example, after `pnpm prepare:backend`, run `pnpm --filter @shop-things/interface exec vitest run test/routes/appointments.test.tsx`.
- Run build, coverage and acceptance commands one at a time in a checkout. They replace shared build outputs. When several agents share a machine, have one run the full suite and share its result for that revision.
- If tests time out under load, retry the affected files with `--maxWorkers=1` before changing timeouts. Use `VITEST_MAX_WORKERS=1` with wrapper commands such as `pnpm test`.
- Prek lints staged TypeScript files. Run `pnpm lint` for changes that can affect other files, including shared types and lint configuration. CI retains the full lint check.

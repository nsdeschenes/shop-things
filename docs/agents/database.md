# SQLite compatibility

Use Drizzle's query builder for customer data, schema inspection, and the write probe. Keep SQLite metadata tables outside the migration schema.

Drizzle 1.0.0-rc.6 and Turso 0.8.4 require a few tagged Drizzle `sql` expressions. Keep them local to these operations.

- **Search.** SQLite's `lower` folds ASCII only. Use `instr` for literal matches and compare `octet_length` with `length` to limit Unicode `regexp` work. Bind the escaped pattern.
- **Customer numbers and revisions.** Drizzle lacks SQLite helpers for addition and `coalesce`. The preview reads the first gap. The insert embeds the same select as a scalar expression so it uses the numbers available at save time. Increment the revision in the guarded update.
- **File recognition.** Existing files require a numeric pickup default of `0` and an integer check on customer numbers. Drizzle Kit emits a different default for `false`. Keep the stored expressions and historical migrations unchanged.
- **Transactions.** Turso's callback owns commit and rollback. Effect needs explicit control to wait for interrupted work, roll back a successful probe or cancelled import, and retry a failed cancellation rollback.
- **Backups.** Turso has no working backup API and rejects bound paths in `VACUUM INTO`. Drizzle's `sql.identifier` quotes the validated absolute path with double quotes. Turso preserves doubled apostrophes in a single-quoted path.

Tests and smoke checks use SQL fixtures to reproduce external writes, legacy files, and driver behavior. Keep those fixtures separate from application queries.

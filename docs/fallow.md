# Fallow

Run these commands from the workspace root after `pnpm install --frozen-lockfile`.
Prepare the compiled contract and database packages before the type-aware analysis.

```sh
pnpm prepare:backend
pnpm fallow doctor
pnpm fallow
```

Use `pnpm fallow audit --base origin/main` to check your changes. Add
`--gate all` if the base commit predates the Fallow config.

Fallow runs in the **Desktop application** checks job alongside lint, typecheck,
and React Doctor. On pull requests that trigger the workflow, Fallow compares the
change with its base commit and posts the audit in the job summary. Once the base
branch has the Fallow config, newly introduced errors fail the job. The first
audit is advisory. Pushes to `main` and manual runs get an advisory
whole-workspace report. Security candidates and flag retirement are advisory on
every run.

The audit treats unused development dependencies, cycles between workspace
packages or re-exports, stale suppressions, and test-only branches in production
code as errors. A source parse error also fails the audit.

## Find and investigate issues

| To check                                          | Run                                                        |
| ------------------------------------------------- | ---------------------------------------------------------- |
| Unused code and dependencies within one workspace | `pnpm fallow dead-code --workspace @shop-things/interface` |
| Shipped code and dependencies                     | `pnpm fallow dead-code --production`                       |
| Copy-paste and structural duplication             | `pnpm fallow dupes`                                        |
| Complexity and refactoring targets                | `pnpm fallow health --hotspots --targets`                  |
| CSS and StyleX                                    | `pnpm fallow health --css --report-only`                   |
| Static test reachability                          | `pnpm fallow health --coverage-gaps`                       |
| Cycles, import boundaries, and policy             | `pnpm fallow architecture`                                 |
| Security candidates for manual review             | `pnpm fallow security`                                     |
| Feature flags and retirement candidates           | `pnpm fallow flags --retirement`                           |
| Semantic similarity                               | `pnpm fallow similar-code` after local model setup         |

Use `pnpm fallow list --entry-points` and `pnpm fallow list --plugins` to check how
Fallow found a file. Use `pnpm fallow inspect --file <path>` or `pnpm fallow trace`
to follow an import, export, or call. Use `pnpm fallow guard <path>` to see which
import rules apply. Preview unused-code fixes with `pnpm fallow fix --dry-run`.
For a live scan or a dependency map, use `pnpm fallow watch` or `pnpm fallow viz`.

The [root config](../.fallowrc.json) keeps the generated TanStack route tree in
the import graph and excludes it from complexity and duplication reports.
Files that the build launches through Electron, esbuild, or a subprocess are
registered as entry points when Fallow cannot discover them. The
[rule pack](../fallow-rules.json) checks static imports and re-exports in the
renderer and contract for desktop dependencies and Node APIs such as filesystem,
subprocesses, sockets, workers, and SQLite.
When a file is reachable through a new build or test convention, register that
convention before adding a suppression.

The config records a few tool-specific uses. Playwright loads the telemetry
helpers from a compiled harness, TypeScript and Vitest load their test entries,
and the router owns the generated route-tree type. Acceptance and build scripts
resolve esbuild from the Electron workspace. Electron supplies `original-fs`,
and Debian supplies `dpkg-deb`. Fallow resolves bare `electron` imports in
`developmentTools.ts` and `nativeDialogs.ts` to the workspace's entry point,
so the config exempts those two apparent cycles.

## Measure coverage and mutation

Run `pnpm fallow:coverage` to measure complexity risk across the workspace.
The command builds the test dependencies, runs the four workspace test suites
with V8 coverage, and passes the merged map to `fallow health`. The coverage
build emits source maps for compiled contract, database, and Electron code so
Vitest can merge hits from all suites into `coverage/coverage-final.json` at
the workspace root. Each suite also writes its own coverage report under its
package directory. The merged report reconciles function and branch ranges
when the source and compiled forms map to the same TypeScript code.

The unit test job runs `pnpm test --packages-only` through `pnpm fallow:coverage`
so the same run produces the acceptance JSON and V8 coverage. The job summary shows how
many functions Fallow matched to measured data.

Run mutation testing in the target package so Vitest uses that package's usual
config and dependencies. Build the test dependencies first, then run from a
clean worktree. Use `--plan` to list changes without executing tests.

```sh
pnpm --filter electron build:main
pnpm --filter @shop-things/contract exec fallow --config ../../fallow.mutation.toml mutation src/monitoring.ts --plan
pnpm --filter @shop-things/contract exec fallow --config ../../fallow.mutation.toml mutation src/monitoring.ts --max-mutants 20 --time-budget 1m
```

## Optional local setup

- Install the pinned local similarity model with
  `pnpm fallow similar-code setup --local`. The command prompts before downloading
  the model. Check readiness with `pnpm fallow similar-code status`.
- For a single runtime capture, use `pnpm fallow coverage analyze --runtime-coverage <capture>`
  after [setting up the runtime coverage add-on](https://fallow.tools/docs/analysis/runtime-coverage/).
  Continuous production coverage needs app instrumentation, a license, and cloud
  credentials for a hosted deployment.
- Use `pnpm fallow agent status` to inspect editor and agent setup. See
  `pnpm fallow agent install --help` and `pnpm fallow hooks --help` for opt-in
  installation. The repository uses its existing Prek hooks.

See the [Fallow CLI documentation](https://fallow.tools/docs/) for the command
reference and output formats.

# Contributing to VSRepoMikroOrmAdapter

🇺🇸 English | [🇧🇷 Português](./CONTRIBUTING.pt-BR.md)

Contributions are very welcome — bug reports, features and documentation. This repository is the **Mikro ORM 7 adapter** (`@vsrepo/mikro-orm-adapter`) for [VSRepository](https://github.com/VSRepository/VSRepository); knowing which half your change belongs to is the fastest way to get it merged.

## Scope: this adapter vs. the core

| Your change belongs in…                                             | When                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **this repository (`@vsrepo/mikro-orm-adapter`)**                   | Anything Mikro ORM-specific: translating a `VSRepoWhere`, `Ordering`, `Pagination`, `select`/`relations` into `EntityManager` calls, native queries and the query builder, locks, the `Collection`/`Reference` merge helpers, mapping Mikro ORM and driver errors, provider limitations. |
| **[core (`vsrepo`)](https://github.com/VSRepository/VSRepository)** | The repository class, the `@DynamicMethod`/`@QueryMethod` decorators, the name-parsing engine, the query builders, soft-delete, logging, and the `VSRepoAdapter` contract itself.                                                                                                        |

If a behavior is the same for every ORM, it most likely belongs to the core. When in doubt, open an issue here and we'll sort it out.

## Reporting a bug

Open an **Issue** using the [Bug report form](https://github.com/VSRepository/VSRepoMikroOrmAdapter/issues/new?template=bug_report.yml), which asks for:

1. Versions of `vsrepo`, the adapter, Mikro ORM, the driver and Node.js, and the database.
2. What you expected, and what happened instead.
3. A minimal reproduction: the entities, the repository and the call that misbehaves.
4. The full error, including the stack and any `VSRepoAdapterError`/`AdapterErrorCode`.

## Requesting a feature

Open an **Issue** with the [Feature request form](https://github.com/VSRepository/VSRepoMikroOrmAdapter/issues/new?template=feature_request.yml), describing the use case. Check the [scope](#scope-this-adapter-vs-the-core) first.

## Submitting a pull request

1. **Fork** the project and clone your fork.
2. **Create a branch** off `main`, named after the change.
3. **Make the change.** Keep the commit history readable — [Conventional Commits](https://www.conventionalcommits.org/), with the description written in Portuguese, as the rest of the history is.
4. **Run the local gate**: `bun run full-validation` (typecheck + lint + format:check + unit tests). If your change touches database behavior, also run the integration tests for the affected databases (see [Integration tests](#integration-tests)).
5. **Push** the branch and open a **Pull Request** against `main`.

A good PR description answers:

- **What** changed and **why** — the problem, not just the diff.
- **How** you verified it — which tests were added, what you ran, and on which databases.
- **Whether it breaks anything** — a changed return type, a renamed option, a validation that now throws where it previously didn't.
- **Both languages** — if you touched the README, the English and the Portuguese version changed together, in the same PR.
- **A `CHANGELOG.md` entry**, if the change is user-facing (English and Portuguese sections). Documentation-only and internal changes don't need one.

## Review

Every PR runs the full CI suite before it can be merged, and every PR gets a review.

## Code of conduct

Be respectful and assume good faith. Reviews are about the code, not the person who wrote it. Harassment or personal attacks of any kind are not tolerated in issues, PRs, or discussions.

## Reporting a security issue

Please don't open a public issue for a vulnerability. Report it privately, as described in the [security policy](./SECURITY.md).

---

## Setting up

| Tool       | Version |
| ---------- | ------- |
| Node.js    | 22+     |
| Bun        | latest  |
| TypeScript | 7.x     |

```bash
bun install
```

## Scripts

| Script                     | What it does                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `bun run full-validation`  | `typecheck` + `lint` + `format:check` + `test` — the gate to run before opening a PR.             |
| `bun run build`            | `clean` + `tsc -p tsconfig.build.json` — compiles `src/` into `dist/`.                            |
| `bun run test`             | `vitest run` — runs every `src/**/*.spec.ts` once (unit tests, no database needed).               |
| `bun run test:cov`         | The same, with a coverage report. `test:watch` runs in watch mode.                                |
| `bun run typecheck`        | `tsc --noEmit` — type validation.                                                                 |
| `bun run lint`             | `oxlint --type-aware src/ test/` (`lint:fix` applies the safe fixes).                             |
| `bun run format:check`     | Prettier in check mode over `src/**/*.ts` and `test/**/*.ts` (`format` writes).                   |
| `bun run format:docs`      | Prettier over the root `*.md` files — run it after editing the docs (`format:docs:check` checks). |
| `bun run test:integration` | Integration tests against real databases (see below).                                             |

Every other script (`test:integration:<database>`, `prepack`, ...) is in [`package.json`](./package.json).

## Integration tests

Unit tests live next to the code, as `*.spec.ts` files under `src/`, and need no database. The integration tests live in `test/<database>/` and share one suite (`test/shared/adapter-integration.suite.ts`), so a behavior is checked the same way on every database. Each database declares its `capabilities` (for instance, whether it has `RETURNING`), which is how the suite knows what to expect from it.

- **SQLite, sql.js, libSQL and PGlite** run in memory and need nothing — they always run.
- **PostgreSQL, MySQL, MariaDB, SQL Server and Oracle** need a running server. A suite whose variables are missing is skipped, so you only need the databases you actually want to test against.

To run them:

1. Copy `.env.example` to `.env` and fill in the connection variables of the databases you have running.
2. Run the tests:

    ```bash
    bun run test:integration:sqlite
    bun run test:integration:postgres
    # also: :sqljs, :libsql, :pglite, :mysql, :mariadb, :mssql, :oracledb — or `bun run test:integration` for all of them
    ```

CI runs the full matrix on your pull request, so you don't need every database locally. Please do cover the ones your change can affect — behavior that differs between them is documented in [Provider-specific limitations](./README.md#provider-specific-limitations).

## Repository layout

```text
src/
  index.ts                  # public entry point
  mikro-orm.adapter.ts      # the adapter: implements the VSRepoAdapter contract on top of Mikro ORM 7
  parsers/                  # where, order-by, pagination, select, relations and relations-options parsers
  resolvers/                # adapter/read options, isolation level, provider resolution, Mikro ORM error mapping
  validators/               # value validators
  types/                    # public and internal types
  utils/                    # entity fields, merge helpers, LIKE escaping, populate, transaction helper
  **/*.spec.ts              # Vitest — unit tests live next to the code they cover
test/
  <database>/               # integration tests per database
  shared/                   # the suite shared by all databases
```

`src/index.ts` is the only public surface: anything not re-exported from it is internal.

## Conventions

- **Formatting** — Prettier (see [.prettierrc](./.prettierrc)).
- **Lint** — oxlint (see [.oxlintrc.json](./.oxlintrc.json)).
- **Commits** — [Conventional Commits](https://www.conventionalcommits.org/), with the description written in Portuguese: `feat:`, `fix(scope):`, `docs:`, `test:`, `build:`, `ci:`, `style:`, `chore:`, and `version: X.Y.Z` for the release bump.
- **Docs** — the README and the CHANGELOG exist in English and Portuguese, and a change to one is a change to both.

## CI

`.github/workflows/ci.yml` runs on every push and pull request to `main`, with `concurrency` cancelling any in-flight run for the same ref.

| Job                    | Runs                                                                            | Depends on       |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------- |
| `lint`                 | Typecheck, `bun run lint` and `bun run format:check`                            | —                |
| `test`                 | Unit tests on Node 22, 24 and 26                                                | —                |
| `integration`          | SQLite, sql.js, libSQL, PGlite, PostgreSQL, MySQL and MariaDB integration tests | `lint`, `test`   |
| `integration-mssql`    | SQL Server integration tests (isolated: the image is heavy and slow)            | `lint`, `test`   |
| `integration-oracledb` | Oracle integration tests (isolated for the same reason)                         | `lint`, `test`   |
| `build`                | `bun run build`, then uploads `dist/` as an artifact                            | all of the above |

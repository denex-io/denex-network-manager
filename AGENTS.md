# denex-network-manager Agent Notes

This file is for coding agents working in this repository. It is intentionally not a user manual.

## What denex-network-manager is

`denex-network-manager` is a Testcontainers-style SDK and Deno CLI for running Canton Network
LocalNets from one YAML file. It starts a Super Validator, regular validators, Canton, Splice,
Keycloak, PostgreSQL, Nginx, and web UIs using the Docker API directly, not Docker Compose.

## Repo-level rules

### Keep root AGENTS.md small

- Keep this file focused on durable repo-wide rules and orientation.
- Put subsystem-specific implementation guidance in `agents/*.md`.
- Before changing a subsystem, read `agents/INDEX.md` and then the relevant subject file.
- User-facing docs belong on the docs site in `site/src/content/docs/`; `README.md` keeps the
  npm/GitHub landing overview. Detailed agent implementation notes belong in `agents/`.

### Cross-runtime split

- `src/cli/` is Deno-only and may use `Deno.*`, Cliffy, and `@std/*` CLI conveniences.
- Cross-runtime code is `src/` excluding `src/cli/`; it must stay usable from Deno 2.0+, Node.js
  18+, and Bun where Docker socket support permits.
- Do not introduce `Deno.*` or `@std/*` imports into cross-runtime code.
- Prefer `node:` built-ins in cross-runtime code (`node:fs/promises`, `node:http`, `node:net`,
  `node:path`, `node:process`).
- YAML parsing differs by layer: SDK/API uses `npm:yaml`; CLI may use `@std/yaml`.

### Safety and scope

- Match existing TypeScript style and strictness; do not use `any`, `as any`, `@ts-ignore`, or
  `@ts-expect-error`.
- Fix only issues related to the task. Do not refactor neighboring systems just because they are
  nearby.
- Do not weaken failing tests. If failures pre-exist, name them in the final report.
- Do not assume Docker integration tests are cheap; target tests first, then run broader checks when
  the change warrants it.

## Project shape

```text
src/
  mod.ts              full public API barrel export
  localnet.ts         LocalNet lifecycle, state queries, factories, createLocalNet
  sdk/                curated SDK entry point and LocalNetBuilder
  types/              core config and state types
  schemas/            Zod validation and defaults
  utils/              YAML loading, ports, credentials, env info, fetch helpers
  generator/          Canton HOCON, Splice app.conf, Keycloak realms, env generation
  docker/             Dockerode client, container specs, network, health, nginx
  api/                Canton, Validator Admin, Keycloak Admin, auth, discovery
  cli/                Deno-only Cliffy commands

test/
  unit/               fast tests that do not require Docker
  integration/        Docker-backed tests; auto-skip when Docker is unavailable
  smoke/              cross-runtime compatibility checks

examples/             runnable consumer-style examples; type-checked by `deno task check`
site/                 Astro/Starlight docs site published to GitHub Pages
```

`site/` is the canonical home for user-facing documentation and has its own Node/npm toolchain. It
is excluded from `deno fmt` and `deno lint`; read `agents/docs-site.md` before touching it.

Empty or historical directories exist in the repo. `src/canton-client/`, `src/discovery-server/`,
`src/orchestrator/`, and `src/state/` may exist as empty or legacy stubs; ignore them unless
populated. `docs/` holds `splice-version-support-plan.md`: which Splice releases are tested and why
the default is what it is, how a release is selected, the upgrade policy, the preconditions for
moving the default, and the release-bump checklist. It also holds `dpm-component-release.md`, the
release checklist for the dpm component: the first ghcr push has to come from CI, and an org owner
has to make the package public.

The npm release pipeline lives in `scripts/build_npm.ts` (SDK-only npm package via `dnt`) and
`.github/workflows/publish.yml` (tag-triggered; `deno compile` builds the five platform CLI
binaries, `verify-binaries` installs each runnable one and checks `--version`, and the `integration`
job — `.github/workflows/integration.yml`, the full suite on every tested Splice release — gates the
publish). After the npm publish, the `dpm-component` job runs `scripts/dpm_component.ts` to publish
the same archives to ghcr.io as a dpm component (`dpm netman`), and `dpm-component-public` checks
that it can be pulled anonymously; `test/unit/dpm_component_test.ts` keeps the script's platform
table in step with the compile jobs. `ci.yml` runs the fast checks and `scripts/install-smoke.sh`
(an `install.sh` run in a clean container) on every push. These are not covered by a dedicated
`agents/*.md` file; read those files directly when doing release work.

## Subject-specific context

Use `agents/INDEX.md` as the entry point for detailed guidance. Important examples:

- Canton/Splice domain concepts: `agents/canton-concepts.md`
- Config schema and YAML loading: `agents/config-schema.md`
- Generated Canton/Splice/Keycloak/Nginx configs: `agents/config-generation.md`
- Docker orchestration and ports: `agents/docker-orchestration.md`
- Auth and Keycloak: `agents/auth-and-keycloak.md`
- API clients and wire types: `agents/api-clients.md`
- `LocalNet` lifecycle and public API: `agents/localnet-lifecycle.md`
- SDK builder and exports: `agents/sdk-and-builder.md`
- CLI command behavior: `agents/cli-commands.md`
- Discovery server and Docker labels: `agents/discovery.md`
- Tests and verification: `agents/testing.md`

## Development commands

```bash
deno task check
deno task fmt:check
deno task lint
deno task test:unit
deno task test:smoke
deno task test:integration
deno task test
```

Browser integration tests require Chromium for Playwright:

```bash
deno task playwright:install
```

Run the CLI from this repo with:

```bash
deno task cli --help
deno task cli <command> --help
```

The docs site needs Node 22+ and its own dependency install:

```bash
deno task docs:install   # npm ci in site/
deno task docs:dev       # local preview
deno task docs:build     # production build; fails on broken internal links
```

## Verification expectations

- For code changes, run `lsp_diagnostics` on touched TypeScript files.
- Run `deno task check` for TypeScript/API changes.
- Run targeted unit tests for the affected subsystem.
- Run integration tests when changing Docker orchestration, startup, auth, Keycloak, LocalNet
  lifecycle, browser/UI routing, or live Canton/Splice behavior.
- Run `deno task test:smoke` when changing cross-runtime imports, exports, SDK entry points, or
  anything that might leak Deno-only APIs.
- For CLI behavior, drive the CLI through `deno task cli ...` after tests.
- Run `deno task docs:build` when changing anything under `site/`. The build fails on broken
  internal links, so it is the verification step for documentation changes.
- When changing CLI flags, config schema fields, or port allocation, update the matching reference
  page under `site/src/content/docs/reference/` in the same change. Regenerate flag tables from
  `deno task cli <command> --help`, not from memory.

## Operational gotchas

- Runtime Docker container names are prefixed with the instance ID, for example `default-splice` or
  `demo-nginx`. Do not use bare names like `splice` or `nginx` in troubleshooting unless you have
  verified they exist.
- The `splice` container runs all Splice backends in one process. A bad validator config can take
  SV, Scan, and every validator API offline.
- `packages:` in YAML are uploaded at the end of `initializeResources()` (so by `start()` unless
  `skipInitialization`, and by `dnm init`). A relative `dar` resolves against the config file's
  directory (`LocalNetOptions.configDir`, stored in the `config-dir` label), then the cwd;
  `uploadTo` defaults to `sv` plus every validator at upload time. The parsed config is never
  rewritten. A missing DAR fails a fresh `start()` before Docker is touched and only warns on resume
  or repair; a failed upload warns (`source: 'packages'`) and continues.
- The `discovery` YAML field is deprecated and does not start a discovery server. Run
  `deno task cli discovery serve` explicitly.
- `reference/splice` is a local/external source reference, not a stable repo artifact. Prefer
  upstream URLs or clone references under `.references/` when needed.

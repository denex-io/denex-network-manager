# denex-network-manager

A Testcontainers-style SDK and Deno CLI for running Canton Network LocalNets from a single YAML
file.

`denex-network-manager` is for local Canton/Splice development: start a Super Validator, one or more
regular validators, Keycloak, PostgreSQL, Nginx, and the web UIs without maintaining the upstream
LocalNet config tree yourself.

> **0.x API stability:** The API may change in minor versions (0.x). Check the
> [CHANGELOG](./CHANGELOG.md) before upgrading.

📖 **Full documentation:
[denex-io.github.io/denex-network-manager](https://denex-io.github.io/denex-network-manager/)** —
guides, CLI and configuration reference, and an architecture walkthrough.

## Requirements

- Docker running locally
- Deno 2.0+ for the CLI
- Deno 2.0+, Node.js 18+, or Bun for the SDK/API layer

The CLI is Deno-only because it uses Cliffy and `Deno.*` APIs. The SDK and low-level API use `node:`
built-ins and are intended to work on Deno, Node.js, and Bun.

**Bun caveat:** Bun does not support Docker Unix sockets reliably through `node:http`. If you use
the SDK from Bun, configure Docker to listen on a TCP socket.

> This release runs Splice **0.9.4** (Canton 3.6.4) by default and is also tested on Splice
> **0.10.2** (Canton 3.7.3): set `spliceVersion: '0.10.2'`. To run another release, set
> `spliceVersion` in the config or call `LocalNetBuilder.withSpliceVersion()`. From the SDK, pass
> `images` in `LocalNetOptions` to override individual images.

## Installation

### CLI

Install the pre-compiled `dnm` binary. No Deno required:

```bash
curl -fsSL https://raw.githubusercontent.com/denex-io/denex-network-manager/main/install.sh | sh
```

This installs to `~/.dnm/bin` and verifies the download against the release checksums. Set
`DNM_INSTALL_DIR` to install elsewhere, or `DNM_VERSION` (e.g. `v0.1.0`) to pin a version.

Prefer not to pipe a script to your shell? Download the archive for your platform from the
[latest release](https://github.com/denex-io/denex-network-manager/releases/latest), verify it
against `SHA256SUMS`, then extract `dnm` onto your `PATH`. Builds are provided for Linux x64/arm64,
macOS x64/arm64, and Windows x64 (`dnm-win-x64.zip`).

Or run from source (requires Deno 2.0+ and a repo checkout):

```bash
deno install --global --allow-all --config deno.json --name dnm src/cli/mod.ts
```

### Install via dpm

In a Daml project that uses DA's `dpm`, add dnm as a dpm component and run it as `dpm netman`.
`dpm netman <command>` is `dnm <command>`. This needs dpm 1.0.14 or later (per DA's docs); verified
on 1.0.22. Check yours with `dpm --version`.

From the directory with your `daml.yaml`:

```bash
dpm add component oci://ghcr.io/denex-io/denex-network-manager:latest
```

Or list it under `components:` in `daml.yaml`, then run `dpm install`:

```yaml
components:
  - oci://ghcr.io/denex-io/denex-network-manager:latest
```

To pin a release instead, use its version in place of `latest`, for example
`oci://ghcr.io/denex-io/denex-network-manager:<version>`; versions are on the
[releases page](https://github.com/denex-io/denex-network-manager/releases). Either way, dpm
rewrites the line to the exact build it installed (`…:latest@sha256:… # <version>`), so the project
keeps that build until you update.

Then write a `localnet.yaml` and start a LocalNet:

```bash
dpm netman config -y
dpm netman start
```

The command is `netman` rather than `localnet` so it can sit next to canton-devkit's `dpm localnet`
in the same project. Its help text says `dnm`, because it is the same binary.

To update, run `dpm add component` again with the new version (or `latest`). It replaces the
existing entry and installs that build:

```bash
dpm add component oci://ghcr.io/denex-io/denex-network-manager:<new-version>
```

### SDK

The npm package contains the SDK only — use one of the CLI options above for `dnm`.

**Node.js / npm:**

```bash
npm install @denex/network-manager
```

**Bun:**

```bash
bun add @denex/network-manager
```

Then import:

```typescript
import { LocalNet, LocalNetBuilder } from '@denex/network-manager/sdk';
```

## Quick Start

Create `localnet.yaml`:

```yaml
version: '1.0'

validators: 2

auth:
  keycloak:
    admin: admin
    password: admin
```

Start the LocalNet:

```bash
dnm start
```

Check status and endpoints:

```bash
dnm status
dnm env
dnm credentials
```

Stop or destroy it:

```bash
dnm stop
dnm destroy --force
```

`stop` keeps the containers and the PostgreSQL volume, so a later `start` resumes in seconds.
`destroy` removes containers, networks, and volumes; without `--force`, it asks for confirmation.
Nothing is written to your host filesystem during a run, so there is no generated directory left
behind.

## CLI

```bash
dnm --help
dnm <command> --help
```

Commands:

| Command        | Description                                                        |
| -------------- | ------------------------------------------------------------------ |
| `start`        | Start LocalNet containers                                          |
| `stop`         | Stop all containers gracefully                                     |
| `status`       | Show container state and health                                    |
| `destroy`      | Remove containers, networks, and volumes                           |
| `init`         | Create parties and users, upload `packages:` on a running LocalNet |
| `config`       | Generate `localnet.yaml` interactively                             |
| `parties`      | List parties across validators                                     |
| `packages`     | List packages known to each participant (built-ins too)            |
| `env`          | Show API URLs, auth config, and DSO party ID                       |
| `credentials`  | Show web UI login credentials                                      |
| `instances`    | List LocalNet instances (running, mixed or stopped)                |
| `entitlements` | List users with their rights                                       |
| `discovery`    | Run the multi-instance discovery HTTP server                       |

Only `start` accepts `--config <path>`. State commands attach to Docker containers through labels.
Without `--instance <id>` they pick the one running instance, else the one mixed (partly running)
instance (not for `init`, which needs a running one), else (for `status`, `env`, `credentials`) the
one stopped instance, and print a stderr notice when they fall back or ignore other instances; pass
`--instance <id>` when a tier holds several. `dnm config -y` overwrites an existing file after
saving it as `<file>.bak`.

`--timeout` units differ per command: `start --timeout` is in **milliseconds** (default `600000`),
while `stop --timeout` and `destroy --timeout` are in **seconds** (default `30`). The
[CLI reference](https://denex-io.github.io/denex-network-manager/reference/cli/) documents every
flag.

Useful options:

```bash
dnm config -y -o localnet.yaml
dnm start --instance demo
dnm start --skip-init
dnm start --skip-health-checks
dnm env --json
dnm env --shell
dnm credentials --json
```

## Web UIs And Credentials

Default ports use base port `5000`:

| URL                            | Service                       | Default login                                           |
| ------------------------------ | ----------------------------- | ------------------------------------------------------- |
| `http://sv.localhost:5080`     | Super Validator management UI | `sv` / `sv`                                             |
| `http://scan.localhost:5080`   | Scan explorer                 | `sv` / `sv` if prompted                                 |
| `http://wallet.localhost:5080` | SV wallet                     | `sv` / `sv`                                             |
| `http://wallet.localhost:5180` | Validator 1 wallet            | `validator_1-wallet-admin` / `validator_1-wallet-admin` |
| `http://wallet.localhost:5280` | Validator 2 wallet            | `validator_2-wallet-admin` / `validator_2-wallet-admin` |

For validator wallets the password equals the username. For custom validators, the wallet login is
the validator name with `-` replaced by `_`, plus `-wallet-admin` (`app` gives `app-wallet-admin`,
`my-val` gives `my_val-wallet-admin`). The plain validator name (`validator-1`) is a Keycloak user
but is not onboarded to the wallet. YAML-defined users also use `id` as the default password, but
are wallet-onboarded only if they set `primaryParty`; otherwise the wallet UI's self-onboarding
creates a new party, and `dnm credentials` marks them "not onboarded".

The `auth.keycloak.admin` and `auth.keycloak.password` values configure the persistent Keycloak
master realm admin. They are not validator wallet credentials. `dnm credentials` prints the
configured login (text footer, and a `master` entry in `--json` output).

## Configuration

The Super Validator is always created automatically. Configure only regular validators.

Minimal config:

```yaml
version: '1.0'
validators: 2
auth:
  keycloak:
    admin: admin
    password: admin
```

Detailed config:

```yaml
version: '1.0'
basePort: 6000

validators:
  - name: app
    parties:
      - hint: app-operator
        displayName: App Operator
    users:
      - id: app-operator
        primaryParty: app-operator
      - id: app-admin
        rights: [ParticipantAdmin]
  - name: users-val
    parties:
      - hint: alice
      - hint: bob
    users:
      - id: alice
        primaryParty: alice
      - id: bob
        primaryParty: bob
        parties:
          - hint: alice
            rights: [CanReadAs]

auth:
  keycloak:
    admin: admin
    password: admin
```

User rights are split into participant-wide rights and per-party rights:

- Participant-wide: `ParticipantAdmin`, `CanReadAsAnyParty`, `CanExecuteAsAnyParty`,
  `CanActAsAnyParty` (Splice 0.9.x and later; rejected when `spliceVersion` is older),
  `IdentityProviderAdmin`
- Per-party: `CanActAs`, `CanReadAs`, `CanExecuteAs`

`primaryParty` grants `CanActAs` on that party. Entries in `users[].parties` grant additional
per-party rights and default to `CanActAs` when `rights` is omitted. Party hints referenced by users
are auto-allocated if they are not listed under the validator's top-level `parties`.

Validator names must be lowercase (Keycloak lowercases usernames, so `App` would never
authenticate), unique, must not be `sv`, and must not map to the same Keycloak realm as another
validator (`ab` and `ab-` both become `Ab`). User ids must be lowercase for the same reason. There
is no cap on the validator count, but the highest port derived from `basePort` must stay at or below
65535, so a config such as 55 validators at `basePort: 60000` is rejected. Unknown keys (for example
a misspelt `basport`) are ignored with a warning, on stderr in the CLI; the value they would have
set falls back to its default.

Party hints supplied by users are normalized for Canton when needed. Validator operator party hints
are generated separately from validator names.

## Port Allocation

Ports use `basePort` with `+100` increments per validator:

| Service             | SV   | Validator 1 | Validator 2 |
| ------------------- | ---- | ----------- | ----------- |
| HTTP health         | 5000 | 5100        | 5200        |
| Ledger API          | 5001 | 5101        | 5201        |
| Admin API           | 5002 | 5102        | 5202        |
| Validator Admin API | 5003 | 5103        | 5203        |
| gRPC                | 5061 | 5161        | 5261        |
| JSON API            | 5075 | 5175        | 5275        |
| Web UI              | 5080 | 5180        | 5280        |
| Keycloak            | 5082 | -           | -           |

SV-only internal ports also follow `basePort`: mediator admin +7, sequencer public +8, sequencer
admin +9, Scan admin +12, SV admin +14, sequencer gRPC health +62, mediator gRPC health +63. Scan
admin and SV admin are published on the same number. +13 and +64 are reserved for the splice and
canton Prometheus reporters; no reporter is configured, so nothing listens on them.

With `basePort: 6000`, the same layout starts at `6000`, `6100`, `6200`, and so on.

## SDK Usage

Use `@denex/network-manager/sdk` for the common surface:

```typescript
import { LocalNet, LocalNetBuilder } from '@denex/network-manager/sdk';

const net = await LocalNet.fromConfig('./localnet.yaml', {
  instanceId: 'demo',
});

await net.start();

const env = await net.getEnvironment();
const credentials = await net.getCredentials();
// Each party once, tagged with the validator whose participant hosts it.
const parties = await net.getParties();
const appParties = await net.getParties('app'); // only parties hosted on 'app'

await net.stop();
```

Build config in code:

```typescript
const config = LocalNetBuilder.create()
  .addValidator('app', {
    parties: ['app-operator'],
    users: [{ id: 'app-operator', primaryParty: 'app-operator' }],
  })
  .addValidator('users-val', { parties: ['alice', 'bob'] })
  .withBasePort(6000)
  .withAuth('admin', 'admin')
  .build();

const net = await LocalNet.fromConfig(config);
await net.start();
```

Attach to a running instance without a config file:

```typescript
const net = await LocalNet.fromInstanceId('demo');
const status = await net.status();
const snapshot = await net.getSnapshot();
```

Create users and upload DARs after startup:

```typescript
await net.createUser('alice', 'users-val', {
  primaryParty: 'alice',
  parties: [{ hint: 'bob', rights: ['CanReadAs'] }],
});

await net.uploadDar('./my-app.dar'); // all validators; Canton rejects invalid DARs
await net.uploadDar('./my-app.dar', ['app', 'users-val']);

const packages = await net.getPackages(); // [{ packageId, validators: ['sv', 'app', ...] }]
```

Per-validator queries (`getParties()`, `getPackages()`, `getUsersWithRights()`) return the reachable
participants' results and report each unreachable one through `LocalNetOptions.onWarning` (default
`console.warn`); they throw if no participant responds. With a validator name they throw for an
unknown or unreachable validator. `getSnapshot()` is best-effort: it returns empty `parties` and
`packages` when no participant responds and omits an unreachable validator's users with a warning. A
hint passed to `createUser` resolves only against parties hosted on that user's validator; a hint
hosted only elsewhere is allocated afresh there, with the same hint but a different party id.

> **Note:** DAR packages listed in the `packages:` config field are uploaded at the end of
> initialization, so `dnm start` uploads them and `dnm init` uploads them again (re-uploading an
> existing DAR is expected to be a no-op). A relative `dar` resolves against the config file's
> directory, then the current directory; with the SDK pass `configDir` in the options when you give
> `LocalNet` a config object. `uploadTo` lists `sv` and/or validator names and defaults to all of
> them. A missing DAR stops a fresh start before anything is created; on resume, and for any failed
> upload, you get a warning and the start continues. `--skip-init` / `skipInitialization` skip the
> upload. Call `net.uploadDar(path)` to upload at any other time.

`createUser` provisions the ledger user, Keycloak user, and wallet onboarding. It is idempotent per
side, so retries converge after partial failures.

Advanced users can import the full API from `@denex/network-manager`, including `CantonClient`,
`ValidatorAdminClient`, generators, schemas, Docker helpers, and discovery utilities.

Wrapping an instance in a one-command dev stack for your own application — reusing a live instance,
connecting per participant, waiting for readiness, and serving a UI per validator — is covered in
[Building a dev stack](https://denex-io.github.io/denex-network-manager/guides/dev-stack/), with a
runnable version in [`examples/dev-stack`](examples/dev-stack/main.ts).

## SDK Quick Start

```typescript
import { LocalNet, LocalNetBuilder } from '@denex/network-manager/sdk';

const config = LocalNetBuilder.create()
  .withValidators(1)
  .build();

const net = await LocalNet.fromConfig(config);

await net.start({ onProgress: console.log });
const env = await net.getEnvironment();
console.log(env.validators.sv.endpoints);
await net.destroy();
```

`LocalNetBuilder` has a private constructor, so use `LocalNetBuilder.create()` rather than `new`.
`build()` returns a config, not a running instance — pass it to `LocalNet.fromConfig()`.

## Discovery Server

The discovery server is a separate foreground process for querying running instances over HTTP. It
is not started from `localnet.yaml`; the `discovery` config field is deprecated.

```bash
dnm discovery serve --port 3100 --host 127.0.0.1
```

Useful routes:

- `GET /health`
- `GET /instances`
- `GET /instances/:id/status`
- `GET /instances/:id/env`
- `GET /instances/:id/parties` (200 with `failures` on partial results, 503 if no participant
  responds)
- `GET /instances/:id/packages` (200 with `failures` on partial results, 503
  `{ error: 'Could not list packages', detail, instanceId }` if no participant responds)
- `GET /instances/:id/snapshot`

Example:

```bash
curl http://127.0.0.1:3100/instances
curl http://127.0.0.1:3100/instances/demo/env
```

## Troubleshooting

Container names are prefixed with the instance ID (default: `default`). Use `dnm status` to list
running container names.

**502 Bad Gateway on API routes:** the `splice` container is likely crash-looping. Check
`docker logs default-splice` for fatal errors. A bad validator config can take all Splice APIs
offline because SV, Scan, and validator apps run in one process.

**401 Unauthorized from wallet APIs:** verify Keycloak realm names. Validator realm names are
title-cased from validator names, for example `validator-1` becomes `Validator1` and
`alice-validator` becomes `AliceValidator`. Check `docker logs default-keycloak` for realm import
errors.

**Web UI loads but spins forever:** the static UI is reachable but the backend API is unhealthy or
unreachable. Check `dnm status` and the relevant container logs.

**Splice reports "Node name is too long":** use shorter validator names. Splice limits generated
node names to 30 characters and the validator backend appends `-validator_backend` (18 characters),
so the config schema rejects validator names longer than 12 characters up front.

## Development

Working from a source checkout requires [Deno 2.0+](https://deno.com).

```bash
# Run CLI from source
deno task cli start

# Type-check, lint, test
deno task check
deno task lint
deno task test:unit
deno task test:smoke
```

Integration tests require Docker and may start containers. Unit tests do not require Docker.

Useful development references are upstream, not vendored here:

- Splice: https://github.com/canton-network/splice
- Canton Network Quickstart: https://github.com/digital-asset/cn-quickstart

If you need local checkouts, clone them under `.references/`:

```bash
mkdir -p .references
git clone https://github.com/canton-network/splice .references/splice
git clone https://github.com/digital-asset/cn-quickstart .references/cn-quickstart
```

`.references/` is ignored by git.

## License

Copyright Cumberland Applications LLC 2026. Licensed under the
[Apache License, Version 2.0](./LICENSE).

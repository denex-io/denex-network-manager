---
title: Installation
description: Install the dnm CLI or the @denex/network-manager SDK, and what each runtime requires.
---

## Requirements

- Docker running locally. A LocalNet with the SV and 2 validators uses about 3.2 GB of Docker
  memory at idle, and more as you upload DARs (measured with 7.75 GB given to Docker).
- Nothing else for the pre-compiled `dnm` binary, or Deno 2.0+ to run the CLI from source
- dpm 1.0.14 or later (per DA's docs) for the [dpm component](#dpm-component); verified on 1.0.22
- Deno 2.0+, Node.js 18+, or Bun for the SDK/API layer

The CLI source is Deno-only because it uses Cliffy and `Deno.*` APIs. The SDK and low-level API use
`node:` built-ins and are intended to work on Deno, Node.js, and Bun.

:::caution[Bun caveat]
Bun does not support Docker Unix sockets reliably through `node:http`. If you use the SDK from Bun,
configure Docker to listen on a TCP socket.
:::

:::note[Splice version]
This release runs Splice 0.9.4 (Canton 3.6.4) by default. To run another release, set
`spliceVersion` in the config or call `LocalNetBuilder.withSpliceVersion()`; see
[Splice version](/denex-network-manager/reference/configuration/#splice-version). From the SDK,
pass `images` in the `LocalNetOptions` given to `LocalNet.fromConfig()` to override individual
images, keyed by component (for example `splice` or `canton`).
:::

## CLI

Install the pre-compiled `dnm` binary. No Deno required:

```bash
curl -fsSL https://raw.githubusercontent.com/denex-io/denex-network-manager/main/install.sh | sh
```

This installs to `~/.dnm/bin` and verifies the download against the release checksums. Set
`DNM_INSTALL_DIR` to install elsewhere, or `DNM_VERSION` (for example `v0.1.0`) to pin a version.

The installer does not change your `PATH`. If its directory is not on `PATH`, it ends by printing
the line to run, with your install directory spelled out:

```bash
export PATH="$HOME/.dnm/bin:$PATH"
```

That lasts for the current shell. To make it permanent, add that line to your shell profile
(`~/.zshrc`, `~/.bashrc`, or equivalent). If you set `DNM_INSTALL_DIR`, use that directory instead
of `$HOME/.dnm/bin`. Then check that your shell finds `dnm`:

```bash
dnm --version
```

Prefer not to pipe a script to your shell? Download the archive for your platform from the
[latest release](https://github.com/denex-io/denex-network-manager/releases/latest), verify it
against `SHA256SUMS`, then extract `dnm` onto your `PATH`. Builds are provided for Linux x64/arm64,
macOS x64/arm64, and Windows x64 (`dnm-win-x64.zip`).

`install.sh` runs on Linux and macOS only. On Windows it stops and points you to the release page,
so install by hand: download `dnm-win-x64.zip` from the
[latest release](https://github.com/denex-io/denex-network-manager/releases/latest), verify it
against `SHA256SUMS`, extract `dnm.exe` into a directory on your `PATH`, and check it with
`dnm --version`.

Or run from source (requires Deno 2.0+ and a repo checkout):

```bash
deno install --global --allow-all --config deno.json --name dnm src/cli/mod.ts
```

## dpm component

In a Daml project that uses DA's `dpm`, add dnm as a dpm component and run it as `dpm netman`.
`dpm netman <command>` runs `dnm <command>` from your project directory, so every command on the
[CLI reference](/denex-network-manager/reference/cli/) works with `dpm netman` in front. This needs
dpm 1.0.14 or later (per DA's docs) and was verified on dpm 1.0.22. Check your version:

```bash
dpm --version
```

From the directory that holds your `daml.yaml`, add the component. dpm downloads the binary for
your platform and adds the entry to `daml.yaml`:

```bash
dpm add component oci://ghcr.io/denex-io/denex-network-manager:latest
```

To declare it by hand instead, list it under `components:` in `daml.yaml`:

```yaml
components:
  - oci://ghcr.io/denex-io/denex-network-manager:latest
```

Then install the project's components:

```bash
dpm install
```

To pin a release rather than take the newest, put its version in place of `latest`, for example
`oci://ghcr.io/denex-io/denex-network-manager:<version>`. Versions are listed on the
[releases page](https://github.com/denex-io/denex-network-manager/releases). In both forms dpm
rewrites the line to the exact build it installed, which keeps the project on that build until you
update:

```yaml
components:
  - oci://ghcr.io/denex-io/denex-network-manager:latest@sha256:<digest> # <version>
```

Write a `localnet.yaml` with every default and start a LocalNet:

```bash
dpm netman config -y
dpm netman start
```

The command is `netman` rather than `localnet` so that it can sit next to canton-devkit's
`dpm localnet` in the same project: dpm refuses a project in which two components define the same
command. The help text says `dnm`, because it is the same binary.

To update, run `dpm add component` again with the new version, or with `latest`. It replaces the
existing entry and installs that build:

```bash
dpm add component oci://ghcr.io/denex-io/denex-network-manager:<new-version>
```

## SDK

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

`@denex/network-manager/sdk` is the curated surface. The full API — including `CantonClient`,
`ValidatorAdminClient`, generators, schemas, Docker helpers, and discovery utilities — is available
from `@denex/network-manager`.

## Next

[Quick start](/denex-network-manager/start/quick-start/) brings up a network in two commands.

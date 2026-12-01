# Releasing the dpm component

Every release tag publishes the CLI as a dpm component,
`oci://ghcr.io/denex-io/denex-network-manager:<version>` (plus `latest` for a final release), from
the `dpm-component` job in `.github/workflows/publish.yml`. The `dpm-component-public` job then
pulls it with no credentials. Most of that needs nothing from you. The first release does: a new
ghcr package is private, and only a person can make it public.

The packaging itself is `scripts/dpm_component.ts` (`deno task dpm:component --help`).

## Before the first release

1. **The first push to ghcr must come from CI, from `publish.yml` on a release tag.** A package
   pushed by a workflow with `GITHUB_TOKEN` is linked to the workflow's repository automatically,
   and that link is what lets later releases push to it. If the first push comes from anywhere else
   (a laptop, a personal access token), the package is created unlinked, and GitHub's docs say
   `GITHUB_TOKEN` then "will not have permission to push the package". So do not run
   `deno task dpm:component publish --registry ghcr.io/denex-io` by hand before the first release.
   Running it with `--dry-run`, or against a local registry, is fine.
2. **An org owner checks that denex-io allows public packages:** organization Settings, then
   Packages, then "Package Creation", which decides the visibilities members may give packages. If
   Public is not enabled there, enable it, or step 4 may not offer it.

## The first release

3. Push the tag as usual. `dpm-component` publishes the package, and `dpm-component-public` fails:

   ```text
   ghcr.io/denex-io/denex-network-manager:<version> is not anonymously pullable (HTTP 401).
   ```

   That failure is expected, and correct: at this point every user's `dpm install` would fail the
   same way. The GitHub release and the npm package are already published by then.
4. **An org owner makes the package public.** From the denex-io organization page, open Packages,
   then `denex-network-manager`, then Package settings. At the bottom, under "Danger Zone", choose
   Change visibility, then Public, type the package name, and confirm. There is no API for this; the
   GitHub REST API can only read a package's visibility. GitHub's docs: "Once you make a package
   public, you cannot make it private again."
5. While in Package settings, confirm the package shows `denex-io/denex-network-manager` as its
   linked repository. If it does not, step 1 was skipped; link it there and add the repository under
   "Manage Actions access" with the Write role.
6. Re-run only the failed `Check dpm Component Is Public` job. It publishes nothing; it repeats the
   anonymous pull and should now pass.
7. Install it the way an outside user does: with no credentials at all. dpm sends Docker's
   credentials by default, and a machine logged in to ghcr.io (Docker Desktop's credential store
   usually is) can read private packages, so a plain `dpm add component` there passes while every
   outside user's fails. Setting `DPM_REGISTRY_AUTH` alone is not enough: on dpm 1.0.22,
   `dpm add component` reads Docker's credentials for its first request even when it is set. So
   point `DPM_REGISTRY_AUTH` at a file containing `{}` and `DOCKER_CONFIG` at an empty directory, or
   use a machine that has never logged in to ghcr.io. Run this in a new shell, since it exports
   both:

   ```bash
   cd "$(mktemp -d)"
   echo '{}' > empty-auth.json
   mkdir docker-config
   printf 'name: dnm-dpm-check\nversion: 0.1.0\nsource: .\ndependencies: []\n' > daml.yaml
   export DPM_REGISTRY_AUTH="$PWD/empty-auth.json" DOCKER_CONFIG="$PWD/docker-config" DPM_HOME="$PWD/dpm-home"
   dpm add component oci://ghcr.io/denex-io/denex-network-manager:latest
   dpm netman --version
   ```

   The last command prints `dnm <version>`. While the package is still private, `dpm add component`
   fails instead, with `response status code 401` from `https://ghcr.io/token`. Checked on dpm
   1.0.22 against a private ghcr package: with both variables set it fails this way, and with only
   `DPM_REGISTRY_AUTH` set `dpm add component` read the package with the machine's login. The same
   check without dpm, which never sends credentials:

   ```bash
   deno task dpm:component verify-public ghcr.io/denex-io/denex-network-manager:<version>
   ```

## Every release

- `dpm-component-public` runs after every publish and fails the release if the package stops being
  anonymously pullable or is missing a platform.
- dpm will not replace a version that is already published: it skips the push, exits 0, and still
  moves `latest`. The script then compares the published version's binaries with this release's,
  using the sha256 of each platform's binary that it records as `io.denex.dnm.sha256.<os>-<arch>`
  annotations when it publishes. Re-running `dpm-component` for the same release passes. A release
  whose tag was moved to new binaries fails with "v<version> on <ref> has different binaries than
  this release; publish a new version": npm and the GitHub release would ship the new build while
  the component kept the old one. Fix that with a new version, not by moving the tag. Layer digests
  cannot show this, because dpm's tarball of `bin/` includes file times and differs on every
  publish.
- dpm in CI is pinned by version and sha256 (`DPM_VERSION`, `DPM_LINUX_SHA256` in `publish.yml`).
  Bump both together, from the release's `dpm-<version>-checksums.txt`.

## Sources

- GitHub,
  [Configuring a package's access control and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility):
  new packages are private; a linked package inherits "the access permissions (but not the
  visibility)" of its repository; the Danger Zone steps; public is irreversible.
- GitHub,
  [Working with the Container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry):
  a workflow's repository is linked automatically; `GITHUB_TOKEN` cannot push to a package pushed
  earlier but not connected.
- GitHub, [REST API endpoints for packages](https://docs.github.com/en/rest/packages/packages): no
  endpoint changes visibility.
- dpm 1.0.22 (`github.com/digital-asset/dpm`, tag `1.0.22`): `pkg/publish/publish.go` skips an
  existing index; `pkg/assistantconfig/assistantremote/remote.go` falls back to Docker's credentials
  when `DPM_REGISTRY_AUTH` is unset; `cmd/dpm/cmd/add/component/component.go` passes no auth path
  for its first manifest request, so that request always uses Docker's credentials.

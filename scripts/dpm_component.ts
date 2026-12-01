// SPDX-License-Identifier: Apache-2.0
// Copyright Cumberland Applications LLC 2026
//
// Packages the dnm release archives as a dpm component, `dpm netman`, and publishes it with
// `dpm publish component`. It runs the same way on a developer's machine and in publish.yml.
//
//   deno task dpm:component assemble --dist <dir> --version <semver> [--out <dir>]
//   deno task dpm:component publish --dist <dir> --version <semver> --registry <host[/namespace]>
//       [--name denex-network-manager] [--out <dir>] [--no-latest] [--dry-run] [--insecure]
//       [--auth <file>] [--git-info]
//   deno task dpm:component verify-public <registry>/<name>:<tag> [--insecure] [--platform <os/arch>]
//
// <dist> holds the release archives as publish.yml builds them and the GitHub release ships them
// (dnm-<os>-<arch>.tar.gz, dnm-win-x64.zip) plus SHA256SUMS. `gh release download v<version>`
// produces one. Assembling needs `tar` and `unzip`. Publishing needs dpm 1.0.14 or later on PATH
// (per DA's docs) and, unless --dry-run, credentials for the registry in Docker's config.json or the
// file given with --auth.
//
// The per-platform layout and the manifest template follow canton-devkit's
// scripts/assemble-dpm-component.sh and packaging/component.yaml.tmpl. The anonymous pull check
// follows its .github/workflows/e2e-test-dpm-installation.yml.

import { Command } from '@cliffy/command';

/** One platform the component ships for. */
export interface Platform {
  /** Release archive publish.yml builds for the platform. */
  archive: string;
  /** `deno compile --target` triple publish.yml builds it with. */
  denoTarget: string;
  /** dpm's platform name. dpm uses Go's GOOS/GOARCH and matches it against runtime.GOOS/GOARCH. */
  dpm: string;
  /** Directory of the platform under the assembled component root. */
  dir: string;
  /** Path of the binary inside the platform directory, as component.yaml names it. */
  binary: string;
}

/** The five binaries publish.yml compiles. test/unit/dpm_component_test.ts holds the two in step. */
export const PLATFORMS: readonly Platform[] = [
  {
    archive: 'dnm-linux-x64.tar.gz',
    denoTarget: 'x86_64-unknown-linux-gnu',
    dpm: 'linux/amd64',
    dir: 'linux-amd64',
    binary: 'bin/dnm',
  },
  {
    archive: 'dnm-linux-arm64.tar.gz',
    denoTarget: 'aarch64-unknown-linux-gnu',
    dpm: 'linux/arm64',
    dir: 'linux-arm64',
    binary: 'bin/dnm',
  },
  {
    archive: 'dnm-darwin-x64.tar.gz',
    denoTarget: 'x86_64-apple-darwin',
    dpm: 'darwin/amd64',
    dir: 'darwin-amd64',
    binary: 'bin/dnm',
  },
  {
    archive: 'dnm-darwin-arm64.tar.gz',
    denoTarget: 'aarch64-apple-darwin',
    dpm: 'darwin/arm64',
    dir: 'darwin-arm64',
    binary: 'bin/dnm',
  },
  {
    archive: 'dnm-win-x64.zip',
    denoTarget: 'x86_64-pc-windows-msvc',
    dpm: 'windows/amd64',
    dir: 'windows-amd64',
    // dpm stats the literal path in component.yaml and does not append .exe.
    binary: 'bin/dnm.exe',
  },
];

/** The command the component registers: `dpm netman`. canton-devkit registers `localnet`. */
export const COMPONENT_COMMAND: string = 'netman';

/**
 * dpm's built-in commands at 1.0.22 (pkg/builtincommand/builtincommand.go), which a component
 * command may not shadow, plus cobra's `help` and `completion`.
 */
export const DPM_BUILTIN_COMMANDS: readonly string[] = [
  'versions',
  'version',
  'update',
  'bootstrap',
  'install',
  'uninstall',
  'component',
  'repo',
  'resolve',
  'login',
  'publish',
  'tags',
  'add',
  'help',
  'completion',
];

/** DA's docs: "available in DPM version 1.0.14 or later (or bundled with SDK 3.5 or later)". */
export const MIN_DPM_VERSION = '1.0.14';

export const DEFAULT_NAME = 'denex-network-manager';
export const SOURCE_URL = 'https://github.com/denex-io/denex-network-manager';
export const BINARY_PATH_TOKEN = '@@BINARY_PATH@@';
const RELEASE_CHECKLIST = 'docs/dpm-component-release.md';

/**
 * OCI annotations on the index and on each platform manifest (dpm puts `-a` on both). GitHub shows
 * `description` and `licenses` on the package page; `source` names the repository. No value may
 * hold a comma: dpm parses `-a` as a cobra stringToString flag, which splits on commas.
 */
const ANNOTATIONS: Readonly<Record<string, string>> = {
  'org.opencontainers.image.source': SOURCE_URL,
  'org.opencontainers.image.description':
    'denex-network-manager (dnm) as a dpm component: dpm netman runs Canton LocalNets from one YAML file',
  'org.opencontainers.image.licenses': 'Apache-2.0',
};

const ROOT = new URL('../', import.meta.url);
const TEMPLATE = new URL('packaging/dpm/component.yaml.tmpl', ROOT);

// ── Names and versions ───────────────────────────────────────────────────────

const ARCHES: Readonly<Record<string, string>> = { x86_64: 'amd64', aarch64: 'arm64' };
const OSES: ReadonlyArray<[RegExp, string]> = [
  [/-unknown-linux-gnu$/, 'linux'],
  [/-apple-darwin$/, 'darwin'],
  [/-pc-windows-msvc$/, 'windows'],
];

/** The dpm platform a `deno compile --target` triple runs on. */
export function dpmPlatformForDenoTarget(target: string): string {
  const arch = ARCHES[target.split('-')[0]];
  const os = OSES.find(([pattern]) => pattern.test(target))?.[1];
  if (!arch || !os) throw new Error(`no dpm platform for deno target '${target}'`);
  return `${os}/${arch}`;
}

/** The dpm platform of the machine this runs on. */
function hostPlatform(): string {
  return `${Deno.build.os}/${ARCHES[Deno.build.arch] ?? Deno.build.arch}`;
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
}

const NUM = '(0|[1-9]\\d*)';
const PRE_ID = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)';
// Strict semver without build metadata: dpm wants a strict semver tag, and an OCI tag cannot hold `+`.
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?$`);

function parseSemver(version: string): Semver | undefined {
  const m = SEMVER.exec(version);
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] };
}

function compareSemver(a: Semver, b: Semver): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === undefined) return 1;
  if (b.prerelease === undefined) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

function releaseVersion(version: string): Semver {
  const parsed = parseSemver(version);
  if (!parsed) {
    throw new Error(
      `version '${version}' is not MAJOR.MINOR.PATCH[-prerelease]: no leading v, and no +build, ` +
        'which an OCI tag cannot hold',
    );
  }
  return parsed;
}

const REGISTRY = /^[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/;
const NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

/** The version `dpm --version` prints, from its output (`version: 1.0.22`). */
export function parseDpmVersion(output: string): string {
  const m = /^version:\s*(\S+)/m.exec(output);
  if (!m) throw new Error(`could not read dpm's version from: ${output.trim()}`);
  return m[1];
}

/** Throws unless `version` is dpm 1.0.14 or later, the first with `dpm publish component`. */
export function checkDpmVersion(version: string): void {
  const have = parseSemver(version);
  const need = parseSemver(MIN_DPM_VERSION);
  if (!have || !need || compareSemver(have, need) < 0) {
    throw new Error(
      `dpm ${version} is too old: dpm publish component needs dpm ${MIN_DPM_VERSION} or later`,
    );
  }
}

// ── Manifest ─────────────────────────────────────────────────────────────────

export function readTemplate(): Promise<string> {
  return Deno.readTextFile(TEMPLATE);
}

/** component.yaml for one platform: the template with its binary path filled in. */
export function renderManifest(template: string, binaryPath: string): string {
  if (!template.includes(BINARY_PATH_TOKEN)) {
    throw new Error(`the component template has no ${BINARY_PATH_TOKEN} to replace`);
  }
  return template.replaceAll(BINARY_PATH_TOKEN, binaryPath);
}

// ── Publish arguments ────────────────────────────────────────────────────────

export interface PublishOptions {
  /** Registry host and namespace, without a scheme: `ghcr.io/denex-io`, `localhost:5055`. */
  registry: string;
  /** Repository name under the registry: `denex-network-manager`. */
  name: string;
  version: string;
  /** Root holding one assembled directory per platform. */
  componentDir: string;
  /** Also tag `latest`. Never for a prerelease. */
  latest: boolean;
  dryRun: boolean;
  /** Use http instead of https, for a local registry. */
  insecure: boolean;
  /** Stamp git.commit (and git.tag) annotations from the repository checkout. */
  gitInfo: boolean;
  /** Docker-style auth config for the registry; dpm defaults to Docker's. */
  auth?: string;
  /** sha256 of each platform's binary, by platform dir, recorded as annotations. */
  binaries?: Readonly<Record<string, string>>;
}

/**
 * Annotation prefix recording each platform binary's sha256. The layer digests cannot show whether
 * a published version holds the same binaries: dpm 1.0.22 tars `bin/` with file times in it
 * (oras-go's file store without TarReproducible), so the same binary gives a new digest each time.
 */
const BINARY_DIGEST = 'io.denex.dnm.sha256.';

/**
 * The platform dirs whose binary digest in a published index's `annotations` is missing or differs
 * from `binaries`. Empty means the published version holds exactly these binaries.
 */
export function changedBinaries(
  annotations: Readonly<Record<string, string>> | undefined,
  binaries: Readonly<Record<string, string>>,
): string[] {
  return PLATFORMS.map((p) => p.dir).filter((dir) =>
    annotations?.[`${BINARY_DIGEST}${dir}`] !== binaries[dir]
  );
}

function noComma(value: string, what: string): string {
  if (value.includes(',')) {
    throw new Error(`${what} '${value}' has a comma, which dpm's flag parsing would split on`);
  }
  return value;
}

/** The arguments to `dpm` that publish the assembled component. Validates every input. */
export function buildPublishArgs(opts: PublishOptions): string[] {
  const version = releaseVersion(opts.version);
  if (!REGISTRY.test(opts.registry)) {
    throw new Error(
      `registry '${opts.registry}' is not a host[:port][/namespace] without a scheme or trailing /`,
    );
  }
  if (!NAME.test(opts.name)) {
    throw new Error(`name '${opts.name}' is not a lowercase OCI repository name`);
  }
  const root = noComma(opts.componentDir, 'component dir').replace(/\/+$/, '');

  const args = ['publish', 'component', `oci://${opts.registry}/${opts.name}:${opts.version}`];
  for (const p of PLATFORMS) args.push('-p', `${p.dpm}=${root}/${p.dir}`);
  for (const [key, value] of Object.entries(ANNOTATIONS)) {
    args.push('-a', `${key}=${noComma(value, 'annotation')}`);
  }
  for (const p of PLATFORMS) {
    const sha = opts.binaries?.[p.dir];
    if (sha) args.push('-a', `${BINARY_DIGEST}${p.dir}=${sha}`);
  }
  if (opts.gitInfo) args.push('--include-git-info');
  if (opts.auth) args.push('--auth', noComma(opts.auth, 'auth file'));
  if (opts.insecure) args.push('--insecure');
  if (opts.dryRun) args.push('--dry-run');
  if (opts.latest && version.prerelease === undefined) args.push('--extra-tags', 'latest');
  return args;
}

// ── Assemble ─────────────────────────────────────────────────────────────────

export interface AssembleOptions {
  /** Directory of release archives and SHA256SUMS. */
  dist: string;
  /** Directory to assemble into. Must be empty or not exist. */
  out: string;
  /** The version the binaries must report. */
  version: string;
  log?: (message: string) => void;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

async function isEmptyDir(path: string): Promise<boolean> {
  for await (const _ of Deno.readDir(path)) return false;
  return true;
}

async function sha256Hex(path: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await Deno.readFile(path));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readChecksums(dist: string): Promise<Map<string, string>> {
  const path = `${dist}/SHA256SUMS`;
  if (!await exists(path)) {
    throw new Error(
      `${path} is missing. Create it with: (cd ${dist} && shasum -a 256 dnm-*.tar.gz dnm-*.zip > SHA256SUMS)`,
    );
  }
  const sums = new Map<string, string>();
  for (const line of (await Deno.readTextFile(path)).split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (m) sums.set(m[2], m[1]);
  }
  return sums;
}

async function run(cmd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const out = await new Deno.Command(cmd, { args, env, stdout: 'piped', stderr: 'piped' }).output();
  const decode = (b: Uint8Array) => new TextDecoder().decode(b);
  if (!out.success) {
    throw new Error(`${cmd} ${args.join(' ')} failed: ${decode(out.stderr).trim()}`);
  }
  return decode(out.stdout);
}

async function extractBinary(archive: string, binaryName: string, dest: string): Promise<void> {
  const stage = await Deno.makeTempDir({ prefix: 'dnm-dpm-extract-' });
  try {
    if (archive.endsWith('.zip')) await run('unzip', ['-q', archive, '-d', stage]);
    else await run('tar', ['-xzf', archive, '-C', stage]);
    const extracted = `${stage}/${binaryName}`;
    if (!await exists(extracted)) throw new Error(`${archive} does not contain ${binaryName}`);
    await Deno.copyFile(extracted, dest);
    await Deno.chmod(dest, 0o755);
  } finally {
    await Deno.remove(stage, { recursive: true });
  }
}

/**
 * Lays out one directory per platform under `out`, each holding component.yaml, LICENSE, NOTICE
 * and bin/dnm (bin/dnm.exe on Windows), from the release archives in `dist`. Checks every archive
 * against SHA256SUMS first, and that the binary for this machine's platform reports `version`.
 * Returns each binary's sha256, by platform dir.
 */
export async function assemble(
  opts: AssembleOptions,
): Promise<{ out: string; binaries: Record<string, string> }> {
  const log = opts.log ?? (() => {});
  releaseVersion(opts.version);
  const outExisted = await exists(opts.out);
  if (outExisted && !await isEmptyDir(opts.out)) {
    throw new Error(`${opts.out} is not empty; give an empty or new directory`);
  }

  const sums = await readChecksums(opts.dist);
  for (const p of PLATFORMS) {
    const path = `${opts.dist}/${p.archive}`;
    if (!await exists(path)) {
      throw new Error(`missing release archive ${p.archive} in ${opts.dist}`);
    }
    const want = sums.get(p.archive);
    if (!want) throw new Error(`${p.archive} is not listed in ${opts.dist}/SHA256SUMS`);
    if (await sha256Hex(path) !== want) {
      throw new Error(`checksum mismatch for ${p.archive} against ${opts.dist}/SHA256SUMS`);
    }
  }

  const template = await readTemplate();
  const binaries: Record<string, string> = {};
  await Deno.mkdir(opts.out, { recursive: true });
  try {
    for (const p of PLATFORMS) {
      const dir = `${opts.out}/${p.dir}`;
      await Deno.mkdir(`${dir}/bin`, { recursive: true });
      const binaryName = p.binary.slice('bin/'.length);
      await extractBinary(`${opts.dist}/${p.archive}`, binaryName, `${dir}/${p.binary}`);
      binaries[p.dir] = await sha256Hex(`${dir}/${p.binary}`);
      await Deno.writeTextFile(`${dir}/component.yaml`, renderManifest(template, p.binary));
      await Deno.copyFile(new URL('LICENSE', ROOT), `${dir}/LICENSE`);
      await Deno.copyFile(new URL('NOTICE', ROOT), `${dir}/NOTICE`);
      log(`assembled ${p.dpm} -> ${dir}`);
    }

    const host = PLATFORMS.find((p) => p.dpm === hostPlatform());
    if (host) {
      const binary = `${opts.out}/${host.dir}/${host.binary}`;
      const reported = (await run(binary, ['--version'], { NO_COLOR: '1' })).trim();
      if (reported !== `dnm ${opts.version}`) {
        throw new Error(
          `${host.binary} for ${host.dpm} reports '${reported}', expected 'dnm ${opts.version}'`,
        );
      }
      log(`${host.dpm} binary reports '${reported}'`);
    }
  } catch (e) {
    // Remove only what this run created: `out` was new, or empty when it started.
    if (outExisted) {
      for (const p of PLATFORMS) {
        await Deno.remove(`${opts.out}/${p.dir}`, { recursive: true }).catch(() => {});
      }
    } else {
      await Deno.remove(opts.out, { recursive: true }).catch(() => {});
    }
    throw e;
  }
  return { out: opts.out, binaries };
}

// ── Publish ──────────────────────────────────────────────────────────────────

async function dpmVersion(): Promise<string> {
  try {
    return parseDpmVersion(await run('dpm', ['--version']));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      throw new Error(
        `dpm is not on PATH. Install dpm ${MIN_DPM_VERSION} or later from https://github.com/digital-asset/dpm/releases`,
      );
    }
    throw e;
  }
}

/**
 * What a successful `dpm publish component` did, from its stdout. dpm 1.0.22 exits 0 without
 * pushing when the version's index already exists in the registry (pkg/publish/publish.go).
 */
export function publishOutcome(
  output: string,
  dryRun: boolean,
): 'dry-run' | 'already-published' | 'pushed' {
  if (dryRun) return 'dry-run';
  if (output.includes("skipped pushing because component's index already exists in remote")) {
    return 'already-published';
  }
  return 'pushed';
}

export interface PublishCommandOptions extends Omit<PublishOptions, 'componentDir'> {
  dist: string;
  /** Where to assemble. A temporary directory, removed afterwards, if not given. */
  out?: string;
}

async function publish(opts: PublishCommandOptions): Promise<void> {
  const scratch = opts.out ? undefined : await Deno.makeTempDir({ prefix: 'dnm-dpm-component-' });
  const componentDir = opts.out ?? `${scratch}/component`;
  try {
    // Validate the arguments before spending time on the archives.
    buildPublishArgs({ ...opts, componentDir });
    const version = await dpmVersion();
    checkDpmVersion(version);
    console.log(`dpm ${version}`);

    const { binaries } = await assemble({
      dist: opts.dist,
      out: componentDir,
      version: opts.version,
      log: console.log,
    });
    const args = buildPublishArgs({ ...opts, componentDir, binaries });

    console.log(`dpm ${args.join(' ')}`);
    // From the repository root, so --include-git-info reads this checkout's git state. stdout is
    // passed through as it arrives and kept, to tell a push from a skip.
    const child = new Deno.Command('dpm', { args, cwd: ROOT, stdout: 'piped', stderr: 'inherit' })
      .spawn();
    let output = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      await Deno.stdout.write(chunk);
      output += decoder.decode(chunk, { stream: true });
    }
    const status = await child.status;
    if (!status.success) throw new Error(`dpm publish component failed (exit ${status.code})`);
    const ref = `${opts.registry}/${opts.name}:${opts.version}`;
    switch (publishOutcome(output, opts.dryRun)) {
      case 'dry-run':
        console.log(`dry run passed for ${ref}; nothing was pushed`);
        break;
      case 'already-published': {
        // dpm keeps what is there. That is right for a re-run, and wrong if the version's tag was
        // moved to new binaries: npm and the GitHub release would ship them, and this would not.
        const index = await fetchIndex(ref, { insecure: opts.insecure });
        const changed = changedBinaries(index.annotations, binaries);
        if (changed.length > 0) {
          throw new Error(
            `v${opts.version} on ${ref} has different binaries than this release; publish a new ` +
              `version. (Binary digests that differ or are missing: ${changed.join(', ')}.)`,
          );
        }
        console.log(
          `${ref} was already published with these same binaries; dpm pushed nothing new.`,
        );
        break;
      }
      case 'pushed':
        console.log(`published ${ref}`);
    }
  } finally {
    if (scratch) await Deno.remove(scratch, { recursive: true });
  }
}

// ── Anonymous pull check ─────────────────────────────────────────────────────

export interface Ref {
  registry: string;
  repository: string;
  tag: string;
}

/** `[oci://]<registry>/<repository>:<tag>`. */
export function parseRef(ref: string): Ref {
  const bare = ref.replace(/^oci:\/\//, '');
  const slash = bare.indexOf('/');
  if (slash < 0) throw new Error(`ref '${ref}' has no repository: give <registry>/<name>:<tag>`);
  const colon = bare.lastIndexOf(':');
  if (colon < bare.lastIndexOf('/')) {
    throw new Error(`ref '${ref}' has no tag: give <registry>/<name>:<tag>`);
  }
  return {
    registry: bare.slice(0, slash),
    repository: bare.slice(slash + 1, colon),
    tag: bare.slice(colon + 1),
  };
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface VerifyOptions {
  /** Use http, for a local registry. */
  insecure?: boolean;
  /** Platforms the index must list; the five dnm ships by default. */
  platforms?: readonly string[];
  fetch?: FetchFn;
}

function notPublic(ref: string, status: number): Error {
  return new Error(
    `${ref} is not anonymously pullable (HTTP ${status}). A new ghcr package is private until an ` +
      `org owner makes it public; see ${RELEASE_CHECKLIST}.`,
  );
}

/** An anonymous token for a `WWW-Authenticate: Bearer realm=…,service=…,scope=…` challenge. */
async function anonymousToken(f: FetchFn, ref: string, challenge: string, repository: string) {
  if (!/^Bearer\s/i.test(challenge)) throw notPublic(ref, 401);
  const params = new Map<string, string>();
  for (const m of challenge.matchAll(/(\w+)="([^"]*)"/g)) params.set(m[1], m[2]);
  const realm = params.get('realm');
  if (!realm) throw notPublic(ref, 401);
  const url = new URL(realm);
  const service = params.get('service');
  if (service) url.searchParams.set('service', service);
  url.searchParams.set('scope', params.get('scope') ?? `repository:${repository}:pull`);
  // No credentials, on purpose: this asks what anyone on the internet gets.
  const res = await f(url.toString());
  if (!res.ok) {
    await res.body?.cancel();
    throw notPublic(ref, res.status);
  }
  const body = await res.json() as { token?: string; access_token?: string };
  const token = body.token ?? body.access_token;
  if (!token) throw notPublic(ref, res.status);
  return token;
}

interface OciIndex {
  mediaType?: string;
  annotations?: Record<string, string>;
  manifests?: Array<{ platform?: { os?: string; architecture?: string } }>;
}

/** Fetches a component's OCI index the way an anonymous `dpm install` does: with no credentials. */
async function fetchIndex(
  ref: string,
  opts: { insecure?: boolean; fetch?: FetchFn } = {},
): Promise<OciIndex> {
  const f: FetchFn = opts.fetch ?? fetch;
  const { registry, repository, tag } = parseRef(ref);
  const url = `${opts.insecure ? 'http' : 'https'}://${registry}/v2/${repository}/manifests/${tag}`;
  const accept = 'application/vnd.oci.image.index.v1+json';

  let res = await f(url, { headers: { accept } });
  if (res.status === 401) {
    const challenge = res.headers.get('www-authenticate') ?? '';
    await res.body?.cancel();
    const token = await anonymousToken(f, ref, challenge, repository);
    res = await f(url, { headers: { accept, authorization: `Bearer ${token}` } });
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw notPublic(ref, res.status);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url}: HTTP ${res.status}`);
  }

  const index = await res.json() as OciIndex;
  if (index.mediaType !== accept) {
    throw new Error(`${ref} is not an OCI image index (mediaType ${index.mediaType})`);
  }
  return index;
}

/**
 * Fetches the component's OCI index with no credentials, and checks that it lists every platform
 * and carries the version annotation dpm installs by.
 */
export async function verifyPublic(
  ref: string,
  opts: VerifyOptions = {},
): Promise<{ version: string; platforms: string[] }> {
  const index = await fetchIndex(ref, opts);
  const platforms = (index.manifests ?? []).map((m) =>
    `${m.platform?.os}/${m.platform?.architecture}`
  );
  const missing = (opts.platforms ?? PLATFORMS.map((p) => p.dpm)).filter((p) =>
    !platforms.includes(p)
  );
  if (missing.length > 0) {
    throw new Error(`the index for ${ref} is missing platforms: ${missing.join(', ')}`);
  }
  const version = index.annotations?.['org.opencontainers.image.version'];
  if (!version) {
    throw new Error(`the index for ${ref} has no org.opencontainers.image.version annotation`);
  }
  return { version, platforms };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

const assembleCommand = new Command()
  .description('Lay out the per-platform component directories without publishing.')
  .option('--dist <dir:string>', 'Directory of release archives and SHA256SUMS.', {
    required: true,
  })
  .option('--version <semver:string>', 'Version the binaries report.', { required: true })
  .option('--out <dir:string>', 'Empty or new directory to assemble into.', { required: true })
  .action(async ({ dist, version, out }) => {
    await assemble({ dist, out, version, log: console.log });
  });

const publishCommand = new Command()
  .description('Assemble the component and publish it with `dpm publish component`.')
  .option('--dist <dir:string>', 'Directory of release archives and SHA256SUMS.', {
    required: true,
  })
  .option('--version <semver:string>', 'Version to publish; the binaries must report it.', {
    required: true,
  })
  .option('--registry <registry:string>', 'Registry and namespace, for example ghcr.io/denex-io.', {
    required: true,
  })
  .option('--name <name:string>', 'Repository name under the registry.', { default: DEFAULT_NAME })
  .option('--out <dir:string>', 'Assemble here and keep it (default: a removed temporary dir).')
  .option('--no-latest', 'Do not also tag latest (a prerelease never is).')
  .option('--dry-run', 'Validate with dpm without pushing.', { default: false })
  .option('--insecure', 'Use http instead of https, for a local registry.', { default: false })
  .option('--auth <file:string>', "Docker-style auth config (default: Docker's).")
  .option('--git-info', 'Add git.commit and git.tag annotations from this checkout.', {
    default: false,
  })
  .action(async (o) => {
    await publish({
      dist: o.dist,
      out: o.out,
      version: o.version,
      registry: o.registry,
      name: o.name,
      latest: o.latest,
      dryRun: o.dryRun,
      insecure: o.insecure,
      gitInfo: o.gitInfo,
      auth: o.auth,
    });
  });

const verifyCommand = new Command()
  .description('Check, with no credentials, that a published component can be pulled.')
  .arguments('<ref:string>')
  .option('--insecure', 'Use http instead of https, for a local registry.', { default: false })
  .option(
    '--platform <platform:string>',
    'Platform the index must list (repeatable; default: the five).',
    {
      collect: true,
    },
  )
  .action(async ({ insecure, platform }, ref) => {
    const result = await verifyPublic(ref, { insecure, platforms: platform });
    console.log(
      `${ref} is anonymously pullable: version ${result.version}, ${result.platforms.join(', ')}`,
    );
  });

if (import.meta.main) {
  try {
    await new Command()
      .name('dpm_component')
      .description(
        'Package the dnm release archives as the dpm component `dpm netman`, and publish it.',
      )
      .action(function () {
        this.showHelp();
      })
      .command('assemble', assembleCommand)
      .command('publish', publishCommand)
      .command('verify-public', verifyCommand)
      .parse(Deno.args);
  } catch (e) {
    console.error(`dpm_component: ${e instanceof Error ? e.message : String(e)}`);
    Deno.exit(1);
  }
}

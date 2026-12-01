// Tests for scripts/dpm_component.ts, which packages the dnm release archives as a dpm component
// (`dpm netman`) and publishes it with `dpm publish component`.

import { assert, assertEquals, assertMatch, assertRejects, assertThrows } from '@std/assert';
import { parse as parseYaml } from '@std/yaml';
import {
  assemble,
  BINARY_PATH_TOKEN,
  buildPublishArgs,
  changedBinaries,
  checkDpmVersion,
  COMPONENT_COMMAND,
  DPM_BUILTIN_COMMANDS,
  dpmPlatformForDenoTarget,
  parseDpmVersion,
  parseRef,
  PLATFORMS,
  publishOutcome,
  readTemplate,
  renderManifest,
  verifyPublic,
} from '../../scripts/dpm_component.ts';

const ROOT = new URL('../../', import.meta.url);

// ── Manifest ─────────────────────────────────────────────────────────────────

// Keys the component schema accepts at dpm 1.0.22 (schema/component.v1.schema.json at tag 1.0.22,
// commit b65a815). Every object in it sets additionalProperties: false.
const SCHEMA_TOP_KEYS = ['apiVersion', 'kind', 'spec'];
const SCHEMA_SPEC_KEYS = ['commands', 'jar-commands', 'dependency-paths', 'exports'];
const SCHEMA_COMMAND_KEYS = ['path', 'name', 'desc', 'exec-args', 'aliases'];

interface Manifest {
  apiVersion: string;
  kind: string;
  spec: { commands: Array<Record<string, unknown>> };
}

function assertSubset(keys: string[], allowed: string[], what: string) {
  for (const k of keys) assert(allowed.includes(k), `${what}: key '${k}' is not in the dpm schema`);
}

Deno.test('dpm manifest - the template still contains the binary path token', async () => {
  const template = await readTemplate();
  assert(template.includes(BINARY_PATH_TOKEN), 'substitution would be a no-op');
});

for (const platform of PLATFORMS) {
  Deno.test(`dpm manifest - renders for ${platform.dpm} as valid YAML dpm accepts`, async () => {
    const rendered = renderManifest(await readTemplate(), platform.binary);
    assert(!rendered.includes(BINARY_PATH_TOKEN));
    const m = parseYaml(rendered) as Manifest;

    assertSubset(Object.keys(m), SCHEMA_TOP_KEYS, 'top level');
    assertSubset(Object.keys(m.spec), SCHEMA_SPEC_KEYS, 'spec');
    assertEquals(m.apiVersion, 'digitalasset.com/v1');
    assertEquals(m.kind, 'Component');

    assertEquals(m.spec.commands.length, 1, 'exactly one top-level command');
    const [cmd] = m.spec.commands;
    assertSubset(Object.keys(cmd), SCHEMA_COMMAND_KEYS, 'command');
    assertEquals(cmd.name, 'netman');
    assertEquals(cmd.path, platform.binary);
    assertEquals(typeof cmd.desc, 'string', 'a command without desc is hidden from dpm --help');
    // dpm passes exec-args plus the user's args, so any exec-args would be prepended to `dnm`'s.
    assertEquals(cmd['exec-args'], undefined);
  });
}

Deno.test('dpm manifest - the command name is not a dpm built-in or canton-devkit command', () => {
  assertEquals(COMPONENT_COMMAND, 'netman');
  assert(!DPM_BUILTIN_COMMANDS.includes(COMPONENT_COMMAND));
  assert(COMPONENT_COMMAND !== 'localnet', 'canton-devkit registers localnet');
});

// ── Platforms vs. the build ──────────────────────────────────────────────────

Deno.test('dpm platforms - each maps its deno target to the dpm (Go) platform name', () => {
  assertEquals(dpmPlatformForDenoTarget('x86_64-unknown-linux-gnu'), 'linux/amd64');
  assertEquals(dpmPlatformForDenoTarget('aarch64-apple-darwin'), 'darwin/arm64');
  assertEquals(dpmPlatformForDenoTarget('x86_64-pc-windows-msvc'), 'windows/amd64');
  assertThrows(() => dpmPlatformForDenoTarget('riscv64gc-unknown-linux-gnu'));
  for (const p of PLATFORMS) {
    assertEquals(p.dpm, dpmPlatformForDenoTarget(p.denoTarget));
    assertEquals(p.dir, p.dpm.replace('/', '-'));
    // dpm stats the literal path and does not append .exe on Windows.
    assertEquals(p.binary, p.dpm.startsWith('windows/') ? 'bin/dnm.exe' : 'bin/dnm');
  }
});

interface WorkflowStep {
  name?: string;
  run?: string;
}
interface Workflow {
  jobs: Record<string, { steps: WorkflowStep[] }>;
}

async function readPublishWorkflow(): Promise<Workflow> {
  const text = await Deno.readTextFile(new URL('.github/workflows/publish.yml', ROOT));
  return parseYaml(text) as Workflow;
}

Deno.test('dpm platforms - match the five binaries publish.yml compiles and archives', async () => {
  const wf = await readPublishWorkflow();
  const built: Array<{ denoTarget: string; archive: string }> = [];
  for (const job of ['compile-linux-win', 'compile-macos']) {
    for (const step of wf.jobs[job].steps) {
      const target = step.run?.match(/deno compile [^\n]*--target (\S+)/)?.[1];
      if (!target) continue;
      const archive = step.run?.match(/(?:tar -czf|zip -q) (\S+)/)?.[1];
      assert(archive, `step '${step.name}' compiles ${target} but archives nothing`);
      built.push({ denoTarget: target, archive });
    }
  }
  const byArchive = (a: { archive: string }, b: { archive: string }) =>
    a.archive.localeCompare(b.archive);
  assertEquals(
    built.sort(byArchive),
    PLATFORMS.map(({ denoTarget, archive }) => ({ denoTarget, archive })).sort(byArchive),
  );

  const checksums = wf.jobs.assets.steps.find((s) => s.name === 'Generate checksums')?.run ?? '';
  for (const p of PLATFORMS) {
    assert(checksums.includes(p.archive), `assets does not check ${p.archive}`);
  }
});

Deno.test('dpm platforms - publish.yml publishes the component and checks it is public', async () => {
  const wf = await readPublishWorkflow();
  const runs = (job: string) => (wf.jobs[job]?.steps ?? []).map((s) => s.run ?? '').join('\n');
  const ref = 'ghcr.io/denex-io/denex-network-manager';

  const publish = runs('dpm-component');
  assertMatch(publish, /deno task dpm:component publish /);
  assertMatch(publish, /--registry ghcr\.io\/denex-io /);
  assertMatch(publish, /--name denex-network-manager /);

  const check = runs('dpm-component-public');
  assertMatch(check, /deno task dpm:component verify-public /);
  assert(check.includes(ref), `the public check does not verify ${ref}`);
});

// ── Publish arguments ────────────────────────────────────────────────────────

const BASE = {
  registry: 'ghcr.io/denex-io',
  name: 'denex-network-manager',
  version: '1.2.3',
  componentDir: '/tmp/c',
  dryRun: false,
  insecure: false,
  latest: true,
  gitInfo: false,
};

const PLATFORM_ARGS = [
  ...['-p', 'linux/amd64=/tmp/c/linux-amd64'],
  ...['-p', 'linux/arm64=/tmp/c/linux-arm64'],
  ...['-p', 'darwin/amd64=/tmp/c/darwin-amd64'],
  ...['-p', 'darwin/arm64=/tmp/c/darwin-arm64'],
  ...['-p', 'windows/amd64=/tmp/c/windows-amd64'],
];

Deno.test('dpm publish args - a final release publishes five platforms, annotations and latest', () => {
  const args = buildPublishArgs(BASE);
  assertEquals(args.slice(0, 3), [
    'publish',
    'component',
    'oci://ghcr.io/denex-io/denex-network-manager:1.2.3',
  ]);
  assertEquals(args.slice(3, 13), PLATFORM_ARGS);
  const annotations = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '-a') continue;
    const [k, ...v] = args[i + 1].split('=');
    annotations.set(k, v.join('='));
  }
  assertEquals(
    annotations.get('org.opencontainers.image.source'),
    'https://github.com/denex-io/denex-network-manager',
  );
  assertEquals(annotations.get('org.opencontainers.image.licenses'), 'Apache-2.0');
  const description = annotations.get('org.opencontainers.image.description') ?? '';
  assert(description.length > 0 && description.length <= 512);
  // dpm parses -a as a cobra stringToString flag, which splits on commas.
  for (const v of annotations.values()) assert(!v.includes(','), `comma in annotation ${v}`);
  assertEquals(args.slice(-2), ['--extra-tags', 'latest']);
  for (const flag of ['--dry-run', '--insecure', '--include-git-info', '--auth']) {
    assert(!args.includes(flag), `${flag} without being asked for`);
  }
});

Deno.test('dpm publish args - a prerelease never moves latest', () => {
  assert(!buildPublishArgs({ ...BASE, version: '1.2.3-rc.1' }).includes('--extra-tags'));
  assert(!buildPublishArgs({ ...BASE, latest: false }).includes('--extra-tags'));
});

Deno.test('dpm publish args - dry run, insecure, auth and git info pass through', () => {
  const args = buildPublishArgs({
    ...BASE,
    dryRun: true,
    insecure: true,
    gitInfo: true,
    auth: '/tmp/auth.json',
  });
  for (const flag of ['--dry-run', '--insecure', '--include-git-info']) assert(args.includes(flag));
  assertEquals(args[args.indexOf('--auth') + 1], '/tmp/auth.json');
});

Deno.test('dpm publish args - refuses versions, registries and names dpm or OCI would reject', () => {
  for (const version of ['v1.2.3', '1.2', '1.2.3+build.1', '01.2.3', '']) {
    assertThrows(() => buildPublishArgs({ ...BASE, version }), Error, 'version');
  }
  for (const registry of ['oci://ghcr.io/denex-io', 'https://ghcr.io', 'ghcr.io/denex-io/', '']) {
    assertThrows(() => buildPublishArgs({ ...BASE, registry }), Error, 'registry');
  }
  for (const name of ['Denex', 'dnm/', '-dnm', '']) {
    assertThrows(() => buildPublishArgs({ ...BASE, name }), Error, 'name');
  }
  assertThrows(() => buildPublishArgs({ ...BASE, componentDir: '/tmp/a,b' }), Error, 'comma');
});

Deno.test('dpm publish outcome - tells an existing version apart from a push', () => {
  // dpm 1.0.22 exits 0 without pushing when the version's index exists (pkg/publish/publish.go).
  const skipped = [
    'destination is localhost:5055/denex-network-manager',
    "skipped pushing because component's index already exists in remote",
    'pushing extra tags...',
  ].join('\n');
  assertEquals(publishOutcome(skipped, false), 'already-published');
  assertEquals(
    publishOutcome('successfully published index denex-network-manager/1.2.3', false),
    'pushed',
  );
  assertEquals(publishOutcome('Skipping push due to --dry-run', true), 'dry-run');
});

const SHAS = Object.fromEntries(PLATFORMS.map((p, i) => [p.dir, String(i).repeat(64)]));

Deno.test('dpm publish args - record each platform binary sha256 as an annotation', () => {
  const args = buildPublishArgs({ ...BASE, binaries: SHAS });
  for (const p of PLATFORMS) {
    assert(args.includes(`io.denex.dnm.sha256.${p.dir}=${SHAS[p.dir]}`), `no digest for ${p.dir}`);
  }
});

Deno.test('dpm changed binaries - compares the published digests with this release', () => {
  const published = Object.fromEntries(
    PLATFORMS.map((p) => [`io.denex.dnm.sha256.${p.dir}`, SHAS[p.dir]]),
  );
  assertEquals(changedBinaries(published, SHAS), []);
  // A re-tagged release: one platform's binary was rebuilt.
  const retagged = { ...published, 'io.denex.dnm.sha256.linux-arm64': 'f'.repeat(64) };
  assertEquals(changedBinaries(retagged, SHAS), ['linux-arm64']);
  // Published without digests: nothing shows the binaries are the same.
  assertEquals(changedBinaries({}, SHAS), PLATFORMS.map((p) => p.dir));
  assertEquals(changedBinaries(undefined, SHAS), PLATFORMS.map((p) => p.dir));
});

// ── dpm version ──────────────────────────────────────────────────────────────

Deno.test('dpm version - parses `dpm --version` and requires 1.0.14 or later', () => {
  assertEquals(parseDpmVersion('version: 1.0.22\nbuild: b65a815\nbuildDate: b65a815\n'), '1.0.22');
  assertThrows(() => parseDpmVersion('dpm: command not found'));
  for (const ok of ['1.0.14', '1.0.22', '1.1.3', '2.0.0']) checkDpmVersion(ok);
  for (const old of ['1.0.13', '1.0.14-rc.1', '0.9.99']) {
    assertThrows(() => checkDpmVersion(old), Error, '1.0.14');
  }
});

// ── Assemble ─────────────────────────────────────────────────────────────────

async function run(cmd: string, args: string[], cwd?: string) {
  const out = await new Deno.Command(cmd, { args, cwd, stdout: 'null', stderr: 'piped' }).output();
  if (!out.success) {
    throw new Error(`${cmd} ${args.join(' ')}: ${new TextDecoder().decode(out.stderr)}`);
  }
}

async function sha256Hex(path: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await Deno.readFile(path));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A temporary directory, removed with everything in it when its `await using` scope ends. */
async function scratch(): Promise<{ path: string } & AsyncDisposable> {
  const path = await Deno.makeTempDir({ prefix: 'dpm-test-' });
  return { path, [Symbol.asyncDispose]: () => Deno.remove(path, { recursive: true }) };
}

/** A dist dir shaped like publish.yml's release assets, holding stub binaries that print a version. */
async function fakeDist(root: string, version: string): Promise<string> {
  const dist = `${root}/dist-${crypto.randomUUID()}`;
  const stage = `${root}/stage-${crypto.randomUUID()}`;
  await Deno.mkdir(dist);
  await Deno.mkdir(stage);
  for (const p of PLATFORMS) {
    const exe = p.binary.endsWith('.exe') ? 'dnm.exe' : 'dnm';
    const bin = `${stage}/${exe}`;
    await Deno.writeTextFile(bin, `#!/bin/sh\necho "dnm ${version}"\n`);
    await Deno.chmod(bin, 0o755);
    if (p.archive.endsWith('.zip')) await run('zip', ['-q', '-j', `${dist}/${p.archive}`, bin]);
    else await run('tar', ['-czf', `${dist}/${p.archive}`, '-C', stage, exe]);
    await Deno.remove(bin);
  }
  await Deno.remove(stage);
  const lines = [];
  for (const p of PLATFORMS) lines.push(`${await sha256Hex(`${dist}/${p.archive}`)}  ${p.archive}`);
  await Deno.writeTextFile(`${dist}/SHA256SUMS`, lines.join('\n') + '\n');
  return dist;
}

/** A path under `root` that does not exist yet. */
function freshOut(root: string): string {
  return `${root}/out-${crypto.randomUUID()}`;
}

Deno.test('dpm assemble - lays out one directory per platform from the release archives', async () => {
  await using tmp = await scratch();
  const dist = await fakeDist(tmp.path, '1.2.3');
  const out = freshOut(tmp.path);
  const result = await assemble({ dist, out, version: '1.2.3' });
  assertEquals(result.out, out);
  for (const p of PLATFORMS) {
    assertEquals(result.binaries[p.dir], await sha256Hex(`${out}/${p.dir}/${p.binary}`));
  }

  const license = await Deno.readTextFile(new URL('LICENSE', ROOT));
  const notice = await Deno.readTextFile(new URL('NOTICE', ROOT));
  for (const p of PLATFORMS) {
    const dir = `${out}/${p.dir}`;
    const entries = [];
    for await (const e of Deno.readDir(dir)) entries.push(e.name);
    assertEquals(entries.sort(), ['LICENSE', 'NOTICE', 'bin', 'component.yaml']);
    const m = parseYaml(await Deno.readTextFile(`${dir}/component.yaml`)) as Manifest;
    assertEquals(m.spec.commands[0].path, p.binary);
    assertEquals(await Deno.readTextFile(`${dir}/LICENSE`), license);
    assertEquals(await Deno.readTextFile(`${dir}/NOTICE`), notice);
    const mode = (await Deno.stat(`${dir}/${p.binary}`)).mode ?? 0;
    assertEquals(mode & 0o777, 0o755, `${p.binary} on ${p.dpm} is not 0755`);
  }
});

Deno.test('dpm assemble - refuses a dist with a missing archive or a bad checksum', async () => {
  await using tmp = await scratch();
  const dist = await fakeDist(tmp.path, '1.2.3');
  await Deno.writeFile(`${dist}/dnm-linux-arm64.tar.gz`, new Uint8Array([1]), { append: true });
  await assertRejects(
    () => assemble({ dist, out: freshOut(tmp.path), version: '1.2.3' }),
    Error,
    'dnm-linux-arm64.tar.gz',
  );

  const dist2 = await fakeDist(tmp.path, '1.2.3');
  await Deno.remove(`${dist2}/dnm-win-x64.zip`);
  await assertRejects(
    () => assemble({ dist: dist2, out: freshOut(tmp.path), version: '1.2.3' }),
    Error,
    'dnm-win-x64.zip',
  );

  const dist3 = await fakeDist(tmp.path, '1.2.3');
  await Deno.remove(`${dist3}/SHA256SUMS`);
  await assertRejects(
    () => assemble({ dist: dist3, out: freshOut(tmp.path), version: '1.2.3' }),
    Error,
    'SHA256SUMS',
  );
});

Deno.test('dpm assemble - refuses binaries that report a different version', async () => {
  await using tmp = await scratch();
  const dist = await fakeDist(tmp.path, '0.0.9');
  await assertRejects(
    () => assemble({ dist, out: freshOut(tmp.path), version: '1.2.3' }),
    Error,
    'dnm 0.0.9',
  );
});

Deno.test('dpm assemble - refuses to write into a non-empty directory', async () => {
  await using tmp = await scratch();
  const dist = await fakeDist(tmp.path, '1.2.3');
  const out = `${tmp.path}/occupied`;
  await Deno.mkdir(out);
  await Deno.writeTextFile(`${out}/keep.txt`, 'mine');
  await assertRejects(() => assemble({ dist, out, version: '1.2.3' }), Error, 'not empty');
  assertEquals(await Deno.readTextFile(`${out}/keep.txt`), 'mine');
});

// ── Anonymous pull check ─────────────────────────────────────────────────────

Deno.test('dpm verify-public - parses refs with and without oci:// and registry ports', () => {
  assertEquals(parseRef('oci://ghcr.io/denex-io/denex-network-manager:0.1.0'), {
    registry: 'ghcr.io',
    repository: 'denex-io/denex-network-manager',
    tag: '0.1.0',
  });
  assertEquals(parseRef('localhost:5055/denex-network-manager:latest'), {
    registry: 'localhost:5055',
    repository: 'denex-network-manager',
    tag: 'latest',
  });
  assertThrows(() => parseRef('ghcr.io/denex-io/denex-network-manager'), Error, 'tag');
  assertThrows(() => parseRef('localhost:5055'), Error);
});

function index(platforms: string[], version = '1.2.3') {
  return {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    artifactType: 'application/vnd.component.artifact',
    annotations: { 'org.opencontainers.image.version': version },
    manifests: platforms.map((p) => {
      const [os, architecture] = p.split('/');
      return {
        mediaType: 'application/vnd.oci.image.manifest.v1+json',
        platform: { os, architecture },
      };
    }),
  };
}

const ALL = PLATFORMS.map((p) => p.dpm);

type Handler = (req: Request) => Response;

function fakeFetch(handler: Handler) {
  const seen: Request[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req);
    return Promise.resolve(handler(req));
  };
  return { fn, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const GHCR_CHALLENGE =
  'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:denex-io/denex-network-manager:pull"';

Deno.test('dpm verify-public - a registry without auth (registry:2) passes over http', async () => {
  const { fn, seen } = fakeFetch(() => json(index(ALL)));
  const result = await verifyPublic('localhost:5055/denex-network-manager:1.2.3', {
    insecure: true,
    fetch: fn,
  });
  assertEquals(result.version, '1.2.3');
  assertEquals(seen[0].url, 'http://localhost:5055/v2/denex-network-manager/manifests/1.2.3');
});

Deno.test('dpm verify-public - follows the anonymous token challenge, as ghcr asks', async () => {
  const { fn, seen } = fakeFetch((req) => {
    const url = new URL(req.url);
    if (url.pathname === '/token') return json({ token: 'anon' });
    if (req.headers.get('authorization') === 'Bearer anon') return json(index(ALL));
    return new Response('', { status: 401, headers: { 'www-authenticate': GHCR_CHALLENGE } });
  });
  const result = await verifyPublic('ghcr.io/denex-io/denex-network-manager:1.2.3', { fetch: fn });
  assertEquals(result.platforms.sort(), [...ALL].sort());

  const tokenReq = seen.find((r) => new URL(r.url).pathname === '/token');
  assert(tokenReq);
  const tokenUrl = new URL(tokenReq.url);
  assertEquals(tokenUrl.searchParams.get('service'), 'ghcr.io');
  assertEquals(
    tokenUrl.searchParams.get('scope'),
    'repository:denex-io/denex-network-manager:pull',
  );
  for (const r of seen) {
    assert(!r.headers.get('authorization')?.startsWith('Basic'), 'sent credentials');
  }
});

Deno.test('dpm verify-public - a private package fails and points at the release checklist', async () => {
  const deniedManifest = fakeFetch((req) => {
    if (new URL(req.url).pathname === '/token') return json({ token: 'anon' });
    return new Response('', { status: 401, headers: { 'www-authenticate': GHCR_CHALLENGE } });
  });
  const err = await assertRejects(
    () =>
      verifyPublic('ghcr.io/denex-io/denex-network-manager:1.2.3', { fetch: deniedManifest.fn }),
    Error,
    'not anonymously pullable',
  );
  assertMatch(err.message, /docs\/dpm-component-release\.md/);

  const deniedToken = fakeFetch((req) => {
    if (new URL(req.url).pathname === '/token') return new Response('', { status: 403 });
    return new Response('', { status: 401, headers: { 'www-authenticate': GHCR_CHALLENGE } });
  });
  await assertRejects(
    () => verifyPublic('ghcr.io/denex-io/denex-network-manager:1.2.3', { fetch: deniedToken.fn }),
    Error,
    'not anonymously pullable',
  );
});

Deno.test('dpm verify-public - names every platform the index is missing', async () => {
  const { fn } = fakeFetch(() => json(index(['linux/amd64', 'darwin/arm64'])));
  const err = await assertRejects(
    () => verifyPublic('localhost:5055/denex-network-manager:1.2.3', { insecure: true, fetch: fn }),
    Error,
    'missing',
  );
  for (const p of ['linux/arm64', 'darwin/amd64', 'windows/amd64']) {
    assertMatch(err.message, new RegExp(p));
  }
});

Deno.test('dpm verify-public - a custom platform list is checked instead of the five', async () => {
  const three = ['linux/amd64', 'darwin/arm64', 'windows/amd64'];
  const { fn } = fakeFetch(() => json(index(three, '0.19.0')));
  const result = await verifyPublic('localhost:5055/canton-devkit:0.19.0', {
    insecure: true,
    fetch: fn,
    platforms: three,
  });
  assertEquals(result.version, '0.19.0');
});

// ── Real dpm ─────────────────────────────────────────────────────────────────

function dpmOnPath(): boolean {
  try {
    return new Deno.Command('dpm', { args: ['--version'], stdout: 'null', stderr: 'null' })
      .outputSync().success;
  } catch {
    return false;
  }
}

Deno.test({
  name: 'dpm publish --dry-run - dpm validates every assembled platform (needs dpm on PATH)',
  ignore: !dpmOnPath(),
  fn: async () => {
    await using tmp = await scratch();
    const dist = await fakeDist(tmp.path, '1.2.3');
    const { out } = await assemble({ dist, out: freshOut(tmp.path), version: '1.2.3' });
    const args = buildPublishArgs({
      ...BASE,
      registry: 'localhost:5999',
      componentDir: out,
      dryRun: true,
      insecure: true,
    });
    const result = await new Deno.Command('dpm', { args, stdout: 'piped', stderr: 'piped' })
      .output();
    const text = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    assert(result.success, text);
    assertMatch(text, /Component manifest is valid/);
  },
});

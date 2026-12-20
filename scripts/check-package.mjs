// Smoke-test exactly the tarball a user installs, in an empty project without a registry or API key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'dfy-install-'));
const env = { ...process.env, DSH_HOME: tmp, DAFEIYU_TTS_API_KEY: '', DAFEIYU_TTS_BASE_URL: '' };
const npm = (cwd, ...args) => execFileSync(process.execPath,
  [process.env.npm_execpath, ...args, '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
  { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [packed] = JSON.parse(npm(root, 'pack', '--json', '--pack-destination', tmp));
  const paths = packed.files.map(f => f.path).sort();
  assert.deepEqual(paths, [
    'LICENSE', 'README.md', 'dsh/cordis.patch.yml', 'lib/cli.js', 'lib/client.js',
    'lib/index.js', 'lib/settings-store.js', 'lib/web-ui.js', 'package.json',
    'skills/dafeiyu-tts/SKILL.md',
  ].sort(), 'review the pack list before releasing');
  writeFileSync(join(tmp, 'package.json'), '{"private":true}');
  const archive = join(tmp, packed.filename);
  npm(tmp, 'install', '--no-package-lock', '--no-save', archive);
  const dir = join(tmp, 'node_modules', pkg.name);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.dsh.manifestVersion, 1);
  assert.equal(manifest.dsh.compat, manifest.engines.dsh);
  assert.ok(readFileSync(resolve(dir, manifest.dsh.bundle.patch), 'utf8').includes(`name: '${pkg.name}'`));
  const skill = readFileSync(join(dir, 'skills/dafeiyu-tts/SKILL.md'), 'utf8');
  assert.match(skill, /^---\r?\nname: dafeiyu-tts\r?\ndescription: .+/);
  assert.ok(skill.split('\n').length < 500);
  for (const path of paths) assert.doesNotMatch(readFileSync(join(dir, path), 'utf8'),
    /dfy_sk_[\w-]{40,}|-----BEGIN [A-Z ]*PRIVATE KEY/);
  const entry = join(dir, manifest.bin['dsh-dafeiyu-tts']);
  const help = execFileSync(process.execPath, [entry, 'help'], { cwd: tmp, env, encoding: 'utf8' });
  assert.ok(help.includes(`v${pkg.version}`) && help.includes('doctor') && help.includes('sample'));
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { apply } from '${pkg.name}';
    import { DaFeiYuTtsClient } from '${pkg.name}/client';
    import assert from 'node:assert/strict';
    const defs = [];
    apply({ tools: { register: t => defs.push(t) } });
    assert.equal(defs.length, 6);
    assert.ok(defs.every(t => t.output.schema && t.output.render));
    assert.equal(new DaFeiYuTtsClient().baseUrl, 'https://tts.licoai.tech/tts-api');
  `], { cwd: tmp, env, stdio: 'inherit' });
  console.log(`${pkg.name}@${pkg.version}: clean install, ${paths.length} files, CLI, Skill and six tool exports OK`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

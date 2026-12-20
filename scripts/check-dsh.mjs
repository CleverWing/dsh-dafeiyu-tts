// The real Cordis loader and native registry catch configuration errors a mock
// with just register() misses. CI installs the pinned host outside the package.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as plugin from '../lib/index.js';

if (!process.argv[2]) throw new Error('Pass the path to an isolated DSH dependency directory.');
const base = path.resolve(process.argv[2]);
const requireHost = createRequire(path.join(base, 'package.json'));
const host = pkg => import(pathToFileURL(requireHost.resolve('@deepseek-ai/' + pkg)));
const { Context } = await host('cordis');
const { default: Tools } = await host('dsh-tools');
const registry = await host('dsh-tool-registry-native');

for (const web of [false, true]) {
  const ctx = new Context();
  const routes = [];
  const config = { settingsPath: path.join(base, 'test-only', 'settings.json') };
  ctx.provide('systemPrompt', { tools() {} });
  if (web) ctx.provide('webServer', {
    register(route) { routes.push(route); return () => routes.pop(); },
  });
  try {
    await ctx.plugin(Tools);
    await ctx.plugin(registry);
    const fiber = ctx.plugin(plugin, config);
    await fiber;
    const rows = [];
    ctx.emit('webserver/index-inject', rows);
    assert.equal(ctx.tools.getAll().length, 6);
    assert.equal(rows.length, Number(web));
    assert.equal(routes.length, Number(web));
    if (web) {
      assert.equal(routes[0].path, '/dafeiyu-tts');
      assert.equal(rows[0].src, '/dafeiyu-tts/client.js');
    }
    await fiber.dispose();
    assert.equal(ctx.tools.getAll().length, 0);
    assert.equal(routes.length, 0);
    console.log(`${web ? 'Web' : 'Headless'}: 6 native tools registered, cleanup OK`);
  } finally {
    await ctx.fiber.dispose();
  }
}

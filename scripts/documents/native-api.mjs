import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { request } from 'playwright-core';
import { operations } from '../../src/documents/api/model.ts';
import { prepare, initialDraft } from '../../src/documents/api/request.ts';

// Exercise the real native transports against the disposable API, with one game cookie jar per device.
// Only the network host and platform modules are substituted. No request goes to the configured cloud.
export async function verifyNative(spec, { origin, password }) {
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.equal(process.env.NODE_ENV, 'test');
  const { build } = createRequire(new URL('../../../chess-admin/package.json', import.meta.url))('esbuild');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const cloud = 'https://native-api.invalid';
  const bundle = await build({
    absWorkingDir: root, bundle: true, platform: 'node', write: false, format: 'cjs',
    stdin: { resolveDir: root, contents: `
      export {signIn, signOut} from './src/xiangqi/cloudApi';
      export {adminRequest} from './src/admin/api';
      export {identityFor, execute, nativeAccountFlow} from './src/documents/api/transport';` },
    define: { 'process.env.EXPO_PUBLIC_ARENA_ORIGIN': JSON.stringify(cloud), __DEV__: 'false' },
    external: ['expo-constants', 'react-native', 'expo/fetch', '@react-native-async-storage/async-storage'],
  });
  const all = operations(spec);
  const byId = name => all.find(op => op.id === name);
  for (const os of ['ios', 'android']) {
    const jar = await request.newContext();
    const module = { exports: {} };
    const network = admin => async (url, options) => {
      const target = new URL(url);
      assert.equal(target.origin, cloud);
      assert.ok(target.pathname.startsWith('/api/v1/'));
      assert.equal(target.pathname.startsWith('/api/v1/admin/'), admin);
      assert.equal(options.credentials, admin ? 'omit' : 'include');
      assert.equal(options.headers.Origin, cloud);
      assert.equal(options.headers['X-XQ-Client'], admin ? 'native-admin' : 'web');
      const headers = { ...options.headers, Origin: origin };
      if (admin) {
        assert.equal(options.redirect, 'error');
        return fetch(origin + target.pathname + target.search, { ...options, headers });
      }
      assert.ok(!headers.Authorization);
      const res = await jar.fetch(origin + target.pathname + target.search, { method: options.method, headers, data: options.body, maxRedirects: 0 });
      return new Response(res.status() === 204 ? null : await res.body(), { status: res.status(), headers: res.headers() });
    };
    runInNewContext(bundle.outputFiles[0].text, {
      module, URL, URLSearchParams, AbortController, setTimeout, clearTimeout, fetch: network(false),
      WebSocket: class extends WebSocket {
        constructor(url, protocols) {
          assert.equal(url, 'wss://native-api.invalid/api/v1/rooms/play');
          super(origin.replace('http:', 'ws:') + '/api/v1/rooms/play', Array.from(protocols));
        }
      },
      require(name) {
        if (name === 'react-native') return { Platform: { OS: os } };
        if (name === 'expo/fetch') return { fetch: network(true) };
        if (name === 'expo-constants' || name === '@react-native-async-storage/async-storage') return {};
        throw Error(`Unexpected native dependency ${name}`);
      },
    });
    const app = module.exports;
    const { signal } = new AbortController();
    const call = async (id, admin) => {
      const op = byId(id);
      const req = prepare(op, initialDraft(op, () => crypto.randomUUID()));
      const identity = op.admin ? await app.identityFor(op, signal, admin) : undefined;
      return app.execute(op, req, signal, identity, admin);
    };
    try {
      assert.deepEqual(all.filter(app.nativeAccountFlow).map(o => o.id).sort(),
        ['changeAdminPassword', 'createAdminSession', 'createSession', 'deleteAdminSession', 'deleteSession']);
      assert.equal((await call('getArenaCapabilities')).status, 200);
      assert.equal((await call('listAdminUsers')).status, 401);
      await app.signIn('alice', password);
      assert.equal((await call('listAdminUsers')).status, 401);
      const admin = await app.adminRequest('session', { body: { username: 'alice', password } });
      const info = JSON.parse((await call('getAdminSession', admin)).text);
      assert.equal(info.authenticated, true);
      assert.equal(info.scope, '[已隐藏]');
      assert.ok(!info.accessToken);
      assert.equal((await call('listAdminUsers', admin)).status, 200);
      assert.equal((await call('getRoomSession')).status, 200);
      assert.equal((await call('connectRoom')).status, 101);
      await app.signOut();
      await assert.rejects(call('listAdminUsers', admin), /重新验证/);
      await app.adminRequest('session', { method: 'DELETE', admin });
    } finally { await jar.dispose(); }
  }
  console.log('Verified iOS and Android transport adapters, game / admin session separation and room handshakes.');
}

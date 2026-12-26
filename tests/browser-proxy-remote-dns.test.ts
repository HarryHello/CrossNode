import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  PublicBrowserProxy,
  isFakeIpAddress,
  macBrowserUpstream,
  parseRemoteDnsEnv,
  resolveBrowserProxyRemoteDns,
  windowsBrowserUpstream,
  type BrowserUpstream,
} from '../packages/coordinator/src/browser-network.ts';
import { SharedBrowserProxy } from '../packages/coordinator/src/browser-shared-proxy.ts';
import { WorkbenchPreferences } from '../packages/coordinator/src/preferences.ts';

function listen(server: http.Server | net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

function close(server: http.Server | net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function proxyRequest(
  serverUrl: string,
  authHeader: string,
  url: string,
): Promise<{ status: number; text: string }> {
  const endpoint = new URL(serverUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: endpoint.hostname,
        port: endpoint.port,
        method: 'GET',
        path: url,
        headers: { Host: new URL(url).host, 'Proxy-Authorization': authHeader },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.once('error', reject);
    req.end();
  });
}

function basicAuth(username: string, password: string): string {
  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
}

test('isFakeIpAddress matches 198.18.0.0/15 including IPv4-mapped IPv6 forms only', () => {
  for (const addr of [
    '198.18.0.1',
    '198.18.0.112',
    '198.19.255.254',
    '::ffff:198.18.0.1',
    '::FFFF:198.19.1.42',
    '::ffff:c612:0001',
    '::ffff:c613:ffff',
    '0:0:0:0:0:ffff:c612:0029',
  ]) {
    assert.equal(isFakeIpAddress(addr), true, addr);
  }
  for (const addr of [
    '198.17.255.255',
    '198.20.0.1',
    '10.0.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '1.1.1.1',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    'fe80::1%en0',
    '2606:2800:220:1:248:1893:25c8:1946',
  ]) {
    assert.equal(isFakeIpAddress(addr), false, addr);
  }
});

test('parseRemoteDnsEnv and resolveBrowserProxyRemoteDns enforce env > preference precedence', () => {
  assert.equal(parseRemoteDnsEnv(undefined), undefined);
  assert.equal(parseRemoteDnsEnv(''), undefined);
  assert.equal(parseRemoteDnsEnv('maybe'), undefined);
  assert.equal(parseRemoteDnsEnv('1'), true);
  assert.equal(parseRemoteDnsEnv('TRUE'), true);
  assert.equal(parseRemoteDnsEnv('0'), false);
  assert.equal(parseRemoteDnsEnv('off'), false);

  assert.equal(resolveBrowserProxyRemoteDns(false, undefined), false);
  assert.equal(resolveBrowserProxyRemoteDns(true, undefined), true);
  assert.equal(resolveBrowserProxyRemoteDns(false, '1'), true);
  assert.equal(resolveBrowserProxyRemoteDns(true, '0'), false);
  assert.equal(resolveBrowserProxyRemoteDns(true, 'unknown'), true);
});

test('WorkbenchPreferences defaults browser_proxy_remote_dns to false and persists toggles', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const prefs = new WorkbenchPreferences(db);
    assert.equal(prefs.get().browser_proxy_remote_dns, false);
    const enabled = prefs.set('zh-CN', undefined, undefined, undefined, undefined, undefined, undefined, undefined, true);
    assert.equal(enabled.browser_proxy_remote_dns, true);
    assert.equal(prefs.get().browser_proxy_remote_dns, true);
    const disabled = prefs.set('zh-CN', undefined, undefined, undefined, undefined, undefined, undefined, undefined, false);
    assert.equal(disabled.browser_proxy_remote_dns, false);
    assert.equal(prefs.get().browser_proxy_remote_dns, false);
  } finally {
    db.close();
  }
});

test('windowsBrowserUpstream prioritizes valid static proxy over AutoDetect/AutoConfigURL', () => {
  const staticOverAutoDetect = windowsBrowserUpstream(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ       127.0.0.1:7890
    AutoDetect     REG_DWORD    0x1
`);
  assert.equal(staticOverAutoDetect.source, 'windows_static');
  assert.equal(staticOverAutoDetect.forTarget(new URL('https://example.com'))?.host, '127.0.0.1');
  assert.equal(staticOverAutoDetect.forTarget(new URL('https://example.com'))?.port, 7890);

  const staticOverPac = windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ       socks=socks5h://127.0.0.1:1080
    AutoConfigURL  REG_SZ       http://127.0.0.1/proxy.pac
`);
  assert.equal(staticOverPac.source, 'windows_static');
  assert.equal(staticOverPac.forTarget(new URL('https://example.com'))?.protocol, 'socks5:');

  const uppercaseKeys = windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ       HTTP=127.0.0.1:7890;HTTPS=127.0.0.1:7891;SOCKS=127.0.0.1:1080
`);
  assert.equal(uppercaseKeys.source, 'windows_static');
  assert.equal(uppercaseKeys.forTarget(new URL('http://example.com'))?.port, 7890);
  assert.equal(uppercaseKeys.forTarget(new URL('https://example.com'))?.port, 7891);

  assert.throws(
    () =>
      windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x0
    AutoDetect     REG_DWORD    0x1
`),
    { code: 'BROWSER_PROXY_UNSUPPORTED' },
  );
  assert.throws(
    () =>
      windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x0
    AutoConfigURL  REG_SZ       http://127.0.0.1/proxy.pac
`),
    { code: 'BROWSER_PROXY_UNSUPPORTED' },
  );
  assert.throws(
    () =>
      windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ       ftp=127.0.0.1:21
    AutoDetect     REG_DWORD    0x1
`),
    { code: 'BROWSER_PROXY_UNSUPPORTED' },
  );
  assert.throws(
    () =>
      windowsBrowserUpstream(`
    ProxyEnable    REG_DWORD    0x1
`),
    { code: 'BROWSER_PROXY_UNAVAILABLE' },
  );
});

test('macBrowserUpstream prioritizes static proxy over PAC/WPAD and keeps PAC-only rejected', () => {
  const staticAndPac = macBrowserUpstream(`
    HTTPEnable : 1
    HTTPProxy : 127.0.0.1
    HTTPPort : 7890
    HTTPSEnable : 1
    HTTPSProxy : 127.0.0.1
    HTTPSPort : 7890
    ProxyAutoConfigEnable : 1
    ProxyAutoDiscoveryEnable : 1
  `);
  assert.equal(staticAndPac.source, 'macos_static');
  assert.equal(staticAndPac.forTarget(new URL('https://example.com'))?.port, 7890);

  assert.throws(
    () => macBrowserUpstream('ProxyAutoDiscoveryEnable : 1'),
    { code: 'BROWSER_PROXY_UNSUPPORTED' },
  );
});

test('opt-in remote DNS forwards domain CONNECT to HTTP upstream for Fake-IP and toggles off immediately', async (t) => {
  const target = http.createServer((req, res) => res.end('reached=' + req.headers.host));
  const targetPort = await listen(target);
  const tunnels: string[] = [];
  const hosts: string[] = [];
  const sockets = new Set<net.Socket>();
  const upstream = http.createServer();
  upstream.on('connect', (req, client, head) => {
    tunnels.push(req.url!);
    hosts.push(String(req.headers.host ?? ''));
    const remote = net.connect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
    });
    sockets.add(client as net.Socket);
    sockets.add(remote);
    client.on('close', () => remote.destroy());
    remote.on('close', () => client.destroy());
  });
  const upstreamPort = await listen(upstream);

  let remoteDns = true;
  const proxy = await PublicBrowserProxy.open({
    remoteDns: () => remoteDns,
    resolver: async () => [{ address: '198.18.0.112', family: 4 }],
    upstream: {
      source: 'macos_static',
      forTarget: () => ({
        protocol: 'http:',
        host: '127.0.0.1',
        port: upstreamPort,
        username: '',
        password: '',
      }),
    },
  });
  t.after(async () => {
    await proxy.close();
    for (const sock of sockets) sock.destroy();
    await close(upstream);
    await close(target);
  });

  const cfg = proxy.settings();
  const ok = await proxyRequest(cfg.server, basicAuth(cfg.username, cfg.password), 'http://example.test:443/');
  assert.equal(ok.status, 200);
  assert.equal(ok.text, 'reached=example.test:443');
  assert.deepEqual(tunnels, ['example.test:443']);
  assert.deepEqual(hosts, ['example.test:443']);

  // Turning remoteDns off takes effect immediately without recreating the proxy (no stale cache).
  remoteDns = false;
  const denied = await proxyRequest(cfg.server, basicAuth(cfg.username, cfg.password), 'http://example.test:443/');
  assert.equal(denied.status, 502);
  assert.equal(proxy.failure()?.code, 'BROWSER_PROXY_DNS_UNSUPPORTED');
  assert.deepEqual(tunnels, ['example.test:443']);
});

test('opt-in remote DNS sends SOCKS5 ATYP=0x03 domain name for Fake-IP (incl. IPv4-mapped IPv6)', async (t) => {
  const target = http.createServer((_req, res) => res.end('socks-domain-ok'));
  const targetPort = await listen(target);
  let capturedRequest: Buffer | undefined;
  const sockets = new Set<net.Socket>();
  const upstream = net.createServer((client) => {
    sockets.add(client);
    let stage = 0;
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 0 && buffer.length >= 3) {
        assert.deepEqual([...buffer.subarray(0, 3)], [5, 1, 0]);
        buffer = buffer.subarray(3);
        stage = 1;
        client.write(Buffer.from([5, 0]));
      }
      if (stage === 1 && buffer.length >= 5) {
        const domainLen = buffer[4];
        const needed = 5 + domainLen + 2;
        if (buffer.length < needed) return;
        capturedRequest = buffer.subarray(0, needed);
        const remaining = buffer.subarray(needed);
        client.off('data', onData);
        stage = 2;
        const peer = net.connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (remaining.length) peer.write(remaining);
          client.pipe(peer);
          peer.pipe(client);
        });
        sockets.add(peer);
        client.once('close', () => peer.destroy());
        peer.once('close', () => client.destroy());
      }
    };
    client.on('data', onData);
  });
  const upstreamPort = await listen(upstream);

  const proxy = await PublicBrowserProxy.open({
    remoteDns: true,
    resolver: async () => [{ address: '::ffff:198.18.0.41', family: 6 }],
    upstream: {
      source: 'environment',
      forTarget: () => ({
        protocol: 'socks5:',
        host: '127.0.0.1',
        port: upstreamPort,
        username: '',
        password: '',
      }),
    },
  });
  t.after(async () => {
    await proxy.close();
    for (const sock of sockets) sock.destroy();
    await close(upstream);
    await close(target);
  });

  const cfg = proxy.settings();
  const res = await proxyRequest(cfg.server, basicAuth(cfg.username, cfg.password), 'http://github.test/');
  assert.equal(res.status, 200);
  assert.equal(res.text, 'socks-domain-ok');
  assert.ok(capturedRequest);
  assert.equal(capturedRequest![0], 5);
  assert.equal(capturedRequest![1], 1);
  assert.equal(capturedRequest![3], 3, 'SOCKS5 request must use ATYP=0x03 domain name');
  const domainLen = capturedRequest![4];
  assert.equal(capturedRequest!.subarray(5, 5 + domainLen).toString('utf8'), 'github.test');
  assert.equal(capturedRequest!.readUInt16BE(5 + domainLen), 80);
});

test('opt-in remote DNS enforces every security boundary (rejects literals, localhost, private, mixed, direct, NO_PROXY, and service mode)', async (t) => {
  const staticUpstream: BrowserUpstream = {
    source: 'macos_static',
    forTarget: (target) =>
      target.hostname === 'bypass.test'
        ? null
        : { protocol: 'http:', host: '127.0.0.1', port: 1, username: '', password: '' },
  };
  const directUpstream: BrowserUpstream = { source: 'direct', forTarget: () => null };

  const dnsMap: Record<string, Array<{ address: string; family: number }>> = {
    'private10.test': [{ address: '10.0.0.1', family: 4 }],
    'private192.test': [{ address: '192.168.1.1', family: 4 }],
    'metadata.test': [{ address: '169.254.169.254', family: 4 }],
    'mixed-public.test': [
      { address: '198.18.0.2', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ],
    'mixed-private.test': [
      { address: '198.18.0.2', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ],
    'bypass.test': [{ address: '198.18.0.5', family: 4 }],
    'fake-direct.test': [{ address: '198.18.0.6', family: 4 }],
  };

  const proxy = await PublicBrowserProxy.open({
    remoteDns: true,
    upstream: staticUpstream,
    resolver: async (host) => dnsMap[host] ?? [{ address: '198.18.0.9', family: 4 }],
  });
  const directProxy = await PublicBrowserProxy.open({
    remoteDns: true,
    upstream: directUpstream,
    resolver: async () => [{ address: '198.18.0.6', family: 4 }],
  });
  const serviceProxy = await PublicBrowserProxy.openService('http://127.0.0.1:4567', {
    resolver: async () => [{ address: '198.18.0.6', family: 4 }],
  });
  t.after(async () => {
    await proxy.close();
    await directProxy.close();
    await serviceProxy.close();
  });

  // Literal private/reserved IPs & local hostnames remain SCOPE_DENIED.
  for (const host of [
    '198.18.0.1',
    '198.18.0.1..',
    '::ffff:198.18.0.1',
    '127.0.0.1',
    '127.0.0.1..',
    '169.254.169.254',
    '[::1]',
    'localhost',
    'localhost..',
    'localhost.localdomain',
    'sub.localhost.localdomain',
    'sub.localhost',
    'device.local',
  ]) {
    await assert.rejects(() => proxy.resolve(host), { code: 'SCOPE_DENIED' }, host);
  }
  // Private DNS answers remain SCOPE_DENIED.
  for (const host of ['private10.test', 'private192.test', 'metadata.test']) {
    await assert.rejects(() => proxy.resolve(host), { code: 'SCOPE_DENIED' }, host);
  }
  // Mixed Fake-IP + real IP / private IP remain rejected.
  for (const host of ['mixed-public.test', 'mixed-private.test']) {
    await assert.rejects(
      () => proxy.resolve(host, new URL(`https://${host}/`)),
      { code: 'BROWSER_PROXY_DNS_UNSUPPORTED' },
      host,
    );
  }
  // NO_PROXY bypass target (forTarget === null) remains rejected.
  await assert.rejects(
    () => proxy.resolve('bypass.test', new URL('https://bypass.test/')),
    { code: 'BROWSER_PROXY_DNS_UNSUPPORTED' },
  );
  // Direct upstream (no proxy) with Fake-IP remains rejected even when remoteDns is enabled.
  await assert.rejects(
    () => directProxy.resolve('fake-direct.test', new URL('https://fake-direct.test/')),
    { code: 'BROWSER_PROXY_DNS_UNSUPPORTED' },
  );
  // Service mode never accepts remote DNS override or foreign hosts.
  await assert.rejects(() => serviceProxy.resolve('example.test'), { code: 'SCOPE_DENIED' });
});

test('SharedBrowserProxy propagates dynamic remoteDns only to public_web engines', async (t) => {
  const target = http.createServer((req, res) => res.end('shared=' + req.headers.host));
  const targetPort = await listen(target);
  const tunnels: string[] = [];
  const sockets = new Set<net.Socket>();
  const upstream = http.createServer();
  upstream.on('connect', (req, client, head) => {
    tunnels.push(req.url!);
    const remote = net.connect(targetPort, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
    });
    sockets.add(client as net.Socket);
    sockets.add(remote);
    client.on('close', () => remote.destroy());
    remote.on('close', () => client.destroy());
  });
  const upstreamPort = await listen(upstream);

  let remoteDns = false;
  const shared = await SharedBrowserProxy.open({
    remoteDns: () => remoteDns,
    resolver: async () => [{ address: '198.18.0.77', family: 4 }],
    upstream: {
      source: 'macos_static',
      forTarget: () => ({
        protocol: 'http:',
        host: '127.0.0.1',
        port: upstreamPort,
        username: '',
        password: '',
      }),
    },
  });
  t.after(async () => {
    await shared.close();
    for (const sock of sockets) sock.destroy();
    await close(upstream);
    await close(target);
  });

  const reg = shared.registerContext({ mode: 'public_web' });
  const targetUrl = new URL('http://shared.test/');
  await assert.rejects(() => reg.resolve(targetUrl.hostname, targetUrl), {
    code: 'BROWSER_PROXY_DNS_UNSUPPORTED',
  });

  remoteDns = true;
  await reg.resolve(targetUrl.hostname, targetUrl);
  const ok = await proxyRequest(
    reg.settings.server,
    basicAuth(reg.settings.username, reg.settings.password),
    targetUrl.href,
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.text, 'shared=shared.test');
  assert.deepEqual(tunnels, ['shared.test:80']);

  remoteDns = false;
  const blocked = await proxyRequest(
    reg.settings.server,
    basicAuth(reg.settings.username, reg.settings.password),
    targetUrl.href,
  );
  assert.equal(blocked.status, 502);
  assert.equal(reg.failure()?.code, 'BROWSER_PROXY_DNS_UNSUPPORTED');
  reg.unregister();
});

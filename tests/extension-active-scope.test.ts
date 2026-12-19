import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { ExtensionRegistry } from '../packages/extensions/src/registry.ts';

function setup(t: TestContext, file = ':memory:') {
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const registry = new ExtensionRegistry(db);
  for (const id of ['apple-design', 'other']) {
    registry.create({
      id, kind: 'skill', metadata: { name: id, description: id, version: '1' },
      files: [{ path: 'SKILL.md', encoding: 'utf8', content: '# Guide' }],
    });
  }
  const server = registry.create({
    id: 'tools', kind: 'mcp', name: 'Tools', node_id: 'local', trust: 'owner_trusted',
    allowed_tools: ['read', 'write'], transport: { type: 'stdio', command: process.execPath, cwd: process.cwd() },
  });
  const rule = registry.createBinding({
    id: 'project', scope: { type: 'project', target_id: 'work' }, allow: ['apple-design', 'other', 'tools'],
  }).definition;
  const context = { session_id: 'turn', project_id: 'work', provider: 'minimax' };
  const snapshot = registry.resolve(context).snapshot!;
  const stored = [JSON.stringify(snapshot), registry.encodeSnapshot(snapshot)];
  return { db, registry, context, rule, snapshot, server, stored };
}

test('mixed assignments revoke only the removed skill, even if restored before the next tool call', t => {
  const { registry, rule, snapshot, stored } = setup(t);
  registry.updateBinding(rule.id, 1, { ...rule, allow: ['other', 'tools'] });
  registry.updateBinding(rule.id, 2, rule);
  assert.doesNotThrow(() => registry.validateTurnSnapshot(snapshot));
  for (const raw of stored) {
    const access = registry.readTurnSnapshot(raw);
    assert.deepEqual([...access.revokedSkills], [['apple-design', 'BINDING_REVOKED']]);
    assert.deepEqual(access.snapshot, snapshot);
    assert.throws(() => registry.readSnapshot(raw, true), { code: 'BINDING_REVOKED' });
  }
  registry.updateBinding(rule.id, 3, { ...rule, allow: ['apple-design', 'other'] });
  registry.updateBinding(rule.id, 4, rule);
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'BINDING_REVOKED' });
  for (const raw of stored)
    assert.throws(() => registry.readTurnSnapshot(raw), { code: 'BINDING_REVOKED' });
});

test('a revoked skill cannot mask a later MCP restriction, including after re-enable', t => {
  const { registry, server, snapshot, stored } = setup(t);
  registry.archive('apple-design', 1);
  registry.update('tools', 1, { ...server.definition, allowed_tools: ['read'] });
  registry.update('tools', 2, server.definition);
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'EXTENSION_REVOKED' });
  for (const raw of stored)
    assert.throws(() => registry.readTurnSnapshot(raw), { code: 'EXTENSION_REVOKED' });
});

test('deny applies to selected capabilities only, without changing a frozen list or granting a new tool', t => {
  const { registry, context, rule, snapshot, stored } = setup(t);
  const skillOnly = registry.resolve({ ...context, extension_ids: ['other'] }).snapshot!;
  registry.createBinding({ id: 'deny', scope: rule.scope, deny: ['apple-design'] });
  assert.doesNotThrow(() => registry.validateTurnSnapshot(snapshot));
  for (const raw of stored)
    assert.deepEqual([...registry.readTurnSnapshot(raw).revokedSkills], [['apple-design', 'BINDING_REVOKED']]);
  registry.createBinding({ id: 'deny-tools', scope: rule.scope, deny: ['tools'] });
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'BINDING_REVOKED' });
  assert.doesNotThrow(() => registry.validateTurnSnapshot(skillOnly));
  assert.deepEqual(registry.readTurnSnapshot(registry.encodeSnapshot(skillOnly)).snapshot.extensions.map(e => e.definition.id), ['other']);
});

for (const matches of [true, false]) {
  test('a moved binding applies intermediate denies only in its matching scope: ' + matches, t => {
    const { registry, context } = setup(t);
    const rule = registry.createBinding({
      id: 'extra', scope: { type: 'global' }, allow: ['apple-design'],
    }).definition;
    const snapshot = registry.resolve(context).snapshot!;
    registry.updateBinding(rule.id, 1, {
      ...rule, scope: { type: 'project', target_id: matches ? context.project_id : 'elsewhere' }, deny: ['tools'],
    });
    registry.updateBinding(rule.id, 2, rule);
    const check = () => registry.validateTurnSnapshot(snapshot);
    if (matches) assert.throws(check, { code: 'BINDING_REVOKED' });
    else assert.doesNotThrow(check);
  });
}

test('skill withdrawal never bypasses snapshot integrity checks', t => {
  const { registry, snapshot, stored } = setup(t);
  registry.archive('apple-design', 1);
  const invalid = { code: 'INVALID_EXTENSION_SNAPSHOT' };
  assert.throws(() => registry.validateTurnSnapshot({ ...snapshot, extensions: [] }), invalid);
  for (const raw of stored) {
    const tampered = JSON.parse(raw);
    tampered.context.session_id = 'different';
    assert.throws(() => registry.readTurnSnapshot(JSON.stringify(tampered)), invalid);
  }
});

test('validateTurnSnapshot reuses successful validation while snapshot and extension metadata stay unchanged', t => {
  const { registry, snapshot } = setup(t);
  const parseSpy = t.mock.method(registry as any, 'parseSnapshot');
  const assignSpy = t.mock.method(registry as any, 'validateAssignments');
  const readRowSpy = t.mock.method(registry as any, 'readRow');

  registry.validateTurnSnapshot(snapshot);
  assert.equal(parseSpy.mock.callCount(), 1);
  assert.equal(assignSpy.mock.callCount(), 1);
  const reads = readRowSpy.mock.callCount();
  assert.ok(reads > 0);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.extensions), true);
  assert.equal(Object.isFrozen(snapshot.extensions[0]!.definition), true);
  assert.equal(Object.isFrozen((snapshot.extensions[0] as any).definition.files), true);

  // A frozen snapshot cannot be edited in place to bypass the identity cache.
  const before = JSON.stringify(snapshot);
  try {
    (snapshot.extensions[0]!.definition as any).name = 'tampered';
  } catch {}
  assert.equal(JSON.stringify(snapshot), before);

  // Repeat validation without database or snapshot changes does not parse or read definitions again.
  registry.validateTurnSnapshot(snapshot);
  assert.equal(parseSpy.mock.callCount(), 1);
  assert.equal(assignSpy.mock.callCount(), 1);
  assert.equal(readRowSpy.mock.callCount(), reads);
});

test('validateTurnSnapshot cache invalidates on extension disable and never caches failures', t => {
  const { registry, server, snapshot } = setup(t);
  const parseSpy = t.mock.method(registry as any, 'parseSnapshot');
  const readRowSpy = t.mock.method(registry as any, 'readRow');
  registry.validateTurnSnapshot(snapshot);
  const baselineParse = parseSpy.mock.callCount();
  const baselineReads = readRowSpy.mock.callCount();

  registry.update('tools', server.revision, { ...server.definition, enabled: false });
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'EXTENSION_REVOKED' });
  assert.equal(parseSpy.mock.callCount(), baselineParse + 1);
  assert.ok(readRowSpy.mock.callCount() > baselineReads);
  const failedParse = parseSpy.mock.callCount();
  const failedReads = readRowSpy.mock.callCount();

  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'EXTENSION_REVOKED' });
  assert.equal(parseSpy.mock.callCount(), failedParse + 1);
  assert.ok(readRowSpy.mock.callCount() > failedReads);
});

test('validateTurnSnapshot cache invalidates on archive and binding changes', t => {
  const archived = setup(t);
  const archiveParse = t.mock.method(archived.registry as any, 'parseSnapshot');
  archived.registry.validateTurnSnapshot(archived.snapshot);
  const beforeArchive = archiveParse.mock.callCount();
  archived.registry.archive('tools', 1);
  assert.throws(() => archived.registry.validateTurnSnapshot(archived.snapshot), {
    code: 'EXTENSION_REVOKED',
  });
  assert.equal(archiveParse.mock.callCount(), beforeArchive + 1);

  const denied = setup(t);
  const denyParse = t.mock.method(denied.registry as any, 'parseSnapshot');
  denied.registry.validateTurnSnapshot(denied.snapshot);
  const beforeDeny = denyParse.mock.callCount();
  denied.registry.createBinding({
    id: 'deny-tools',
    scope: { type: 'global' },
    deny: ['tools'],
  });
  assert.throws(() => denied.registry.validateTurnSnapshot(denied.snapshot), {
    code: 'BINDING_REVOKED',
  });
  assert.equal(denyParse.mock.callCount(), beforeDeny + 1);
});

test('validateTurnSnapshot cache invalidates on direct SQLite metadata and revision row changes', t => {
  const metadata = setup(t);
  const metadataParse = t.mock.method(metadata.registry as any, 'parseSnapshot');
  metadata.registry.validateTurnSnapshot(metadata.snapshot);
  const beforeMetadata = metadataParse.mock.callCount();
  metadata.db
    .prepare(
      "UPDATE extensions SET archived_at=?, updated_at=?, revision=revision+1, revocation_epoch=revocation_epoch+1 WHERE id='tools'",
    )
    .run('2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z');
  assert.throws(() => metadata.registry.validateTurnSnapshot(metadata.snapshot), {
    code: 'EXTENSION_REVOKED',
  });
  assert.equal(metadataParse.mock.callCount(), beforeMetadata + 1);

  const revision = setup(t);
  const revisionParse = t.mock.method(revision.registry as any, 'parseSnapshot');
  revision.registry.validateTurnSnapshot(revision.snapshot);
  const beforeRevision = revisionParse.mock.callCount();
  revision.db.exec("DELETE FROM extensions_revisions WHERE id='tools' AND revision=1");
  assert.throws(() => revision.registry.validateTurnSnapshot(revision.snapshot), {
    code: 'INVALID_EXTENSION_SNAPSHOT',
  });
  assert.equal(revisionParse.mock.callCount(), beforeRevision + 1);
});

for (const table of ['extensions', 'extensions_revisions', 'extension_bindings', 'extension_bindings_revisions']) {
  test(`turn validation detects definition_json-only edits to ${table}`, t => {
    const { db, registry, snapshot, stored } = setup(t);
    registry.readTurnSnapshot(stored[1]!);
    registry.validateTurnSnapshot(snapshot);
    const id = table.startsWith('extension_bindings') ? 'project' : 'tools';
    db.prepare(`UPDATE ${table} SET definition_json=json_set(definition_json,'$.enabled',json('false')) WHERE id=?`).run(id);
    for (const input of [snapshot, snapshot, structuredClone(snapshot)])
      assert.throws(() => registry.validateTurnSnapshot(input), { code: 'INVALID_CONFIG' });
    assert.throws(() => registry.readTurnSnapshot(stored[1]!), { code: 'INVALID_CONFIG' });
  });
}

test('turn generation tracks external writes without persisting triggers', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'extension-generation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'extensions.db');
  const { db, registry, snapshot } = setup(t, file);
  new ExtensionRegistry(db);
  assert.equal(db.prepare("SELECT count(*) n FROM main.sqlite_schema WHERE type='trigger'").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM temp.sqlite_schema WHERE type='trigger'").get()!.n, 12);
  registry.validateTurnSnapshot(snapshot);
  const other = new DatabaseSync(file);
  try {
    other.exec("UPDATE extensions SET definition_json=json_set(definition_json,'$.enabled',json('false')) WHERE id='tools'");
    assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'INVALID_CONFIG' });
  } finally {
    other.close();
  }
});

test('rollback cannot reuse a cached generation for a different edit', t => {
  const { db, registry, snapshot } = setup(t);
  db.exec("SAVEPOINT first; UPDATE extensions SET updated_at=updated_at WHERE id='tools'");
  registry.validateTurnSnapshot(snapshot);
  db.exec("ROLLBACK TO first; RELEASE first; UPDATE extensions SET revocation_epoch=revocation_epoch+1 WHERE id='tools'");
  assert.throws(() => registry.validateTurnSnapshot(snapshot), { code: 'EXTENSION_REVOKED' });
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Client } from 'ssh2';
import { CheckoutLeases } from '../packages/coordinator/src/checkout-leases.ts';
import { ExecutionScheduler } from '../packages/coordinator/src/execution-scheduler.ts';
import { SshPool } from '../packages/coordinator/src/ssh-pool.ts';
import { TeamScheduler } from '../packages/coordinator/src/team-scheduler.ts';
import {
  RuntimeIdleRetirementInbox,
  requestRuntimeIdleStop,
} from '../packages/agent-host/src/runtime-idle-retirement.ts';
import {
  RuntimeShutdownInbox,
  runtimeShutdownFilename,
} from '../packages/agent-host/src/runtime-shutdown.ts';

test('ExecutionScheduler arms pump timer only while queued/node-tracked and disarms when idle', async () => {
  const db = new DatabaseSync(':memory:');
  const scheduler = new ExecutionScheduler(db, { pumpIntervalMs: 50 });
  try {
    assert.equal((scheduler as unknown as { timer?: unknown }).timer, undefined);

    const releaseFirst = await scheduler.acquire(
      {
        id: 'turn-1',
        project_id: 'proj-1',
        node_id: 'local',
        provider: 'codex',
        runtime: 'rt-1',
      },
      new AbortController().signal,
    );
    // Second ticket on same exclusive runtime stays queued -> timer must arm
    const secondAbort = new AbortController();
    const secondPromise = scheduler.acquire(
      {
        id: 'turn-2',
        project_id: 'proj-1',
        node_id: 'local',
        provider: 'codex',
        runtime: 'rt-1',
      },
      secondAbort.signal,
    );
    assert.notEqual((scheduler as unknown as { timer?: unknown }).timer, undefined);

    secondAbort.abort();
    await assert.rejects(secondPromise, /CANCELLED|cancelled/i);
    releaseFirst();

    // After queue empties and nodes reset, timer disarms cleanly
    assert.equal((scheduler as unknown as { timer?: unknown }).timer, undefined);
  } finally {
    scheduler.close();
    db.close();
  }
});

test('SshPool arms reap timer only when connections exist and disarms once empty', () => {
  const pool = new SshPool(async () => {
    throw new Error('unused');
  });
  try {
    assert.equal((pool as unknown as { timer?: unknown }).timer, undefined);

    const fakeClient = Object.assign(new EventEmitter(), {
      end: () => fakeClient.emit('close'),
      destroy: () => fakeClient.emit('close'),
    }) as unknown as Client;

    pool.adopt(fakeClient);
    assert.notEqual((pool as unknown as { timer?: unknown }).timer, undefined);

    (fakeClient as unknown as EventEmitter).emit('close');
    assert.equal((pool as unknown as { timer?: unknown }).timer, undefined);
  } finally {
    pool.close();
  }
});

test('TeamScheduler backs off when idle and wakes immediately when active work arrives', async () => {
  let listCalls = 0;
  let running = false;
  const fakeStore = {
    list: () => {
      listCalls++;
      if (!running) return [];
      return [
        {
          definition: { id: 'team-1', project_id: 'proj-1', members: [], limits: { max_concurrent: 2, max_coordination_rounds: 3 } },
          status: 'running',
          review_requested: true,
          supervisor_term: 1,
          coordination_rounds: 0,
        },
      ];
    },
    get: () => ({
      definition: { id: 'team-1', project_id: 'proj-1', members: [], limits: { max_concurrent: 2, max_coordination_rounds: 3 } },
      status: running ? 'running' : 'paused',
      review_requested: true,
      supervisor_term: 1,
      coordination_rounds: 0,
    }),
    jobs: () => [],
    getJob: () => {
      throw new Error('unused');
    },
    currentBudgetJobIds: () => [],
    dependencySatisfied: () => true,
    needsAttention: () => {},
  };
  const scheduler = new TeamScheduler(
    fakeStore as unknown as ConstructorParameters<typeof TeamScheduler>[0],
    {
      availableSlots: () => 2,
      projectState: () => ({ open: true, fenced: false, write_busy: false }),
      profileBusy: () => false,
      validate: async () => {},
      launch: async () => ({ kind: 'started' as const, session_id: 's', grant_id: 'g' }),
      session: () => null,
      cancel: async () => {},
    },
    { interval_ms: 50, auto_start: true },
  );
  try {
    await new Promise((r) => setTimeout(r, 220));
    // Only the initial startup tick ran; idle backoff prevented 4+ fast 50ms polls
    assert.equal(listCalls, 1);

    // Waking with an active team resumes fast cadence immediately
    running = true;
    scheduler.wake();
    await new Promise((r) => setTimeout(r, 180));
    assert.ok(listCalls >= 3, `Expected fast cadence when active, got ${listCalls} list calls`);
  } finally {
    running = false;
    await scheduler.close();
  }
});

test('CheckoutLeases.hasLeases tracks empty vs occupied state without redundant idle scans', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const leases = new CheckoutLeases(db);
    // Initial check before first list() is conservative (true)
    assert.equal(leases.hasLeases(), true);
    assert.deepEqual(leases.list(), []);
    assert.equal(leases.hasLeases(), false);

    const acquired = leases.tryAcquire({
      physical_checkout_key: 'local:/repo',
      project_id: 'proj-1',
      checkout_id: 'primary',
      checkout_generation: 1,
      owner_kind: 'session',
      owner_id: 'sess-1',
    });
    assert.equal(acquired.ok, true);
    assert.equal(leases.hasLeases(), true);

    const released = leases.completeRelease('local:/repo', 'sess-1', {
      grant_revoked: true,
      host_quiescent: true,
      worker_stopped_or_reconciled: true,
    });
    assert.equal(released.released, true);
    assert.deepEqual(leases.list(), []);
    assert.equal(leases.hasLeases(), false);
  } finally {
    db.close();
  }
});

test('RuntimeShutdownInbox and RuntimeIdleRetirementInbox deliver promptly via fs.watch with low-frequency fallback', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-power-inbox-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const lease = 'a'.repeat(48);

  let shutdownCount = 0;
  const shutdownInbox = await RuntimeShutdownInbox.open(dir, lease, () => {
    shutdownCount++;
  });
  t.after(() => shutdownInbox.close());

  const closePath = path.join(dir, runtimeShutdownFilename(lease));
  await fs.writeFile(
    closePath,
    JSON.stringify({ version: 1, lease, action: 'close' }),
    { mode: 0o600 },
  );
  const shutdownStart = Date.now();
  while (shutdownCount === 0 && Date.now() - shutdownStart < 1500) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(shutdownCount, 1);

  let idleStopped = 0;
  const idleInbox = await RuntimeIdleRetirementInbox.open(
    dir,
    lease,
    () => true,
    () => {
      idleStopped++;
    },
  );
  t.after(() => idleInbox.close());
  const idleRes = await requestRuntimeIdleStop(
    dir,
    lease,
    { session_id: 's1', native_session_id: 'n1' },
    AbortSignal.timeout(2000),
  );
  assert.equal(idleRes.status, 'stopped');
  assert.equal(idleStopped, 1);
});

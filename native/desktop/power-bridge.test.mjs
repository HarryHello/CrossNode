import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('./power-bridge.js', import.meta.url), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

function loadBridge(window) {
  const events = [];
  const CustomEvent = class {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail;
    }
  };
  window.top = window;
  window.dispatchEvent = (event) => events.push(event);
  runInNewContext(source, { window, CustomEvent });
  return events;
}

test('top frame initializes state and dispatches only changed merged patches', () => {
  const window = {};
  const events = loadBridge(window);
  assert.deepEqual(plain(window.__crossnodeDesktopPowerState), {
    occluded: false,
    minimized: false,
    focused: true,
    visible: true,
  });
  assert.equal(typeof window.__crossnodeApplyDesktopPowerState, 'function');
  assert.equal(events.length, 0);

  assert.equal(
    window.__crossnodeApplyDesktopPowerState({ occluded: true, focused: false, bogus: true, minimized: 'no' }),
    true,
  );
  assert.deepEqual(plain(window.__crossnodeDesktopPowerState), {
    occluded: true,
    minimized: false,
    focused: false,
    visible: true,
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'crossnode:desktop-power');
  assert.deepEqual(plain(events[0].detail), {
    occluded: true,
    minimized: false,
    focused: false,
    visible: true,
  });

  // Unchanged values (and non-objects) are deduplicated without events.
  assert.equal(window.__crossnodeApplyDesktopPowerState({ occluded: true }), false);
  assert.equal(window.__crossnodeApplyDesktopPowerState({ minimized: false, focused: false }), false);
  assert.equal(window.__crossnodeApplyDesktopPowerState(null), false);
  assert.equal(window.__crossnodeApplyDesktopPowerState('invalid'), false);
  assert.equal(events.length, 1);

  // The next state change merges onto the previous state, not onto the patch.
  assert.equal(window.__crossnodeApplyDesktopPowerState({ minimized: true, visible: false }), true);
  assert.deepEqual(plain(events.at(-1).detail), {
    occluded: true,
    minimized: true,
    focused: false,
    visible: false,
  });
  assert.equal(events.length, 2);

  // lib-power may reassign the public property while merging details; the bridge
  // must still publish subsequent updates through it.
  window.__crossnodeDesktopPowerState = { ...window.__crossnodeDesktopPowerState };
  assert.equal(window.__crossnodeApplyDesktopPowerState({ occluded: false, focused: true }), true);
  assert.deepEqual(plain(window.__crossnodeDesktopPowerState), {
    occluded: false,
    minimized: true,
    focused: true,
    visible: false,
  });
  assert.equal(events.length, 3);
});

test('each boolean field participates in bridge change detection', () => {
  const window = {};
  const events = loadBridge(window);
  for (const patch of [
    { occluded: true },
    { occluded: false, minimized: true },
    { minimized: false, focused: false },
    { focused: true, visible: false },
    { visible: true },
  ]) {
    assert.equal(window.__crossnodeApplyDesktopPowerState(patch), true);
  }
  assert.equal(events.length, 5);
});

test('subframes do not receive the desktop power bridge', () => {
  const window = { top: {} };
  runInNewContext(source, { window });
  assert.equal(window.__crossnodeDesktopPowerState, undefined);
  assert.equal(window.__crossnodeApplyDesktopPowerState, undefined);
});

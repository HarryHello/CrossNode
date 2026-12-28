import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveChatScroll,
  resolveChatWheel,
} from '../packages/workbench/src/lib-chat-scroll.ts';

test('single upward wheel notch (< 80px) detaches auto-follow and does not re-attach on smooth scroll frames', () => {
  const clientHeight = 800;
  const scrollHeight = 2000;
  let scrollTop = 1200; // pinned at bottom (distance = 0)
  let lastScrollTop = scrollTop;
  let stayAtBottom = true;

  // 1. Wheel up immediately detaches before the first scroll frame commits.
  stayAtBottom = resolveChatWheel(
    { scrollTop, scrollHeight, clientHeight },
    { deltaY: -100, ctrlKey: false, metaKey: false },
    stayAtBottom,
  );
  assert.equal(stayAtBottom, false);

  // 2. Even if a queued scroll event fires before scrollTop moves, it must stay detached.
  let next = resolveChatScroll({
    scrollTop,
    scrollHeight,
    clientHeight,
    stayAtBottom,
    lastScrollTop,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);

  // 3. Smooth wheel frames move upward by small amounts (1px, 15px, 38px, 60px) — all < 80px.
  for (const offset of [1, 15, 38, 60]) {
    scrollTop = 1200 - offset;
    next = resolveChatScroll({
      scrollTop,
      scrollHeight,
      clientHeight,
      stayAtBottom,
      lastScrollTop,
      restoring: false,
    });
    stayAtBottom = next.stayAtBottom;
    lastScrollTop = next.lastScrollTop;
    assert.equal(stayAtBottom, false, `must stay detached at distance ${offset}px`);
    assert.equal(next.pinToBottom, false);
  }

  // 4. Subsequent streaming content growth does not pull the reader back to the bottom.
  next = resolveChatScroll({
    scrollTop,
    scrollHeight: scrollHeight + 400,
    clientHeight,
    stayAtBottom,
    lastScrollTop,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);
});

test('upward scroll without wheel event (scrollbar drag / keyboard) also detaches within 80px', () => {
  const next = resolveChatScroll({
    scrollTop: 1160, // moved up 40px from bottom
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);
  assert.equal(next.pinToBottom, false);
});

test('actively scrolling downward back to bottom re-attaches auto-follow', () => {
  // Scrolling down partway (still 40px from bottom) does not prematurely re-attach.
  let next = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1100,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, false);

  // Reaching within 16px of bottom while moving downward re-attaches.
  next = resolveChatScroll({
    scrollTop: 1192,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1160,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.jumpVisible, false);
  assert.equal(next.clearFresh, true);
});

test('async content growth and content shrink while pinned keep auto-follow active', () => {
  // Content grows by 900px while scrollTop did not move upward.
  let next = resolveChatScroll({
    scrollTop: 1200,
    scrollHeight: 2900,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.pinToBottom, true);

  // Content shrinks by 40px and browser clamps scrollTop downward to new max (distance = 0).
  next = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 1960,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(next.stayAtBottom, true);
  assert.equal(next.pinToBottom, false);
});

test('wheel guards ignore non-scrollable views, zoom modifiers, and horizontal swipes', () => {
  // Already at top of short view: wheel up does not detach.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 0, scrollHeight: 600, clientHeight: 800 },
      { deltaY: -100, ctrlKey: false, metaKey: false },
      true,
    ),
    true,
  );
  // Ctrl+wheel zoom or Shift+wheel horizontal scroll does not detach.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 500, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -100, ctrlKey: true, metaKey: false },
      true,
    ),
    true,
  );
  assert.equal(
    resolveChatWheel(
      { scrollTop: 500, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -20, deltaX: 80, ctrlKey: false, metaKey: false },
      true,
    ),
    true,
  );
  // Wheel down while already at bottom re-attaches.
  assert.equal(
    resolveChatWheel(
      { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: 100, ctrlKey: false, metaKey: false },
      false,
    ),
    true,
  );
});

test('native scroll-anchor compensation above viewport does not falsely re-attach stayAtBottom', () => {
  // User scrolled up 10px from bottom (detached, distance = 10).
  // Above-viewport content grows by +140px; browser scroll anchoring adds +140px to scrollTop,
  // leaving distance unchanged at 10px. Must NOT re-attach.
  const anchored = resolveChatScroll({
    scrollTop: 1330,
    scrollHeight: 2140,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1190,
    lastDistance: 10,
    restoring: false,
  });
  assert.equal(anchored.stayAtBottom, false);
  assert.equal(anchored.lastDistance, 10);

  // Genuine downward scroll reduces distance from 10px to 0px -> re-attaches.
  const scrolledDown = resolveChatScroll({
    scrollTop: 1340,
    scrollHeight: 2140,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1330,
    lastDistance: 10,
    restoring: false,
  });
  assert.equal(scrolledDown.stayAtBottom, true);
});

test('slightly diagonal MacBook trackpad upward swipe detaches immediately', () => {
  assert.equal(
    resolveChatWheel(
      { scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 },
      { deltaY: -3, deltaX: 4, ctrlKey: false, metaKey: false },
      true,
    ),
    false,
  );
});

test('subpixel Retina trackpad upward scroll detaches immediately', () => {
  // A 0.3px upward nudge away from the bottom must detach rather than keep the pin.
  const fromBottom = resolveChatScroll({
    scrollTop: 1199.7,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1200,
    restoring: false,
  });
  assert.equal(fromBottom.stayAtBottom, false);
  assert.equal(fromBottom.pinToBottom, false);

  // Subpixel upward frame mid-transcript (old 0.5px threshold missed it and snapped back).
  const subpixel = resolveChatScroll({
    scrollTop: 1160.3,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1160.6,
    restoring: false,
  });
  assert.equal(subpixel.stayAtBottom, false);
  assert.equal(subpixel.pinToBottom, false);
});

test('unchanged max scrollTop with distance from bottom detaches instead of snapping back', () => {
  // The compositor already moved scrollTop up before onWheel ran, while true max scrollTop
  // had not grown. This must detach instead of returning pinToBottom.
  const detached = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1160,
    lastDistance: 0,
    lastMaxScrollTop: 1200,
    restoring: false,
  });
  assert.equal(detached.stayAtBottom, false);
  assert.equal(detached.pinToBottom, false);

  // Actual content growth still pins a reader who remains at the bottom.
  const grew = resolveChatScroll({
    scrollTop: 1160,
    scrollHeight: 2900,
    clientHeight: 800,
    stayAtBottom: true,
    lastScrollTop: 1160,
    lastDistance: 0,
    lastMaxScrollTop: 1200,
    restoring: false,
  });
  assert.equal(grew.stayAtBottom, true);
  assert.equal(grew.pinToBottom, true);
});

test('suppressReattach prevents rubber-band bounce-back right after an upward swipe', () => {
  const held = resolveChatScroll({
    scrollTop: 1192,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1184,
    lastDistance: 16,
    suppressReattach: true,
    restoring: false,
  });
  assert.equal(held.stayAtBottom, false);
  assert.equal(held.pinToBottom, false);

  // Once the brief hold expires the same downward movement can re-attach.
  const released = resolveChatScroll({
    scrollTop: 1192,
    scrollHeight: 2000,
    clientHeight: 800,
    stayAtBottom: false,
    lastScrollTop: 1184,
    lastDistance: 16,
    suppressReattach: false,
    restoring: false,
  });
  assert.equal(released.stayAtBottom, true);
});

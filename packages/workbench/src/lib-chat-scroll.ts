export const CHAT_SCROLL_BOTTOM_EPSILON = 2;
export const CHAT_SCROLL_REATTACH_DISTANCE = 16;
export const CHAT_SCROLL_JUMP_DISTANCE = 240;

export interface ChatScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ChatScrollTransitionInput extends ChatScrollMetrics {
  stayAtBottom: boolean;
  lastScrollTop: number;
  lastDistance?: number;
  /** Previous max scrollTop (`scrollHeight - clientHeight`), to tell content growth from a reader scrolling up. */
  lastMaxScrollTop?: number;
  /** True briefly after an upward wheel gesture so momentum/rubber-band frames cannot re-attach. */
  suppressReattach?: boolean;
  restoring: boolean;
}

export interface ChatScrollTransitionResult {
  stayAtBottom: boolean;
  pinToBottom: boolean;
  jumpVisible: boolean;
  clearFresh: boolean;
  lastScrollTop: number;
  lastDistance: number;
}

export function resolveChatScroll(input: ChatScrollTransitionInput): ChatScrollTransitionResult {
  const { scrollTop, scrollHeight, clientHeight, lastScrollTop, restoring } = input;
  const distance = scrollHeight - scrollTop - clientHeight;
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const fitsViewport = scrollHeight <= clientHeight + CHAT_SCROLL_BOTTOM_EPSILON;
  // Retina trackpads deliver subpixel upward frames; treat any >0.25px upward move as a scroll.
  const movedUp = scrollTop < lastScrollTop - 0.25;
  const movedDown = scrollTop > lastScrollTop + 0.5;
  // Native scroll anchoring increases scrollTop and scrollHeight by the same delta when
  // above-viewport content grows, leaving distance unchanged; only genuine downward scrolling
  // reduces distance toward the bottom.
  const distanceDecreased =
    input.lastDistance === undefined ? movedDown : distance < input.lastDistance - 0.5;

  if (fitsViewport) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Keep bottom pin when already pinned and still at the bottom (including when content
  // shrinks and the browser clamps scrollTop downward to the new max scrollTop). A genuine
  // upward scroll—even subpixel—detaches instead of bouncing back.
  if (input.stayAtBottom && distance <= CHAT_SCROLL_BOTTOM_EPSILON && !(movedUp && distance > 0.25)) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Any upward scroll detaches auto-follow immediately, including a single wheel notch
  // or the early frames of a smooth wheel scroll while still near the bottom.
  if (movedUp) {
    return {
      stayAtBottom: false,
      pinToBottom: false,
      jumpVisible: distance > CHAT_SCROLL_JUMP_DISTANCE,
      clearFresh: false,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Re-attach only when the reader actively scrolls downward back to the bottom,
  // and not during the brief hold after an upward swipe (rubber-band frames).
  if (
    !input.suppressReattach &&
    !input.stayAtBottom &&
    movedDown &&
    distanceDecreased &&
    distance <= CHAT_SCROLL_REATTACH_DISTANCE
  ) {
    return {
      stayAtBottom: true,
      pinToBottom: false,
      jumpVisible: false,
      clearFresh: true,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  // Async images, changes cards, fonts or floating header/footer measurements can grow
  // scrollHeight before a queued programmatic scroll event fires. Never detach a reader
  // who was pinned to the bottom unless scrollTop actually moved upward. If we know the
  // previous max scrollTop and it did not grow, the reader moved away from the bottom:
  // detach instead of snapping back (compositor scrolling can run before onWheel).
  if (input.stayAtBottom && !restoring) {
    const contentGrew =
      input.lastMaxScrollTop === undefined ||
      maxScrollTop > input.lastMaxScrollTop + 0.5;
    if (contentGrew) {
      return {
        stayAtBottom: true,
        pinToBottom: true,
        jumpVisible: false,
        clearFresh: true,
        lastScrollTop: scrollTop,
        lastDistance: 0,
      };
    }
    return {
      stayAtBottom: false,
      pinToBottom: false,
      jumpVisible: distance > CHAT_SCROLL_JUMP_DISTANCE,
      clearFresh: false,
      lastScrollTop: scrollTop,
      lastDistance: distance,
    };
  }

  return {
    stayAtBottom: false,
    pinToBottom: false,
    jumpVisible: distance > CHAT_SCROLL_JUMP_DISTANCE,
    clearFresh: false,
    lastScrollTop: scrollTop,
    lastDistance: distance,
  };
}

export function resolveChatWheel(
  metrics: ChatScrollMetrics,
  event: { deltaY: number; deltaX?: number; ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean },
  stayAtBottom: boolean,
): boolean {
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.deltaY === 0 ||
    Math.abs(event.deltaX ?? 0) > Math.abs(event.deltaY) * 1.5
  ) {
    return stayAtBottom;
  }
  if (event.deltaY < 0 && metrics.scrollTop > 0) return false;
  if (
    event.deltaY > 0 &&
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= CHAT_SCROLL_BOTTOM_EPSILON
  ) {
    return true;
  }
  return stayAtBottom;
}

import { useEffect, useRef } from 'react';
import { getPowerState, subscribePowerState } from './lib-power.ts';

/** Calls `fn` whenever any dependency changes after the first render (SSE tick → refresh). */
export function useOnChange(fn: () => void, deps: unknown[]) {
  const first = useRef(true);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    ref.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Light polling while active; slows 2x in background and stops completely when paused/occluded. */
export function useVisiblePoll(fn: () => void, ms: number) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      timer = undefined;
      const state = getPowerState();
      if (state === 'paused') return;
      const cadence = state === 'background' ? ms * 2 : ms;
      timer = setInterval(() => {
        if (getPowerState() !== 'paused') ref.current();
      }, cadence);
    };
    sync();
    const unsub = subscribePowerState(sync);
    return () => {
      clearInterval(timer);
      unsub();
    };
  }, [ms]);
}

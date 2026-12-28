(() => {
  if (window.top !== window) return;
  const fields = ['occluded', 'minimized', 'focused', 'visible'];
  const state = { occluded: false, minimized: false, focused: true, visible: true };
  // Keep the property writable: lib-power also merges/dispatches desktop state.
  window.__crossnodeDesktopPowerState = { ...state };
  const apply = (patch) => {
    if (!patch || typeof patch !== 'object') return false;
    let changed = false;
    for (const field of fields) {
      const value = patch[field];
      if (typeof value !== 'boolean' || state[field] === value) continue;
      state[field] = value;
      changed = true;
    }
    if (!changed) return false;
    const detail = { ...state };
    window.__crossnodeDesktopPowerState = { ...detail };
    window.dispatchEvent(new CustomEvent('crossnode:desktop-power', { detail }));
    return true;
  };
  window.__crossnodeApplyDesktopPowerState = apply;
})();

use std::sync::{Arc, Mutex};

use tauri::WebviewWindow;

/// Window lifecycle state forwarded to `power-bridge.js`. The workbench power
/// tier treats occlusion, minimization, or a hidden window as paused and a
/// visible but unfocused window as background.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DesktopPowerState {
    pub occluded: bool,
    pub minimized: bool,
    pub focused: bool,
    pub visible: bool,
}

impl DesktopPowerState {
    pub const INITIAL: Self = Self {
        occluded: false,
        minimized: false,
        focused: true,
        visible: true,
    };

    /// The bridge merges this boolean patch and only dispatches on a change.
    pub fn js_script(self) -> String {
        format!(
            "window.__crossnodeApplyDesktopPowerState && window.__crossnodeApplyDesktopPowerState({{\"occluded\":{},\"minimized\":{},\"focused\":{},\"visible\":{}}});",
            self.occluded, self.minimized, self.focused, self.visible
        )
    }
}

impl Default for DesktopPowerState {
    fn default() -> Self {
        Self::INITIAL
    }
}

/// Remembers the last state evaluated into the Owner document so lifecycle
/// callbacks stay event-driven and never evaluate an unchanged state.
#[derive(Debug, Default)]
pub struct PowerTracker {
    last_pushed: Option<DesktopPowerState>,
}

impl PowerTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// `force` is used once after the Owner page finishes loading so a fresh
    /// document receives the current state even when it matches the previous
    /// document's last push.
    pub fn update(&mut self, next: DesktopPowerState, force: bool) -> Option<DesktopPowerState> {
        if !force && self.last_pushed == Some(next) {
            return None;
        }
        self.last_pushed = Some(next);
        Some(next)
    }
}

/// Evaluate the bridge only when the state differs from the last pushed state.
pub fn push_power_state(
    window: &WebviewWindow,
    tracker: &Arc<Mutex<PowerTracker>>,
    next: DesktopPowerState,
    force: bool,
) {
    let Some(state) = tracker
        .lock()
        .ok()
        .and_then(|mut tracker| tracker.update(next, force))
    else {
        return;
    };
    let _ = window.eval(state.js_script());
}

/// Tauri-only sampling for Windows/Linux (and macOS fallback when native
/// AppKit occlusion state is unavailable).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn sample_tauri_power_state(
    window: &WebviewWindow,
    focused_override: Option<bool>,
) -> DesktopPowerState {
    let minimized = window.is_minimized().unwrap_or(false);
    let visible = window.is_visible().unwrap_or(true);
    let focused = if minimized {
        false
    } else {
        focused_override.unwrap_or_else(|| window.is_focused().unwrap_or(true))
    };
    DesktopPowerState {
        occluded: false,
        minimized,
        focused,
        visible,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(occluded: bool, minimized: bool, focused: bool, visible: bool) -> DesktopPowerState {
        DesktopPowerState {
            occluded,
            minimized,
            focused,
            visible,
        }
    }

    #[test]
    fn initial_state_and_script_match_the_bridge_contract() {
        let initial = DesktopPowerState::INITIAL;
        assert_eq!(initial, state(false, false, true, true));
        assert_eq!(DesktopPowerState::default(), initial);
        assert_eq!(
            initial.js_script(),
            "window.__crossnodeApplyDesktopPowerState && window.__crossnodeApplyDesktopPowerState({\"occluded\":false,\"minimized\":false,\"focused\":true,\"visible\":true});"
        );
        assert_eq!(
            state(true, true, false, false).js_script(),
            "window.__crossnodeApplyDesktopPowerState && window.__crossnodeApplyDesktopPowerState({\"occluded\":true,\"minimized\":true,\"focused\":false,\"visible\":false});"
        );
    }

    #[test]
    fn tracker_pushes_first_state_and_deduplicates_unchanged_transitions() {
        let mut tracker = PowerTracker::new();
        let initial = DesktopPowerState::INITIAL;
        assert_eq!(tracker.update(initial, false), Some(initial));
        assert_eq!(tracker.update(initial, false), None);

        let occluded = state(true, false, false, true);
        assert_eq!(tracker.update(occluded, false), Some(occluded));
        assert_eq!(tracker.update(occluded, false), None);

        let minimized = state(false, true, false, true);
        assert_eq!(tracker.update(minimized, false), Some(minimized));
        let hidden = state(false, false, false, false);
        assert_eq!(tracker.update(hidden, false), Some(hidden));
        assert_eq!(tracker.update(initial, false), Some(initial));
        assert_eq!(tracker.update(initial, false), None);

        // A fresh Owner document must receive the current state even when it
        // matches the last state pushed before navigation/reload.
        assert_eq!(tracker.update(initial, true), Some(initial));
        assert_eq!(tracker.update(initial, false), None);
    }

    #[test]
    fn every_field_participates_in_change_detection() {
        let mut tracker = PowerTracker::new();
        let initial = DesktopPowerState::INITIAL;
        tracker.update(initial, false);
        for next in [
            state(true, false, true, true),
            state(false, true, true, true),
            state(false, false, false, true),
            state(false, false, true, false),
        ] {
            assert_eq!(tracker.update(next, false), Some(next));
            assert_eq!(tracker.update(next, false), None);
        }
    }
}

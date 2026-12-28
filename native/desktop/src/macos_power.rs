//! Event-driven macOS window lifecycle bridge: AppKit occlusion/hide/minimize
//! notifications feed the shared desktop power state without polling threads.
use std::{cell::RefCell, ptr::NonNull, sync::Arc};

use block2::RcBlock;
use objc2::{
    MainThreadMarker,
    rc::Retained,
    runtime::{AnyObject, NSObjectProtocol, ProtocolObject},
};
use objc2_app_kit::{
    NSApplication, NSApplicationDidHideNotification, NSApplicationDidUnhideNotification,
    NSWindow, NSWindowDidChangeOcclusionStateNotification,
    NSWindowDidDeminiaturizeNotification, NSWindowDidMiniaturizeNotification,
    NSWindowOcclusionState,
};
use objc2_foundation::{NSNotification, NSNotificationCenter};
use tauri::WebviewWindow;

use crate::power_state::DesktopPowerState;

thread_local! {
    static POWER_OBSERVERS: RefCell<Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>> =
        RefCell::new(Vec::new());
}

/// Sample the current macOS window lifecycle state. AppKit state is only
/// available on the main thread; if a caller ever runs elsewhere, keep the
/// window running rather than falsely pausing it.
pub fn sample_power_state(
    window: &WebviewWindow,
    focused_override: Option<bool>,
) -> DesktopPowerState {
    let minimized = window.is_minimized().unwrap_or(false);
    let focused = if minimized {
        false
    } else {
        focused_override.unwrap_or_else(|| window.is_focused().unwrap_or(true))
    };
    let (app_hidden, occlusion_visible) = native_visibility(window);
    let visible = window.is_visible().unwrap_or(true) && !app_hidden;
    DesktopPowerState {
        occluded: app_hidden || !occlusion_visible,
        minimized,
        focused,
        visible,
    }
}

fn native_visibility(window: &WebviewWindow) -> (bool, bool) {
    let Some(mtm) = MainThreadMarker::new() else {
        return (false, true);
    };
    let app_hidden = NSApplication::sharedApplication(mtm).isHidden();
    let occlusion_visible = window
        .ns_window()
        .ok()
        .filter(|pointer| !pointer.is_null())
        .is_none_or(|pointer| {
            // SAFETY: Tauri returns the live NSWindow pointer on the main
            // thread; AppKit owns the object for the lifetime of the window.
            let ns_window: &NSWindow = unsafe { &*pointer.cast::<NSWindow>() };
            ns_window
                .occlusionState()
                .contains(NSWindowOcclusionState::Visible)
        });
    (app_hidden, occlusion_visible)
}

/// Register lightweight AppKit observers on the main window and application.
/// Tokens stay in a main-thread local and are removed in `cleanup_power_observers`.
pub fn observe_power_notifications(
    window: &WebviewWindow,
    callback: Arc<dyn Fn() + Send + Sync>,
) {
    if MainThreadMarker::new().is_none() {
        return;
    }
    let center = NSNotificationCenter::defaultCenter();
    if let Ok(pointer) = window.ns_window() {
        if !pointer.is_null() {
            // SAFETY: The NSWindow object is cast only as a notification
            // filter; the center does not retain it beyond our token lifetime.
            let object: &AnyObject = unsafe { &*pointer.cast::<AnyObject>() };
            // SAFETY: AppKit notification name statics are immutable.
            let names = unsafe {
                [
                    NSWindowDidChangeOcclusionStateNotification,
                    NSWindowDidMiniaturizeNotification,
                    NSWindowDidDeminiaturizeNotification,
                ]
            };
            for name in names {
                add_observer(&center, name, Some(object), &callback);
            }
        }
    }
    // SAFETY: AppKit notification name statics are immutable.
    let app_names = unsafe {
        [NSApplicationDidHideNotification, NSApplicationDidUnhideNotification]
    };
    for name in app_names {
        add_observer(&center, name, None, &callback);
    }
}

fn add_observer(
    center: &NSNotificationCenter,
    name: &'static objc2_foundation::NSNotificationName,
    object: Option<&AnyObject>,
    callback: &Arc<dyn Fn() + Send + Sync>,
) {
    let callback = callback.clone();
    let block = RcBlock::new(move |_notification: NonNull<NSNotification>| {
        callback();
    });
    // SAFETY: The name/object belong to AppKit, the block is a 'static Fn
    // over Send + Sync state, and the returned token is retained below and
    // removed on the main thread at exit.
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(Some(name), object, None, &block)
    };
    POWER_OBSERVERS.with(|slot| slot.borrow_mut().push(token));
}

/// Remove all AppKit notification observers and release their blocks.
pub fn cleanup_power_observers() {
    if MainThreadMarker::new().is_none() {
        return;
    }
    let tokens = POWER_OBSERVERS.with(|slot| std::mem::take(&mut *slot.borrow_mut()));
    if tokens.is_empty() {
        return;
    }
    let center = NSNotificationCenter::defaultCenter();
    for token in tokens {
        let object: &AnyObject = AsRef::<AnyObject>::as_ref(&*token);
        // SAFETY: `object` is the exact token returned by addObserver.
        unsafe { center.removeObserver(object) };
    }
}

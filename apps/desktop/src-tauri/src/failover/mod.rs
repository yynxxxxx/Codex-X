mod circuit_breaker;
pub(crate) mod config;
mod controller;
pub(crate) mod native_official;
mod native_stream;
pub(crate) mod protocol;
mod proxy;

pub(crate) use controller::resume_after_failed_update;

#[cfg(any(test, target_os = "windows"))]
pub(crate) use controller::ensure_shutdown_allowed;
pub(crate) use controller::{
    attach_app_handle, begin_update_handoff, direct_document, ensure_conversion_route, get_status,
    initialize, recover_stale_route, refresh_saved_routes, reset_health, save_settings,
    shutdown_all, test_queue_preflight, with_provider_change, FailoverSettings, FailoverStatus,
    QueuePreflightItem,
};

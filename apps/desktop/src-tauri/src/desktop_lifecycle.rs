use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ID: &str = "codex-x-tray";
const SHOW_WINDOW_MENU_ID: &str = "show-main-window";
const OPEN_FAILOVER_MENU_ID: &str = "open-failover";
const OPEN_USAGE_MENU_ID: &str = "open-usage";
const RESTART_CODEX_MENU_ID: &str = "restart-codex";
const QUIT_APP_MENU_ID: &str = "quit-codex-x";
const SWITCH_OFFICIAL_PREFIX: &str = "switch-official:";
const SWITCH_PROVIDER_PREFIX: &str = "switch-provider:";
const TRAY_LANG_SETTING_KEY: &str = "ui_lang";
const SHOW_TRAY_MENU_ON_LEFT_CLICK: bool = cfg!(target_os = "macos");

#[derive(Default)]
struct TrayContext {
    lang: String,
    config_dir: Option<String>,
}

static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
static TRAY_CONTEXT: OnceLock<Mutex<TrayContext>> = OnceLock::new();
static TRAY_BUSY: AtomicBool = AtomicBool::new(false);

fn tray_context() -> &'static Mutex<TrayContext> {
    TRAY_CONTEXT.get_or_init(|| {
        let saved_lang = crate::open_db()
            .ok()
            .and_then(|conn| {
                crate::network_proxy::load_app_setting_json(&conn, TRAY_LANG_SETTING_KEY).ok()
            })
            .flatten()
            .and_then(|raw| serde_json::from_str::<String>(&raw).ok())
            .filter(|lang| matches!(lang.as_str(), "zh" | "en"))
            .unwrap_or_else(|| "zh".to_string());
        Mutex::new(TrayContext {
            lang: saved_lang,
            config_dir: None,
        })
    })
}

fn current_tray_context() -> (bool, Option<String>) {
    let guard = tray_context()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    (guard.lang != "en", guard.config_dir.clone())
}

pub(crate) fn update_tray_context(lang: Option<String>, config_dir: Option<String>) {
    let mut guard = tray_context()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(lang) = lang.filter(|v| matches!(v.as_str(), "zh" | "en")) {
        if guard.lang != lang {
            guard.lang = lang.clone();
            if let Ok(conn) = crate::open_db() {
                if let Ok(encoded) = serde_json::to_string(&lang) {
                    let _ = crate::network_proxy::save_app_setting_json(
                        &conn,
                        TRAY_LANG_SETTING_KEY,
                        &encoded,
                    );
                }
            }
        }
    }
    guard.config_dir = config_dir.filter(|v| !v.trim().is_empty());
    drop(guard);
    refresh_system_tray_async();
}

#[cfg(target_os = "macos")]
fn set_macos_tray_mode(app: &tauri::AppHandle, dock_visible: bool) -> tauri::Result<()> {
    let policy = if dock_visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };

    // Attempt both operations: either one alone can leave a stale Dock entry on some macOS versions.
    let dock_result = app.set_dock_visibility(dock_visible);
    let policy_result = app.set_activation_policy(policy);
    dock_result?;
    policy_result
}

fn retain_first_error(first_error: &mut Option<tauri::Error>, result: tauri::Result<()>) {
    if let Err(error) = result {
        if first_error.is_none() {
            *first_error = Some(error);
        }
    }
}

fn show_main_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Ok(());
    };

    let mut first_error = None;

    #[cfg(target_os = "windows")]
    retain_first_error(&mut first_error, window.set_skip_taskbar(false));
    #[cfg(target_os = "macos")]
    retain_first_error(&mut first_error, app.show());

    retain_first_error(&mut first_error, window.unminimize());
    retain_first_error(&mut first_error, window.show());
    retain_first_error(&mut first_error, window.set_focus());

    #[cfg(target_os = "macos")]
    retain_first_error(&mut first_error, set_macos_tray_mode(app, true));

    first_error.map_or(Ok(()), Err)
}

pub(crate) fn restore_main_window(app: &tauri::AppHandle) {
    if let Err(error) = show_main_window(app) {
        eprintln!("failed to restore the Codex-X window: {error}");
    }
}

fn truncate_menu_label(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let prefix: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{prefix}…")
    }
}

struct TraySnapshot {
    is_zh: bool,
    active_label: String,
    routing_label: String,
    routing_short: String,
    officials: Vec<(String, String, bool)>,
    providers: Vec<(String, String, bool)>,
}

fn collect_tray_snapshot() -> TraySnapshot {
    let (is_zh, config_dir) = current_tray_context();
    let tr = |cn: &str, en: &str| if is_zh { cn } else { en }.to_string();

    let codex_state = crate::get_codex_state_inner(config_dir.clone()).ok();
    let officials_raw =
        crate::providers::official_profiles::list_official_profiles_inner(config_dir.clone())
            .unwrap_or_default();
    let providers_raw = crate::providers::list_saved_providers_inner().unwrap_or_default();
    let failover = crate::failover::get_status(config_dir.clone()).ok();

    let active_official = officials_raw.iter().find(|p| p.is_current);
    let active_saved_id = codex_state
        .as_ref()
        .filter(|s| !s.is_official_provider)
        .and_then(|s| s.active_saved_provider_id.as_deref());

    let active_label = if let Some(off) = active_official {
        match (&off.email, &off.plan_type) {
            (Some(email), Some(plan)) if !email.is_empty() && !plan.is_empty() => {
                format!("{} ({plan})", truncate_menu_label(&off.provider_name, 20))
            }
            _ => truncate_menu_label(&off.provider_name, 26),
        }
    } else if let Some(pid) = active_saved_id {
        providers_raw
            .iter()
            .find(|p| p.id == pid)
            .map(|p| {
                format!(
                    "{} · {}",
                    truncate_menu_label(&p.provider_name, 18),
                    truncate_menu_label(&p.model, 16)
                )
            })
            .unwrap_or_else(|| truncate_menu_label(pid, 24))
    } else if let Some(provider_name) = codex_state
        .as_ref()
        .and_then(|state| state.model_provider.as_deref())
        .filter(|s| !s.is_empty())
    {
        truncate_menu_label(provider_name, 24)
    } else if codex_state.is_some() {
        tr("未配置", "Unconfigured")
    } else {
        tr("未检测到配置", "Not configured")
    };

    let (routing_label, routing_short) = match &failover {
        Some(status) if status.running && status.auto_failover_active => (
            format!(
                "{} · {} ({} {})",
                tr("路由：运行中", "Router: Running"),
                tr("自动切换已启用", "Auto-failover ON"),
                status.runtime.request_count,
                tr("次请求", "reqs")
            ),
            tr("自动切换运行中", "Auto-failover active"),
        ),
        Some(status) if status.running && status.takeover_active => (
            format!(
                "{} · {}",
                tr("路由：运行中", "Router: Running"),
                tr("已接管 Codex", "Routing Codex")
            ),
            tr("本地路由运行中", "Router active"),
        ),
        Some(status) if status.running => (
            format!(
                "{} · {}",
                tr("路由：待机", "Router: Standby"),
                tr("Codex 直连", "Direct mode")
            ),
            tr("路由待机", "Router standby"),
        ),
        _ => (
            tr("路由：未开启（直连）", "Router: Off (Direct)"),
            tr("直连模式", "Direct mode"),
        ),
    };

    let officials = officials_raw
        .into_iter()
        .take(12)
        .map(|profile| {
            let mut label = truncate_menu_label(&profile.provider_name, 22);
            if let Some(plan) = profile.plan_type.as_deref().filter(|p| !p.is_empty()) {
                label = format!("{label} [{plan}]");
            }
            if profile.is_current {
                label = format!("✓ {label}");
            }
            (profile.id, label, profile.is_current)
        })
        .collect();

    let providers = providers_raw
        .into_iter()
        .take(15)
        .map(|provider| {
            let is_current = active_saved_id == Some(provider.id.as_str());
            let mut label = format!(
                "{} ({})",
                truncate_menu_label(&provider.provider_name, 18),
                truncate_menu_label(&provider.model, 16)
            );
            if is_current {
                label = format!("✓ {label}");
            }
            (provider.id, label, is_current)
        })
        .collect();

    TraySnapshot {
        is_zh,
        active_label,
        routing_label,
        routing_short,
        officials,
        providers,
    }
}

fn build_dynamic_tray_menu(
    app: &tauri::AppHandle,
    snapshot: &TraySnapshot,
) -> tauri::Result<Menu<tauri::Wry>> {
    let pick = |cn: &'static str, en: &'static str| if snapshot.is_zh { cn } else { en };
    let menu = Menu::new(app)?;

    let status_item = MenuItem::with_id(
        app,
        "tray-status-active",
        format!("● {} {}", pick("当前：", "Active:"), snapshot.active_label),
        false,
        None::<&str>,
    )?;
    let routing_item = MenuItem::with_id(
        app,
        "tray-status-routing",
        &snapshot.routing_label,
        false,
        None::<&str>,
    )?;
    menu.append(&status_item)?;
    menu.append(&routing_item)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    if !snapshot.officials.is_empty() {
        let sub = Submenu::new(app, pick("切换官方账号", "Switch Official Account"), true)?;
        for (id, label, _current) in &snapshot.officials {
            let item = MenuItem::with_id(
                app,
                format!("{SWITCH_OFFICIAL_PREFIX}{id}"),
                label,
                true,
                None::<&str>,
            )?;
            sub.append(&item)?;
        }
        menu.append(&sub)?;
    }

    if !snapshot.providers.is_empty() {
        let sub = Submenu::new(app, pick("切换 API 供应商", "Switch API Provider"), true)?;
        for (id, label, _current) in &snapshot.providers {
            let item = MenuItem::with_id(
                app,
                format!("{SWITCH_PROVIDER_PREFIX}{id}"),
                label,
                true,
                None::<&str>,
            )?;
            sub.append(&item)?;
        }
        menu.append(&sub)?;
    }

    if !snapshot.officials.is_empty() || !snapshot.providers.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }

    let open_failover = MenuItem::with_id(
        app,
        OPEN_FAILOVER_MENU_ID,
        pick("路由与故障转移…", "Routing & Failover…"),
        true,
        None::<&str>,
    )?;
    let open_usage = MenuItem::with_id(
        app,
        OPEN_USAGE_MENU_ID,
        pick("用量与费用统计…", "Usage & Cost…"),
        true,
        None::<&str>,
    )?;
    let restart_codex = MenuItem::with_id(
        app,
        RESTART_CODEX_MENU_ID,
        pick("重启 Codex 客户端", "Restart Codex App"),
        true,
        None::<&str>,
    )?;
    menu.append(&open_failover)?;
    menu.append(&open_usage)?;
    menu.append(&restart_codex)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    let show_window = MenuItem::with_id(
        app,
        SHOW_WINDOW_MENU_ID,
        pick("显示 Codex-X", "Show Codex-X"),
        true,
        None::<&str>,
    )?;
    let quit_app = MenuItem::with_id(
        app,
        QUIT_APP_MENU_ID,
        pick("退出 Codex-X", "Quit Codex-X"),
        true,
        None::<&str>,
    )?;
    menu.append(&show_window)?;
    menu.append(&quit_app)?;
    Ok(menu)
}

pub(crate) fn refresh_system_tray_async() {
    let Some(app) = APP_HANDLE.get().cloned() else {
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = collect_tray_snapshot();
        let tooltip = format!(
            "Codex-X · {} · {}",
            snapshot.active_label, snapshot.routing_short
        );
        let app_for_ui = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(tray) = app_for_ui.tray_by_id(TRAY_ID) {
                if let Ok(menu) = build_dynamic_tray_menu(&app_for_ui, &snapshot) {
                    let _ = tray.set_menu(Some(menu));
                }
                let _ = tray.set_tooltip(Some(tooltip));
            }
        });
    });
}

fn handle_tray_menu_event(app: &tauri::AppHandle, event_id: &str) {
    match event_id {
        SHOW_WINDOW_MENU_ID => restore_main_window(app),
        OPEN_FAILOVER_MENU_ID => {
            restore_main_window(app);
            let _ = app.emit("codex-x-navigate", "settings:failover");
        }
        OPEN_USAGE_MENU_ID => {
            restore_main_window(app);
            let _ = app.emit("codex-x-navigate", "settings:usage");
        }
        RESTART_CODEX_MENU_ID => {
            if TRAY_BUSY.swap(true, Ordering::AcqRel) {
                return;
            }
            let app = app.clone();
            let (_, config_dir) = current_tray_context();
            tauri::async_runtime::spawn_blocking(move || {
                let result = crate::resolve_codex_dir(config_dir.clone()).and_then(|codex_dir| {
                    crate::sessions::with_session_maintenance(&codex_dir, || {
                        crate::codex_language::restart_client(config_dir)
                    })
                });
                TRAY_BUSY.store(false, Ordering::Release);
                if let Err(error) = result {
                    restore_main_window(&app);
                    let _ = app.emit("codex-x-tray-notice", format!("error:{error}"));
                } else {
                    let _ = app.emit("codex-x-state-changed", "tray-restart");
                }
            });
        }
        QUIT_APP_MENU_ID => app.exit(0),
        other if other.starts_with(SWITCH_OFFICIAL_PREFIX) => {
            let profile_id = other[SWITCH_OFFICIAL_PREFIX.len()..].to_string();
            if TRAY_BUSY.swap(true, Ordering::AcqRel) {
                return;
            }
            let app = app.clone();
            let (_, config_dir) = current_tray_context();
            tauri::async_runtime::spawn_blocking(move || {
                let result = crate::failover::with_provider_change(config_dir.clone(), || {
                    crate::providers::official_profiles::switch_official_profile_inner(
                        config_dir, profile_id,
                    )
                });
                TRAY_BUSY.store(false, Ordering::Release);
                match result {
                    Ok(_) => {
                        let _ = app.emit("codex-x-state-changed", "tray-switch-official");
                        refresh_system_tray_async();
                    }
                    Err(error) => {
                        restore_main_window(&app);
                        let _ = app.emit("codex-x-tray-notice", format!("error:{error}"));
                    }
                }
            });
        }
        other if other.starts_with(SWITCH_PROVIDER_PREFIX) => {
            let provider_id = other[SWITCH_PROVIDER_PREFIX.len()..].to_string();
            if TRAY_BUSY.swap(true, Ordering::AcqRel) {
                return;
            }
            let app = app.clone();
            let (_, config_dir) = current_tray_context();
            tauri::async_runtime::spawn_blocking(move || {
                let result = (|| -> crate::error::Result<()> {
                    let provider = crate::providers::list_saved_providers_inner()?
                        .into_iter()
                        .find(|p| p.id == provider_id)
                        .ok_or_else(|| crate::error::CodexxError::Config("供应商不存在".into()))?;
                    crate::failover::ensure_conversion_route(config_dir.clone(), &provider)?;
                    crate::failover::with_provider_change(config_dir.clone(), || {
                        let res = crate::providers::activate_saved_provider_inner(
                            config_dir,
                            provider_id.clone(),
                        )?;
                        let _ = crate::finish_provider_selection_for_tray(res, provider_id);
                        Ok(())
                    })
                })();
                TRAY_BUSY.store(false, Ordering::Release);
                match result {
                    Ok(()) => {
                        let _ = app.emit("codex-x-state-changed", "tray-switch-provider");
                        refresh_system_tray_async();
                    }
                    Err(error) => {
                        restore_main_window(&app);
                        let _ = app.emit("codex-x-tray-notice", format!("error:{error}"));
                    }
                }
            });
        }
        _ => {}
    }
}

pub(crate) fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let _ = APP_HANDLE.set(app.handle().clone());
    let (is_zh, _) = current_tray_context();
    let show_window = MenuItem::with_id(
        app,
        SHOW_WINDOW_MENU_ID,
        if is_zh { "显示 Codex-X" } else { "Show Codex-X" },
        true,
        None::<&str>,
    )?;
    let quit_app = MenuItem::with_id(
        app,
        QUIT_APP_MENU_ID,
        if is_zh { "退出 Codex-X" } else { "Quit Codex-X" },
        true,
        None::<&str>,
    )?;
    let menu = Menu::with_items(app, &[&show_window, &quit_app])?;

    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Codex-X")
        .show_menu_on_left_click(SHOW_TRAY_MENU_ON_LEFT_CLICK)
        .on_menu_event(|app, event| handle_tray_menu_event(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if !SHOW_TRAY_MENU_ON_LEFT_CLICK
                && matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                )
            {
                restore_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }

    tray.build(app)?;
    Ok(())
}

pub(crate) fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != MAIN_WINDOW_LABEL {
        return;
    }

    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if let Err(error) = window.hide() {
            eprintln!("failed to hide the Codex-X window: {error}");
            return;
        }

        #[cfg(target_os = "windows")]
        if let Err(error) = window.set_skip_taskbar(true) {
            eprintln!("failed to remove Codex-X from the taskbar: {error}");
        }

        #[cfg(target_os = "macos")]
        if let Err(error) = set_macos_tray_mode(window.app_handle(), false) {
            eprintln!("failed to move Codex-X to the menu bar: {error}");
        }
    }
}

pub(crate) fn report_failover_lifecycle_error(app: &tauri::AppHandle, title: &str, reason: &str) {
    let title = title.to_string();
    let reason = reason.to_string();
    eprintln!("{title}: {reason}");
    let _ = app.emit("provider-failover-error", &reason);
    tauri::async_runtime::spawn(async move {
        rfd::AsyncMessageDialog::new()
            .set_title(title)
            .set_description(reason)
            .set_level(rfd::MessageLevel::Error)
            .set_buttons(rfd::MessageButtons::Ok)
            .show()
            .await;
    });
}

pub(crate) fn handle_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    if let tauri::RunEvent::ExitRequested { api, .. } = &event {
        if crate::app_update::defer_exit_during_installation() {
            // The installed bundle or updater handoff is being changed. A
            // normal Quit must not interrupt it; Windows marks its authorized
            // handoff before requesting process exit.
            api.prevent_exit();
            return;
        }
        if let Err(error) = crate::failover::shutdown_all() {
            // Keep the listener alive when restoring the direct route failed.
            // Exiting here would strand Codex on a local address with no server.
            api.prevent_exit();
            restore_main_window(app);
            report_failover_lifecycle_error(
                app,
                "暂时无法退出 Codex-X",
                &format!(
                    "路由仍需保持可用，Codex-X 将继续运行。\n\n{error}\n\n请按提示处理后再退出。"
                ),
            );
        }
    }

    #[cfg(target_os = "macos")]
    match event {
        tauri::RunEvent::Reopen { .. } => {
            restore_main_window(app);
        }
        tauri::RunEvent::Opened { urls } => {
            let links = urls.into_iter().map(|u| u.to_string()).collect();
            crate::deep_link::enqueue_deep_links(Some(app), links);
        }
        _ => {}
    }

    #[cfg(not(target_os = "macos"))]
    let _ = (app, event);
}

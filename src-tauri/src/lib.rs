mod commands;
mod database;
mod models;
mod services;
mod utils;

use commands::*;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Runtime, WindowEvent,
};

#[cfg(desktop)]
const TRAY_ID: &str = "main-tray";

#[cfg(desktop)]
fn show_and_focus_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(desktop)]
fn setup_system_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "tray_show", "打开主窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "退出程序", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("健康管理桌面端")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => show_and_focus_main_window(app),
            "tray_quit" => {
                let _ = app.remove_tray_by_id(TRAY_ID);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray_builder = tray_builder.icon(icon.clone());
    }

    tray_builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    let builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(
        |app, _args, _cwd| {
            show_and_focus_main_window(app);
        },
    ));
    #[cfg(not(desktop))]
    let builder = tauri::Builder::default();

    let builder = builder.plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if window.label() == "main" {
                api.prevent_close();
                let _ = window.hide();
            }
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            // 认证相关命令
            auth_login,
            auth_logout,
            auth_refresh_token,
            auth_validate_session,
            auth_save_session,

            // 体检报告与健管方案本地文件管理命令
            get_report_storage_dir,
            set_report_storage_dir,
            select_report_folder_dialog,
            check_report_file_status,
            download_single_report_file,
            download_batch_report_files,
            open_report_local_file,
            open_report_local_folder,
            clean_single_report_files,
            clean_customer_report_files,
            clean_all_report_files,
            check_scheme_file_status,
            download_scheme_file,
            clean_single_scheme_file,
            get_pdf_file_bytes,

            // 客户随访便签（文本与照片）相关命令
            get_customer_memo,
            save_customer_memo_content,
            add_memo_image,
            read_memo_image,
            delete_memo_image,
            open_memo_folder,

            // AI Person Agent 相关命令
            ai_save_config,
            ai_get_config,
            ai_clear_api_key,
            ai_test_connection,
            ai_chat_stream,
            ai_abort_generation,
            ai_get_or_create_session,
            ai_get_active_messages,
            ai_get_all_messages,
            ai_save_message,
            ai_update_rolling_summary,
            ai_check_or_init_idempotency,
            ai_complete_idempotency,
            ai_fail_idempotency,
            ai_log_tool_audit,
            ai_get_tool_audits,
            ai_get_report_ai_detail,
            ai_list_report_ai_summaries,
            ai_reconcile_report_attachments,
            ai_save_report_ai_record,
            ai_save_report_ocr_attachment,
            ai_ocr_report_attachment,
            ai_list_multi_report_interpretations,
            ai_save_multi_report_interpretation,
            ai_delete_multi_report_interpretation,
        ])
        .setup(|app| {
            let app_handle = app.handle().clone();
            #[cfg(desktop)]
            setup_system_tray(&app_handle)?;
            tauri::async_runtime::block_on(async {
                if let Err(e) = database::init_database(&app_handle).await {
                    eprintln!("Failed to initialize database: {}", e);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

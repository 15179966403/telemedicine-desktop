mod commands;
mod database;
mod models;
mod services;
mod utils;

use commands::*;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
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

// AI 智能体指令模块 (Tauri 2 命令)
use tauri::{AppHandle, Emitter};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use futures_util::StreamExt;
use crate::database::dao::AiDao;
use crate::models::{
    AiIdempotencyRecord, AiMessage, AiSession, AiToolAuditRecord, ReportAiDetail, ReportAiRecord,
    ReportMultiInterpretation, ReportOcrAttachment, SaveReportAiRecordInput,
    SaveReportMultiInterpretationInput, SaveReportOcrAttachmentInput,
};
use crate::utils::secret_store::{
    current_key_protection, is_dpapi_protected, protect_secret, unprotect_secret, KeyProtection,
};

// 存储活动请求的中断通知 Channel
type AbortMap = Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>>;
static mut ABORT_MAP: Option<AbortMap> = None;
static INIT_ABORT: std::sync::Once = std::sync::Once::new();

fn get_abort_map() -> &'static AbortMap {
    unsafe {
        INIT_ABORT.call_once(|| {
            ABORT_MAP = Some(Arc::new(Mutex::new(HashMap::new())));
        });
        ABORT_MAP.as_ref().unwrap()
    }
}

// -------------------------------------------------------------
// 请求与响应数据结构定义
// -------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct StreamChatRequest {
    pub request_id: String,
    pub session_id: String,
    pub messages: Vec<serde_json::Value>,
    pub tools: Option<Vec<serde_json::Value>>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub thinking: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct OcrAttachmentRequest {
    pub report_id: String,
    pub patient_id: String,
    pub attachment_index: i32,
    pub file_url: String,
    pub purpose: Option<String>,
    pub auth_token: Option<String>,
    pub api_base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StreamChunkPayload {
    pub request_id: String,
    pub delta_content: Option<String>,
    pub delta_reasoning: Option<String>,
    pub tool_calls: Option<serde_json::Value>,
    pub done: bool,
    pub error: Option<String>,
}

// -------------------------------------------------------------
// API Key 与模型配置的本地存储
// -------------------------------------------------------------
pub const ENCRYPTION_KEY_SETTING: &str = "deepseek_api_key_encrypted";
pub const BASE_URL_SETTING: &str = "deepseek_base_url";
pub const MODEL_SETTING: &str = "deepseek_model";

pub const DEFAULT_BASE_URL: &str = "https://api.deepseek.com/v1";
pub const DEFAULT_MODEL: &str = "deepseek-flash";
const MAX_OCR_FILE_BYTES: usize = 100 * 1024 * 1024; // 100 MiB (DeepSeek OCR API 限制)

pub fn normalize_model_name(model: &str) -> String {
    let trimmed = model.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "" | "deepseek-chat" | "deepseek-reasoner" | "deepseek-4.1-flash" => {
            DEFAULT_MODEL.to_string()
        }
        _ => trimmed.to_string(),
    }
}

pub fn build_ocr_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.to_ascii_lowercase().ends_with("/v1") {
        format!("{}/tools/ocr", trimmed)
    } else {
        format!("{}/v1/tools/ocr", trimmed)
    }
}

/// 给医生看的错误信息里，接口原始返回最多保留这么多字符
const MAX_ERROR_PREVIEW_CHARS: usize = 300;

#[derive(Debug, Serialize, Deserialize)]
pub struct AIConfigDto {
    pub api_key: Option<String>,
    pub base_url: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AIConfigStatusDto {
    pub has_configured: bool,
    pub base_url: String,
    pub model: String,
    /// API Key 在本机的保护方式，界面据此如实说明
    pub key_protection: KeyProtection,
}

/// 接口地址必须走 HTTPS，避免 API Key 在网络上明文传输。本机地址（例如本地模型服务）除外。
fn validate_base_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim();
    let lowered = trimmed.to_ascii_lowercase();
    let is_local = lowered.starts_with("http://localhost")
        || lowered.starts_with("http://127.0.0.1")
        || lowered.starts_with("http://[::1]");

    if trimmed.is_empty() {
        Err("接口地址不能为空".to_string())
    } else if lowered.starts_with("https://") || is_local {
        Ok(trimmed.trim_end_matches('/').to_string())
    } else {
        Err("接口地址必须以 https:// 开头，否则 API Key 会在网络上明文传输".to_string())
    }
}

fn validate_model(model: &str) -> Result<String, String> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Err("模型名称不能为空".to_string());
    }
    Ok(normalize_model_name(trimmed))
}

/// 读取已保存的 API Key 明文。
///
/// 旧版本只做了混淆；读到旧格式时顺手升级成系统加密保存。
fn load_api_key(dao: &AiDao) -> Result<String, String> {
    let stored = dao
        .get_setting(ENCRYPTION_KEY_SETTING)
        .map_err(|e| format!("读取 API Key 失败: {}", e))?
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "未配置 API Key，请在系统设置中配置".to_string())?;

    let plain = unprotect_secret(&stored).map_err(|_| {
        "已保存的 API Key 无法解密，可能是由别的 Windows 账号或别的电脑保存的，请到系统设置里重新输入"
            .to_string()
    })?;

    if !is_dpapi_protected(&stored) && current_key_protection() == KeyProtection::WindowsDpapi {
        let upgraded = protect_secret(&plain)?;
        if let Err(e) = dao.save_setting(ENCRYPTION_KEY_SETTING, &upgraded) {
            eprintln!("Failed to upgrade API Key protection: {}", e);
        }
    }
    Ok(plain)
}

fn save_api_key(dao: &AiDao, api_key: &str) -> Result<(), String> {
    let protected = protect_secret(api_key.trim())?;
    dao.save_setting(ENCRYPTION_KEY_SETTING, &protected)
        .map_err(|e| format!("保存 API Key 失败: {}", e))
}

/// 当前配置状态。已保存但解不开的 Key 按“未配置”处理，界面会提示重新输入。
fn read_config_status(dao: &AiDao) -> Result<AIConfigStatusDto, String> {
    let has_key = match dao.get_setting(ENCRYPTION_KEY_SETTING).map_err(|e| e.to_string())? {
        Some(value) => !value.trim().is_empty() && unprotect_secret(&value).is_ok(),
        None => false,
    };
    let base_url = dao
        .get_setting(BASE_URL_SETTING)
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());
    let model = normalize_model_name(
        &dao
            .get_setting(MODEL_SETTING)
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| DEFAULT_MODEL.to_string()),
    );

    Ok(AIConfigStatusDto {
        has_configured: has_key,
        base_url,
        model,
        key_protection: current_key_protection(),
    })
}

/// 取出生效的接口地址和模型：优先用调用方传入的，否则用已保存的
fn resolve_endpoint(
    dao: &AiDao,
    base_url: Option<String>,
    model: Option<String>,
) -> Result<(String, String), String> {
    let base_url = match base_url {
        Some(value) => validate_base_url(&value)?,
        None => validate_base_url(
            &dao.get_setting(BASE_URL_SETTING)
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
        )?,
    };
    let model = match model {
        Some(value) => validate_model(&value)?,
        None => validate_model(
            &dao.get_setting(MODEL_SETTING)
                .map_err(|e| e.to_string())?
                .unwrap_or_else(|| DEFAULT_MODEL.to_string()),
        )?,
    };
    Ok((base_url, model))
}

/// 给医生看的错误信息：接口原始返回可能很长，只保留开头一段
fn error_preview(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= MAX_ERROR_PREVIEW_CHARS {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(MAX_ERROR_PREVIEW_CHARS).collect();
        format!("{head}…")
    }
}

#[tauri::command]
pub async fn ai_save_config(config: AIConfigDto) -> Result<AIConfigStatusDto, String> {
    let dao = AiDao::try_new()?;

    let base_url = match &config.base_url {
        Some(value) => validate_base_url(value)?,
        None => dao
            .get_setting(BASE_URL_SETTING)
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
    };
    let model = match &config.model {
        Some(value) => validate_model(value)?,
        None => dao
            .get_setting(MODEL_SETTING)
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| DEFAULT_MODEL.to_string()),
    };

    if let Some(key) = &config.api_key {
        // 传空字符串表示不修改已保存的 Key
        if !key.trim().is_empty() {
            save_api_key(&dao, key)?;
        }
    }
    dao.save_setting(BASE_URL_SETTING, &base_url)
        .map_err(|e| format!("保存接口地址失败: {}", e))?;
    dao.save_setting(MODEL_SETTING, &model)
        .map_err(|e| format!("保存模型名称失败: {}", e))?;

    read_config_status(&dao)
}

#[tauri::command]
pub async fn ai_get_config() -> Result<AIConfigStatusDto, String> {
    let dao = AiDao::try_new()?;
    read_config_status(&dao)
}

/// 清除已保存的 API Key（换电脑、换账号或不再使用时）
#[tauri::command]
pub async fn ai_clear_api_key() -> Result<AIConfigStatusDto, String> {
    let dao = AiDao::try_new()?;
    dao.clear_setting(ENCRYPTION_KEY_SETTING)
        .map_err(|e| format!("清除 API Key 失败: {}", e))?;
    read_config_status(&dao)
}

#[tauri::command]
pub async fn ai_test_connection(config: AIConfigDto) -> Result<String, String> {
    let dao = AiDao::try_new()?;

    // 测试时输入的 Key 只用于这次请求，不保存
    let key = match &config.api_key {
        Some(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => load_api_key(&dao)?,
    };
    let (base_url, model) = resolve_endpoint(&dao, config.base_url, config.model)?;
    let endpoint = format!("{}/chat/completions", base_url);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let body = serde_json::json!({
        "model": model,
        "messages": [
            {"role": "user", "content": "ping"}
        ],
        "max_tokens": 5,
        "stream": false
    });

    let res = client
        .post(&endpoint)
        .header("Authorization", format!("Bearer {}", key))
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("连接失败，请检查网络或接口地址是否正确: {}", e))?;

    let status = res.status();
    if status.is_success() {
        return Ok(format!(
            "连接成功（HTTP {}），模型 [{}] 验证通过。",
            status, model
        ));
    }

    let status_code = status.as_u16();
    let err_text = res.text().await.unwrap_or_default();
    if status_code == 401 || status_code == 403 {
        Err(format!(
            "接口拒绝了这次请求（HTTP {}）：API Key 无效或没有权限",
            status
        ))
    } else {
        Err(format!(
            "接口返回错误 (HTTP {}): {}",
            status,
            error_preview(&err_text)
        ))
    }
}

// -------------------------------------------------------------
// 原生流式请求 (方式 B)
// -------------------------------------------------------------

#[tauri::command]
pub async fn ai_chat_stream(app: AppHandle, request: StreamChatRequest) -> Result<(), String> {
    let ai_dao = AiDao::try_new()?;
    let api_key = load_api_key(&ai_dao)?;
    let request_id = request.request_id.clone();
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let (base_url, model) = resolve_endpoint(&ai_dao, None, None)?;
    let endpoint = format!("{}/chat/completions", base_url);

    // 组装 OpenAI 兼容协议 Payload
    let mut body = serde_json::json!({
        "model": model,
        "messages": request.messages,
        "stream": true,
    });

    if let Some(tools) = request.tools {
        if !tools.is_empty() {
            body["tools"] = serde_json::Value::Array(tools);
        }
    }
    if let Some(temp) = request.temperature {
        body["temperature"] = serde_json::json!(temp);
    }
    if let Some(tokens) = request.max_tokens {
        body["max_tokens"] = serde_json::json!(tokens);
    }
    if let Some(thinking) = request.thinking {
        body["thinking"] = thinking;
    }

    // 设置 Abort Channel
    let (abort_tx, mut abort_rx) = tokio::sync::oneshot::channel::<()>();
    {
        let mut map = get_abort_map().lock().unwrap();
        map.insert(request_id.clone(), abort_tx);
    }

    let req_id_clone = request_id.clone();
    let app_handle = app.clone();

    // 在 Tokio 异步线程中处理流式响应
    tokio::spawn(async move {
        let emit_error = |err: &str| {
            let _ = app_handle.emit(
                "ai:chunk",
                StreamChunkPayload {
                    request_id: req_id_clone.clone(),
                    delta_content: None,
                    delta_reasoning: None,
                    tool_calls: None,
                    done: true,
                    error: Some(err.to_string()),
                },
            );
        };

        let emit_sse_line = |line: &str| -> bool {
            if !line.starts_with("data:") {
                return false;
            }
            let json_str = line.trim_start_matches("data:").trim();
            if json_str == "[DONE]" {
                let _ = app_handle.emit(
                    "ai:chunk",
                    StreamChunkPayload {
                        request_id: req_id_clone.clone(),
                        delta_content: None,
                        delta_reasoning: None,
                        tool_calls: None,
                        done: true,
                        error: None,
                    },
                );
                return true;
            }

            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(json_str) {
                if let Some(choices) = parsed.get("choices").and_then(|c| c.as_array()) {
                    if let Some(first) = choices.get(0) {
                        let delta = first.get("delta");
                        let content = delta
                            .and_then(|d| d.get("content"))
                            .and_then(|c| c.as_str())
                            .map(|s| s.to_string());
                        let reasoning = delta
                            .and_then(|d| d.get("reasoning_content"))
                            .and_then(|c| c.as_str())
                            .map(|s| s.to_string());
                        let tools = delta.and_then(|d| d.get("tool_calls")).cloned();

                        let _ = app_handle.emit(
                            "ai:chunk",
                            StreamChunkPayload {
                                request_id: req_id_clone.clone(),
                                delta_content: content,
                                delta_reasoning: reasoning,
                                tool_calls: tools,
                                done: false,
                                error: None,
                            },
                        );
                    }
                }
            }
            false
        };

        let response = match client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", api_key))
            .header("Content-Type", "application/json")
            .json(&body)
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(e) => {
                emit_error(&format!("网络请求失败: {}", e));
                let mut map = get_abort_map().lock().unwrap();
                map.remove(&req_id_clone);
                return;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            emit_error(&format!(
                "API 返回错误 (HTTP {}): {}",
                status,
                error_preview(&text)
            ));
            let mut map = get_abort_map().lock().unwrap();
            map.remove(&req_id_clone);
            return;
        }

        let mut stream = response.bytes_stream();
        // 按字节缓存并在换行处切分，避免多字节中文 UTF-8 字符跨越网络分片时丢字
        let mut byte_buf: Vec<u8> = Vec::new();

        loop {
            tokio::select! {
                _ = &mut abort_rx => {
                    emit_error("已中止生成");
                    break;
                }
                chunk_opt = stream.next() => {
                    match chunk_opt {
                        Some(Ok(bytes)) => {
                            byte_buf.extend_from_slice(&bytes);

                            let mut finished = false;
                            while let Some(pos) = byte_buf.iter().position(|&b| b == b'\n') {
                                let line_bytes: Vec<u8> = byte_buf.drain(..=pos).collect();
                                let line = String::from_utf8_lossy(&line_bytes).trim().to_string();
                                if emit_sse_line(&line) {
                                    finished = true;
                                    break;
                                }
                            }
                            if finished {
                                break;
                            }
                        }
                        Some(Err(e)) => {
                            emit_error(&format!("流读取异常: {}", e));
                            break;
                        }
                        None => {
                            if !byte_buf.is_empty() {
                                let tail = String::from_utf8_lossy(&byte_buf).trim().to_string();
                                if emit_sse_line(&tail) {
                                    break;
                                }
                            }
                            let _ = app_handle.emit("ai:chunk", StreamChunkPayload {
                                request_id: req_id_clone.clone(),
                                delta_content: None,
                                delta_reasoning: None,
                                tool_calls: None,
                                done: true,
                                error: None,
                            });
                            break;
                        }
                    }
                }
            }
        }

        // 所有退出路径统一清理 abort sender
        let mut map = get_abort_map().lock().unwrap();
        map.remove(&req_id_clone);
    });

    Ok(())
}

#[tauri::command]
pub async fn ai_abort_generation(request_id: String) -> Result<(), String> {
    let mut map = get_abort_map().lock().unwrap();
    if let Some(tx) = map.remove(&request_id) {
        let _ = tx.send(());
    }
    Ok(())
}

// -------------------------------------------------------------
// 会话与消息管理 Commands
// -------------------------------------------------------------

#[tauri::command]
pub async fn ai_get_or_create_session(patient_id: String, default_title: String) -> Result<AiSession, String> {
    let dao = AiDao::try_new()?;
    dao.get_or_create_session(&patient_id, &default_title).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_get_active_messages(session_id: String, limit: Option<i64>) -> Result<Vec<AiMessage>, String> {
    let dao = AiDao::try_new()?;
    dao.get_active_messages(&session_id, limit.unwrap_or(50)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_get_all_messages(session_id: String, page: i32, page_size: i32) -> Result<Vec<AiMessage>, String> {
    let dao = AiDao::try_new()?;
    dao.get_all_messages(&session_id, page, page_size).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_save_message(message: AiMessage) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.save_message(&message).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_update_rolling_summary(
    session_id: String,
    summary: String,
    archive_before: Option<String>,
) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.update_rolling_summary(&session_id, &summary, archive_before.as_deref()).map_err(|e| e.to_string())
}

// -------------------------------------------------------------
// 幂等性控制 Commands
// -------------------------------------------------------------

#[tauri::command]
pub async fn ai_check_or_init_idempotency(
    key: String,
    action_type: String,
    session_id: Option<String>,
    request_hash: String,
) -> Result<AiIdempotencyRecord, String> {
    let dao = AiDao::try_new()?;
    dao.check_or_init_idempotency(&key, &action_type, session_id.as_deref(), &request_hash).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_complete_idempotency(key: String, result_payload: String) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.complete_idempotency(&key, &result_payload).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_fail_idempotency(key: String, error_message: String) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.fail_idempotency(&key, &error_message).map_err(|e| e.to_string())
}

// -------------------------------------------------------------
// 工具审计 Commands
// -------------------------------------------------------------

#[tauri::command]
pub async fn ai_log_tool_audit(audit: AiToolAuditRecord) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.log_tool_audit(&audit).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_get_tool_audits(session_id: String, limit: Option<i64>) -> Result<Vec<AiToolAuditRecord>, String> {
    let dao = AiDao::try_new()?;
    dao.get_tool_audits(&session_id, limit.unwrap_or(20)).map_err(|e| e.to_string())
}

// -------------------------------------------------------------
// 体检报告 DeepSeek OCR 识别与解读本地存储 Commands
// -------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct DeepSeekOcrPage {
    index: usize,
    text: String,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DeepSeekOcrResponse {
    #[serde(default)]
    page_count: Option<usize>,
    #[serde(default)]
    pages: Vec<DeepSeekOcrPage>,
}

pub fn infer_ocr_file_meta(
    file_url: &str,
    bytes: &[u8],
    attachment_index: i32,
) -> (String, &'static str) {
    let (magic_ext, magic_mime) = if bytes.starts_with(b"%PDF-")
        || (bytes.len() >= 8 && bytes[..64.min(bytes.len())].windows(5).any(|w| w == b"%PDF-"))
    {
        ("pdf", "application/pdf")
    } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        ("png", "image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        ("jpg", "image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        ("gif", "image/gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        ("webp", "image/webp")
    } else if bytes.starts_with(b"BM") {
        ("bmp", "image/bmp")
    } else if bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*") {
        ("tiff", "image/tiff")
    } else {
        ("", "application/octet-stream")
    };

    let clean_name = file_url
        .split('#')
        .next()
        .unwrap_or(file_url)
        .split('?')
        .next()
        .unwrap_or(file_url)
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim();

    if !clean_name.is_empty() && clean_name.contains('.') {
        let lower = clean_name.to_ascii_lowercase();
        let mime = if !magic_ext.is_empty() {
            magic_mime
        } else if lower.ends_with(".pdf") {
            "application/pdf"
        } else if lower.ends_with(".png") {
            "image/png"
        } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            "image/jpeg"
        } else if lower.ends_with(".webp") {
            "image/webp"
        } else if lower.ends_with(".gif") {
            "image/gif"
        } else if lower.ends_with(".bmp") {
            "image/bmp"
        } else if lower.ends_with(".tif") || lower.ends_with(".tiff") {
            "image/tiff"
        } else {
            "application/octet-stream"
        };
        return (clean_name.to_string(), mime);
    }

    let ext = if magic_ext.is_empty() { "bin" } else { magic_ext };
    (format!("attachment_{}.{}", attachment_index + 1, ext), magic_mime)
}

pub fn parse_ocr_response_text(raw_body: &str) -> Result<(String, i32), String> {
    let trimmed = raw_body.trim();
    if trimmed.is_empty() {
        return Err("OCR 接口返回空响应".to_string());
    }

    let parsed: DeepSeekOcrResponse = serde_json::from_str(trimmed)
        .map_err(|e| format!("解析 OCR 响应失败: {} ({})", e, error_preview(trimmed)))?;

    let mut pages = parsed.pages;
    pages.sort_by_key(|p| p.index);

    if pages.is_empty() {
        return Err("OCR 未识别到任何页面内容".to_string());
    }

    let page_count = parsed.page_count.unwrap_or(pages.len()) as i32;
    let combined = if pages.len() == 1 {
        pages[0].text.trim().to_string()
    } else {
        pages
            .iter()
            .filter_map(|p| {
                let txt = p.text.trim();
                if txt.is_empty() {
                    None
                } else {
                    let suffix = if p.finish_reason.as_deref() == Some("length") {
                        "\n[提示：该页识别输出达到长度上限]"
                    } else {
                        ""
                    };
                    Some(format!("--- 第 {} 页 ---\n{}{}", p.index + 1, txt, suffix))
                }
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    };

    if combined.trim().is_empty() {
        return Err("OCR 识别结果为空，请确认附件画面清晰".to_string());
    }

    Ok((combined, page_count))
}

#[tauri::command]
pub async fn ai_get_report_ai_detail(report_id: String) -> Result<ReportAiDetail, String> {
    let dao = AiDao::try_new()?;
    dao.get_report_ai_detail(&report_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_list_report_ai_summaries(patient_id: String) -> Result<Vec<ReportAiRecord>, String> {
    let dao = AiDao::try_new()?;
    dao.list_report_ai_summaries(&patient_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_reconcile_report_attachments(
    report_id: String,
    patient_id: String,
    file_urls: Vec<String>,
) -> Result<ReportAiDetail, String> {
    let dao = AiDao::try_new()?;
    dao.reconcile_report_attachments(&report_id, &patient_id, &file_urls)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_save_report_ai_record(input: SaveReportAiRecordInput) -> Result<ReportAiRecord, String> {
    let dao = AiDao::try_new()?;
    dao.upsert_report_ai_record(&input).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_save_report_ocr_attachment(
    input: SaveReportOcrAttachmentInput,
) -> Result<ReportOcrAttachment, String> {
    let dao = AiDao::try_new()?;
    dao.upsert_report_ocr_attachment(&input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_list_multi_report_interpretations(
    patient_id: String,
) -> Result<Vec<ReportMultiInterpretation>, String> {
    let dao = AiDao::try_new()?;
    dao.list_multi_report_interpretations(&patient_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_save_multi_report_interpretation(
    input: SaveReportMultiInterpretationInput,
) -> Result<ReportMultiInterpretation, String> {
    let dao = AiDao::try_new()?;
    dao.upsert_multi_report_interpretation(&input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_delete_multi_report_interpretation(id: String) -> Result<(), String> {
    let dao = AiDao::try_new()?;
    dao.delete_multi_report_interpretation(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_ocr_report_attachment(
    request: OcrAttachmentRequest,
) -> Result<ReportOcrAttachment, String> {
    let dao = AiDao::try_new()?;
    let api_key = load_api_key(&dao)?;
    let (base_url, _) = resolve_endpoint(&dao, None, None)?;
    let ocr_endpoint = build_ocr_endpoint(&base_url);
    let purpose = request
        .purpose
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("rich_layout_recognition")
        .to_string();

    let save_failure = |file_name: Option<String>, err_msg: String| -> Result<ReportOcrAttachment, String> {
        dao.upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
            report_id: request.report_id.clone(),
            patient_id: request.patient_id.clone(),
            attachment_index: request.attachment_index,
            file_url: request.file_url.clone(),
            file_name,
            status: "failed".to_string(),
            ocr_text: None,
            page_count: 0,
            error_message: Some(err_msg),
        })
        .map_err(|e| e.to_string())
    };

    let bytes = match crate::commands::report_file::read_or_fetch_file_bytes(
        &request.file_url,
        request.auth_token.as_deref(),
        request.api_base_url.as_deref(),
    )
    .await
    {
        Ok(data) => data,
        Err(err) => return save_failure(None, format!("获取报告附件失败: {}", err)),
    };

    let (file_name, mime_type) =
        infer_ocr_file_meta(&request.file_url, &bytes, request.attachment_index);

    if bytes.len() > MAX_OCR_FILE_BYTES {
        return save_failure(
            Some(file_name),
            "报告附件超过 100MB 限制，无法调用 OCR 识别".to_string(),
        );
    }

    let client = match reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(200))
        .build()
    {
        Ok(c) => c,
        Err(err) => return save_failure(Some(file_name), format!("创建 HTTP 客户端失败: {}", err)),
    };

    let part = match reqwest::multipart::Part::bytes(bytes)
        .file_name(file_name.clone())
        .mime_str(mime_type)
    {
        Ok(p) => p,
        Err(err) => return save_failure(Some(file_name), format!("构建上传文件分片失败: {}", err)),
    };

    // DeepSeek OCR API 要求仅传入 purpose 与 file 两个字段，且将 purpose 放在 file 之前
    let form = reqwest::multipart::Form::new()
        .text("purpose", purpose)
        .part("file", part);

    let response = match client
        .post(&ocr_endpoint)
        .header("Authorization", format!("Bearer {}", api_key))
        .multipart(form)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            return save_failure(Some(file_name), format!("OCR 网络请求失败: {}", err));
        }
    };

    let status = response.status();
    let raw_text = match response.text().await {
        Ok(t) => t,
        Err(err) => {
            return save_failure(Some(file_name), format!("读取 OCR 响应失败: {}", err));
        }
    };

    if !status.is_success() {
        let code = status.as_u16();
        let reason = if code == 401 || code == 403 {
            format!("DeepSeek API Key 无效或无 OCR 权限 (HTTP {})", status)
        } else if code == 413 {
            "附件体积超过 DeepSeek OCR 100MB 限制 (HTTP 413)".to_string()
        } else {
            format!("OCR 接口返回错误 (HTTP {}): {}", status, error_preview(&raw_text))
        };
        return save_failure(Some(file_name), reason);
    }

    let (recognized_text, page_count) = match parse_ocr_response_text(&raw_text) {
        Ok(res) => res,
        Err(err) => return save_failure(Some(file_name), err),
    };

    dao.upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
        report_id: request.report_id,
        patient_id: request.patient_id,
        attachment_index: request.attachment_index,
        file_url: request.file_url,
        file_name: Some(file_name),
        status: "completed".to_string(),
        ocr_text: Some(recognized_text),
        page_count,
        error_message: None,
    })
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::migrations::MigrationManager;
    use rusqlite::Connection;
    use std::sync::{Arc, Mutex};
    use tempfile::tempdir;

    /// 目录放在最后声明、最后释放：数据库连接关掉之后再删临时目录
    struct TestDb {
        dao: AiDao,
        _dir: tempfile::TempDir,
    }

    fn create_db() -> TestDb {
        let dir = tempdir().unwrap();
        let conn = Connection::open(dir.path().join("test.db")).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        MigrationManager::new().run_migrations(&conn).unwrap();
        TestDb {
            dao: AiDao::with_connection(Arc::new(Mutex::new(conn))),
            _dir: dir,
        }
    }

    fn stored_key(dao: &AiDao) -> String {
        dao.get_setting(ENCRYPTION_KEY_SETTING).unwrap().unwrap()
    }

    #[test]
    fn base_url_must_use_https_unless_it_is_local() {
        assert_eq!(
            validate_base_url(" https://api.deepseek.com/v1/ ").unwrap(),
            "https://api.deepseek.com/v1"
        );
        assert!(validate_base_url("http://localhost:11434/v1").is_ok());
        assert!(validate_base_url("http://127.0.0.1:8080").is_ok());
        assert!(validate_base_url("http://api.example.com/v1").is_err());
        assert!(validate_base_url("ftp://api.example.com").is_err());
        assert!(validate_base_url("   ").is_err());
    }

    #[test]
    fn model_name_cannot_be_blank_and_legacy_names_upgrade_to_deepseek_flash() {
        assert_eq!(validate_model("  deepseek-flash ").unwrap(), "deepseek-flash");
        assert_eq!(validate_model("  deepseek-chat ").unwrap(), "deepseek-flash");
        assert_eq!(validate_model("deepseek-reasoner").unwrap(), "deepseek-flash");
        assert_eq!(validate_model("deepseek-v4-pro").unwrap(), "deepseek-v4-pro");
        assert!(validate_model("   ").is_err());
    }

    #[test]
    fn builds_ocr_endpoint_with_or_without_v1_suffix() {
        assert_eq!(
            build_ocr_endpoint("https://api.deepseek.com/v1"),
            "https://api.deepseek.com/v1/tools/ocr"
        );
        assert_eq!(
            build_ocr_endpoint("https://api.deepseek.com"),
            "https://api.deepseek.com/v1/tools/ocr"
        );
        assert_eq!(
            build_ocr_endpoint("https://proxy.example.com/v1/"),
            "https://proxy.example.com/v1/tools/ocr"
        );
    }

    #[test]
    fn parses_ocr_response_with_keepalive_newlines_and_orders_pages() {
        let raw = "\n\n\n{\"id\":\"ocr-1\",\"object\":\"ocr.result\",\"created\":1700000000,\"purpose\":\"rich_layout_recognition\",\"page_count\":2,\"pages\":[{\"index\":1,\"text\":\"第二页\",\"finish_reason\":\"stop\"},{\"index\":0,\"text\":\"第一页\",\"finish_reason\":\"stop\"}]}";
        let (text, count) = parse_ocr_response_text(raw).unwrap();
        assert_eq!(count, 2);
        assert!(text.contains("--- 第 1 页 ---\n第一页"));
        assert!(text.find("第一页").unwrap() < text.find("第二页").unwrap());
    }

    #[test]
    fn infers_file_name_and_mime_from_magic_bytes() {
        let (name, mime) = infer_ocr_file_meta("https://example.com/download?id=99", b"%PDF-1.4\n...", 0);
        assert_eq!(name, "attachment_1.pdf");
        assert_eq!(mime, "application/pdf");

        let (jpg_name, jpg_mime) = infer_ocr_file_meta("https://cdn.example.com/a/scan01.png", &[0xFF, 0xD8, 0xFF, 0xE0], 1);
        assert_eq!(jpg_name, "scan01.png");
        assert_eq!(jpg_mime, "image/jpeg");
    }

    #[test]
    fn endpoint_falls_back_to_saved_settings_then_defaults() {
        let db = create_db();
        assert_eq!(
            resolve_endpoint(&db.dao, None, None).unwrap(),
            (DEFAULT_BASE_URL.to_string(), DEFAULT_MODEL.to_string())
        );

        db.dao.save_setting(BASE_URL_SETTING, "https://example.com/v1").unwrap();
        db.dao.save_setting(MODEL_SETTING, "custom-model").unwrap();
        assert_eq!(
            resolve_endpoint(&db.dao, None, None).unwrap(),
            ("https://example.com/v1".to_string(), "custom-model".to_string())
        );

        // 调用方传入不安全的地址时直接拒绝，不会带着 Key 去请求
        assert!(resolve_endpoint(&db.dao, Some("http://evil.example.com".to_string()), None).is_err());
    }

    #[test]
    fn api_key_is_stored_protected_and_never_in_plain_text() {
        let db = create_db();

        save_api_key(&db.dao, "  sk-test-123456  ").unwrap();

        assert!(!stored_key(&db.dao).contains("sk-test-123456"));
        assert!(read_config_status(&db.dao).unwrap().has_configured);
        assert_eq!(load_api_key(&db.dao).unwrap(), "sk-test-123456");
        assert_eq!(read_config_status(&db.dao).unwrap().key_protection, current_key_protection());
    }

    #[test]
    fn undecryptable_key_counts_as_not_configured() {
        let db = create_db();
        // 不是有效的系统加密密文，相当于数据库是从别的 Windows 账号或别的电脑拷来的
        db.dao.save_setting(ENCRYPTION_KEY_SETTING, "dpapi:v1:AAAA").unwrap();

        let status = read_config_status(&db.dao).unwrap();
        assert!(!status.has_configured);
        let err = load_api_key(&db.dao).unwrap_err();
        assert!(err.contains("重新输入"), "{err}");
    }

    #[test]
    fn legacy_obfuscated_key_is_read_and_then_upgraded() {
        let db = create_db();
        db.dao
            .save_setting(ENCRYPTION_KEY_SETTING, &crate::utils::secret_store::mask_legacy("sk-legacy"))
            .unwrap();

        assert_eq!(load_api_key(&db.dao).unwrap(), "sk-legacy");

        if cfg!(windows) {
            assert!(is_dpapi_protected(&stored_key(&db.dao)), "读取旧格式后应升级为系统加密保存");
        }
    }

    #[test]
    fn clearing_the_key_makes_the_feature_unconfigured() {
        let db = create_db();
        save_api_key(&db.dao, "sk-x").unwrap();

        db.dao.clear_setting(ENCRYPTION_KEY_SETTING).unwrap();

        assert!(!read_config_status(&db.dao).unwrap().has_configured);
        assert!(load_api_key(&db.dao).unwrap_err().contains("未配置"));
        // 清除可以重复执行
        db.dao.clear_setting(ENCRYPTION_KEY_SETTING).unwrap();
    }

    #[test]
    fn error_preview_keeps_the_head_of_long_responses() {
        assert_eq!(error_preview("  short error  "), "short error");
        let long = "x".repeat(1000);
        let preview = error_preview(&long);
        assert_eq!(preview.chars().count(), MAX_ERROR_PREVIEW_CHARS + 1);
        assert!(preview.ends_with('…'));
    }
}

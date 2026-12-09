// AI 智能体模型定义
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiSession {
    pub id: String,
    pub patient_id: String,
    pub title: String,
    pub model: String,
    pub rolling_summary: Option<String>,
    pub system_prompt: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMessage {
    pub id: String,
    pub session_id: String,
    pub role: String, // "user" | "assistant" | "system" | "tool"
    pub content: Option<String>,
    pub reasoning_content: Option<String>,
    pub tool_calls: Option<String>,
    pub tool_call_id: Option<String>,
    pub is_archived: i32,
    pub tokens_estimate: i32,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiIdempotencyRecord {
    pub idempotency_key: String,
    pub action_type: String,
    pub session_id: Option<String>,
    pub request_hash: String,
    pub status: String, // "pending" | "processing" | "completed" | "failed"
    pub result_payload: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolAuditRecord {
    pub id: String,
    pub session_id: String,
    pub tool_name: String,
    pub security_level: String, // "L1" | "L2" | "L3"
    pub parameters: Option<String>,
    pub user_action: Option<String>, // "auto_allowed" | "confirmed" | "rejected"
    pub execution_result: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportAiRecord {
    pub report_id: String,
    pub patient_id: String,
    pub report_name: Option<String>,
    pub report_time: Option<String>,
    pub medical_org: Option<String>,
    pub ocr_combined_text: Option<String>,
    pub ocr_status: String, // "pending" | "partial" | "completed" | "failed"
    pub ocr_updated_at: Option<String>,
    pub custom_prompt: Option<String>,
    pub interpretation_text: Option<String>,
    pub reasoning_content: Option<String>,
    pub interpretation_model: Option<String>,
    pub interpretation_updated_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportOcrAttachment {
    pub id: String,
    pub report_id: String,
    pub patient_id: String,
    pub attachment_index: i32,
    pub file_url: String,
    pub file_name: Option<String>,
    pub status: String, // "pending" | "completed" | "failed"
    pub ocr_text: Option<String>,
    pub page_count: i32,
    pub error_message: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportAiDetail {
    pub record: Option<ReportAiRecord>,
    pub attachments: Vec<ReportOcrAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveReportOcrAttachmentInput {
    pub report_id: String,
    pub patient_id: String,
    pub attachment_index: i32,
    pub file_url: String,
    pub file_name: Option<String>,
    pub status: String,
    pub ocr_text: Option<String>,
    pub page_count: i32,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveReportAiRecordInput {
    pub report_id: String,
    pub patient_id: String,
    pub report_name: Option<String>,
    pub report_time: Option<String>,
    pub medical_org: Option<String>,
    pub ocr_combined_text: Option<String>,
    pub ocr_status: Option<String>,
    pub ocr_updated_at: Option<String>,
    pub custom_prompt: Option<String>,
    pub interpretation_text: Option<String>,
    pub reasoning_content: Option<String>,
    pub interpretation_model: Option<String>,
    pub interpretation_updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReportMultiInterpretation {
    pub id: String,
    pub patient_id: String,
    pub report_ids_json: String,
    pub report_set_key: String,
    pub reports_snapshot_json: Option<String>,
    pub title: Option<String>,
    pub custom_prompt: Option<String>,
    pub interpretation_text: Option<String>,
    pub reasoning_content: Option<String>,
    pub interpretation_model: Option<String>,
    pub interpretation_updated_at: Option<String>,
    pub comparison_json: Option<String>,
    pub comparison_reasoning: Option<String>,
    pub comparison_model: Option<String>,
    pub comparison_updated_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveReportMultiInterpretationInput {
    pub patient_id: String,
    pub report_ids: Vec<String>,
    #[serde(default)]
    pub reports_snapshot_json: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub custom_prompt: Option<String>,
    #[serde(default)]
    pub interpretation_text: Option<String>,
    #[serde(default)]
    pub reasoning_content: Option<String>,
    #[serde(default)]
    pub interpretation_model: Option<String>,
    #[serde(default)]
    pub interpretation_updated_at: Option<String>,
    #[serde(default)]
    pub comparison_json: Option<String>,
    #[serde(default)]
    pub comparison_reasoning: Option<String>,
    #[serde(default)]
    pub comparison_model: Option<String>,
    #[serde(default)]
    pub comparison_updated_at: Option<String>,
}

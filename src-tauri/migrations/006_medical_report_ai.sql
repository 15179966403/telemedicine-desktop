-- 体检报告 AI OCR 识别与解读文本本地存储
-- 版本: 6
-- 描述: 1. 按 report_id 与附件序号存储 DeepSeek OCR 识别结果，支持多附件顺序识别与仅重试失败附件；
--       2. 按 report_id 覆盖存储面向客户的解读正文与深度思考过程；
--       3. 将已下线的旧模型标识统一迁移为 deepseek-flash。

CREATE TABLE IF NOT EXISTS report_ai_records (
    report_id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    report_name TEXT,
    report_time TEXT,
    medical_org TEXT,
    ocr_combined_text TEXT,
    ocr_status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'partial' | 'completed' | 'failed'
    ocr_updated_at TEXT,
    custom_prompt TEXT,
    interpretation_text TEXT,
    reasoning_content TEXT,
    interpretation_model TEXT,
    interpretation_updated_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_ocr_attachments (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    attachment_index INTEGER NOT NULL,
    file_url TEXT NOT NULL,
    file_name TEXT,
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'completed' | 'failed'
    ocr_text TEXT,
    page_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(report_id, attachment_index)
);

CREATE INDEX IF NOT EXISTS idx_report_ai_records_patient ON report_ai_records(patient_id);
CREATE INDEX IF NOT EXISTS idx_report_ocr_att_report ON report_ocr_attachments(report_id, attachment_index);

UPDATE app_settings
SET value = 'deepseek-flash', updated_at = CURRENT_TIMESTAMP
WHERE key = 'deepseek_model'
  AND value IN ('deepseek-chat', 'deepseek-reasoner', 'deepseek-4.1-flash');

UPDATE ai_sessions
SET model = 'deepseek-flash', updated_at = CURRENT_TIMESTAMP
WHERE model IN ('deepseek-chat', 'deepseek-reasoner', 'deepseek-4.1-flash');

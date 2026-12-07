-- 同一客户多份体检报告联合 AI 解读本地存储
-- 版本: 7
-- 描述: 1. 新增 report_multi_interpretations 表，按 (patient_id, report_set_key) 唯一存储同一客户多份报告组合的联合解读；
--       2. 同一报告组合再次生成或修改时覆盖更新，不同报告组合彼此独立保留；
--       3. 各单份报告的 OCR 识别结果仍复用 report_ocr_attachments / report_ai_records，不重复存储。

CREATE TABLE IF NOT EXISTS report_multi_interpretations (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    report_ids_json TEXT NOT NULL,
    report_set_key TEXT NOT NULL,
    reports_snapshot_json TEXT,
    title TEXT,
    custom_prompt TEXT,
    interpretation_text TEXT,
    reasoning_content TEXT,
    interpretation_model TEXT,
    interpretation_updated_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(patient_id, report_set_key)
);

CREATE INDEX IF NOT EXISTS idx_report_multi_interp_patient
    ON report_multi_interpretations(patient_id, updated_at DESC);

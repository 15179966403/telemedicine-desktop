// AI 专属数据访问层 (AiDao)
use crate::database::connection::{try_get_database, DbConnection};
use crate::models::{
    AiIdempotencyRecord, AiMessage, AiSession, AiToolAuditRecord, ReportAiDetail, ReportAiRecord,
    ReportMultiInterpretation, ReportOcrAttachment, SaveReportAiRecordInput,
    SaveReportMultiInterpretationInput, SaveReportOcrAttachmentInput,
};
use rusqlite::{params, OptionalExtension, Result};
use uuid::Uuid;

pub struct AiDao {
    connection: DbConnection,
}

impl AiDao {
    pub fn new() -> Self {
        Self::try_new().unwrap_or_else(|e| panic!("{}", e))
    }

    pub fn try_new() -> Result<Self, String> {
        let db = try_get_database()?;
        Ok(Self {
            connection: db.get_connection(),
        })
    }

    /// 使用指定连接（单元测试使用）
    pub fn with_connection(connection: DbConnection) -> Self {
        Self { connection }
    }

    /// 获取或创建指定客户的唯一固定 Session (1:1 绑定)
    pub fn get_or_create_session(&self, patient_id: &str, default_title: &str) -> Result<AiSession, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();

        // 1. 先尝试查询已有 Session
        let mut stmt = conn.prepare(
            "SELECT id, patient_id, title, model, rolling_summary, system_prompt, created_at, updated_at
             FROM ai_sessions WHERE patient_id = ?1"
        )?;

        let existing = stmt.query_row(params![patient_id], |row| {
            Ok(AiSession {
                id: row.get(0)?,
                patient_id: row.get(1)?,
                title: row.get(2)?,
                model: row.get(3)?,
                rolling_summary: row.get(4)?,
                system_prompt: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        }).optional()?;

        if let Some(session) = existing {
            return Ok(session);
        }

        // 2. 没有则插入新会话
        let session_id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO ai_sessions (id, patient_id, title, model, rolling_summary, system_prompt)
             VALUES (?1, ?2, ?3, 'deepseek-flash', NULL, NULL)",
            params![session_id, patient_id, default_title],
        )?;

        let new_session = AiSession {
            id: session_id,
            patient_id: patient_id.to_string(),
            title: default_title.to_string(),
            model: "deepseek-flash".to_string(),
            rolling_summary: None,
            system_prompt: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            updated_at: chrono::Utc::now().to_rfc3339(),
        };

        Ok(new_session)
    }

    /// 更新滚动摘要并归档早期历史消息
    pub fn update_rolling_summary(
        &self,
        session_id: &str,
        summary: &str,
        archive_before_created_at: Option<&str>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction()?;

        // 更新 session 摘要
        tx.execute(
            "UPDATE ai_sessions SET rolling_summary = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2",
            params![summary, session_id],
        )?;

        // 归档旧消息
        if let Some(time_threshold) = archive_before_created_at {
            tx.execute(
                "UPDATE ai_messages SET is_archived = 1 WHERE session_id = ?1 AND created_at <= ?2",
                params![session_id, time_threshold],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    /// 保存 AI 消息。
    /// created_at 使用前端的 ISO 时间：同一会话里的时间戳格式保持一致，才能按字符串比较先后（归档旧消息靠它）。
    pub fn save_message(&self, msg: &AiMessage) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let created_at = if msg.created_at.trim().is_empty() {
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        } else {
            msg.created_at.clone()
        };
        conn.execute(
            "INSERT INTO ai_messages (id, session_id, role, content, reasoning_content, tool_calls, tool_call_id, is_archived, tokens_estimate, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                msg.id,
                msg.session_id,
                msg.role,
                msg.content,
                msg.reasoning_content,
                msg.tool_calls,
                msg.tool_call_id,
                msg.is_archived,
                msg.tokens_estimate,
                created_at,
            ],
        )?;

        // 同步更新 session updated_at
        let _ = conn.execute(
            "UPDATE ai_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
            params![msg.session_id],
        );

        Ok(())
    }

    /// 获取最近 limit 条未归档的消息（按时间正序），供日常对话上下文组合
    pub fn get_active_messages(&self, session_id: &str, limit: i64) -> Result<Vec<AiMessage>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        // 先取最近的 limit 条，再按时间正序返回。同一时间写入的消息按写入先后（rowid）区分。
        let mut stmt = conn.prepare(
            "SELECT id, session_id, role, content, reasoning_content, tool_calls, tool_call_id, is_archived, tokens_estimate, created_at
             FROM ai_messages
             WHERE id IN (
                 SELECT id FROM ai_messages
                 WHERE session_id = ?1 AND is_archived = 0
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?2
             )
             ORDER BY created_at ASC, rowid ASC"
        )?;

        let iter = stmt.query_map(params![session_id, limit], |row| {
            Ok(AiMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                reasoning_content: row.get(4)?,
                tool_calls: row.get(5)?,
                tool_call_id: row.get(6)?,
                is_archived: row.get(7)?,
                tokens_estimate: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;

        let mut messages = Vec::new();
        for msg in iter {
            messages.push(msg?);
        }

        Ok(messages)
    }

    /// 获取该 Session 的所有消息（包含已归档，用于界面历史分页滚动）
    pub fn get_all_messages(&self, session_id: &str, page: i32, page_size: i32) -> Result<Vec<AiMessage>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let offset = (page - 1) * page_size;
        let mut stmt = conn.prepare(
            "SELECT id, session_id, role, content, reasoning_content, tool_calls, tool_call_id, is_archived, tokens_estimate, created_at
             FROM ai_messages
             WHERE session_id = ?1
             ORDER BY created_at ASC, rowid ASC
             LIMIT ?2 OFFSET ?3"
        )?;

        let iter = stmt.query_map(params![session_id, page_size, offset], |row| {
            Ok(AiMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                reasoning_content: row.get(4)?,
                tool_calls: row.get(5)?,
                tool_call_id: row.get(6)?,
                is_archived: row.get(7)?,
                tokens_estimate: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;

        let mut messages = Vec::new();
        for msg in iter {
            messages.push(msg?);
        }

        Ok(messages)
    }

    /// 幂等性控制：检查并初始化记录（如果不存在则插入 pending，已存在则返回已有状态）
    pub fn check_or_init_idempotency(
        &self,
        idempotency_key: &str,
        action_type: &str,
        session_id: Option<&str>,
        request_hash: &str,
    ) -> Result<AiIdempotencyRecord, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();

        // 尝试查询已有
        let mut stmt = conn.prepare(
            "SELECT idempotency_key, action_type, session_id, request_hash, status, result_payload, error_message, created_at, updated_at
             FROM ai_idempotency_records WHERE idempotency_key = ?1"
        )?;

        let existing = stmt.query_row(params![idempotency_key], |row| {
            Ok(AiIdempotencyRecord {
                idempotency_key: row.get(0)?,
                action_type: row.get(1)?,
                session_id: row.get(2)?,
                request_hash: row.get(3)?,
                status: row.get(4)?,
                result_payload: row.get(5)?,
                error_message: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        }).optional()?;

        if let Some(record) = existing {
            return Ok(record);
        }

        // 不存在则原子插入 pending
        conn.execute(
            "INSERT INTO ai_idempotency_records (idempotency_key, action_type, session_id, request_hash, status)
             VALUES (?1, ?2, ?3, ?4, 'pending')",
            params![idempotency_key, action_type, session_id, request_hash],
        )?;

        Ok(AiIdempotencyRecord {
            idempotency_key: idempotency_key.to_string(),
            action_type: action_type.to_string(),
            session_id: session_id.map(|s| s.to_string()),
            request_hash: request_hash.to_string(),
            status: "pending".to_string(),
            result_payload: None,
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            updated_at: chrono::Utc::now().to_rfc3339(),
        })
    }

    /// 标记幂等完成
    pub fn complete_idempotency(&self, idempotency_key: &str, result_payload: &str) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "UPDATE ai_idempotency_records
             SET status = 'completed', result_payload = ?1, updated_at = CURRENT_TIMESTAMP
             WHERE idempotency_key = ?2",
            params![result_payload, idempotency_key],
        )?;
        Ok(())
    }

    /// 标记幂等失败
    pub fn fail_idempotency(&self, idempotency_key: &str, error_message: &str) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "UPDATE ai_idempotency_records
             SET status = 'failed', error_message = ?1, updated_at = CURRENT_TIMESTAMP
             WHERE idempotency_key = ?2",
            params![error_message, idempotency_key],
        )?;
        Ok(())
    }

    /// 记录工具审计日志
    pub fn log_tool_audit(&self, audit: &AiToolAuditRecord) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "INSERT INTO ai_tool_audit_records (id, session_id, tool_name, security_level, parameters, user_action, execution_result)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                audit.id,
                audit.session_id,
                audit.tool_name,
                audit.security_level,
                audit.parameters,
                audit.user_action,
                audit.execution_result,
            ],
        )?;
        Ok(())
    }

    /// 获取工具审计列表
    pub fn get_tool_audits(&self, session_id: &str, limit: i64) -> Result<Vec<AiToolAuditRecord>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, session_id, tool_name, security_level, parameters, user_action, execution_result, created_at
             FROM ai_tool_audit_records WHERE session_id = ?1 ORDER BY created_at DESC LIMIT ?2"
        )?;

        let iter = stmt.query_map(params![session_id, limit], |row| {
            Ok(AiToolAuditRecord {
                id: row.get(0)?,
                session_id: row.get(1)?,
                tool_name: row.get(2)?,
                security_level: row.get(3)?,
                parameters: row.get(4)?,
                user_action: row.get(5)?,
                execution_result: row.get(6)?,
                created_at: row.get(7)?,
            })
        })?;

        let mut audits = Vec::new();
        for item in iter {
            audits.push(item?);
        }

        Ok(audits)
    }

    /// 保存本地应用设置（键值对，如加密密钥）
    pub fn save_setting(&self, key: &str, value: &str) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES (?1, ?2, CURRENT_TIMESTAMP)
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = CURRENT_TIMESTAMP",
            params![key, value],
        )?;
        Ok(())
    }

    /// 删除一条本地应用设置
    pub fn clear_setting(&self, key: &str) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
        Ok(())
    }

    /// 读取本地应用设置
    pub fn get_setting(&self, key: &str) -> Result<Option<String>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let mut stmt = conn.prepare("SELECT value FROM app_settings WHERE key = ?1")?;
        let res = stmt.query_row(params![key], |row| row.get(0)).optional()?;
        Ok(res)
    }

    // -------------------------------------------------------------
    // 体检报告 OCR 识别与解读存储
    // -------------------------------------------------------------

    fn now_iso() -> String {
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
    }

    fn map_report_record(row: &rusqlite::Row) -> rusqlite::Result<ReportAiRecord> {
        Ok(ReportAiRecord {
            report_id: row.get(0)?,
            patient_id: row.get(1)?,
            report_name: row.get(2)?,
            report_time: row.get(3)?,
            medical_org: row.get(4)?,
            ocr_combined_text: row.get(5)?,
            ocr_status: row.get(6)?,
            ocr_updated_at: row.get(7)?,
            custom_prompt: row.get(8)?,
            interpretation_text: row.get(9)?,
            reasoning_content: row.get(10)?,
            interpretation_model: row.get(11)?,
            interpretation_updated_at: row.get(12)?,
            created_at: row.get(13)?,
            updated_at: row.get(14)?,
        })
    }

    fn map_report_attachment(row: &rusqlite::Row) -> rusqlite::Result<ReportOcrAttachment> {
        Ok(ReportOcrAttachment {
            id: row.get(0)?,
            report_id: row.get(1)?,
            patient_id: row.get(2)?,
            attachment_index: row.get(3)?,
            file_url: row.get(4)?,
            file_name: row.get(5)?,
            status: row.get(6)?,
            ocr_text: row.get(7)?,
            page_count: row.get(8)?,
            error_message: row.get(9)?,
            updated_at: row.get(10)?,
        })
    }

    fn query_attachments_with_conn(
        conn: &rusqlite::Connection,
        report_id: &str,
    ) -> Result<Vec<ReportOcrAttachment>, Box<dyn std::error::Error>> {
        let mut stmt = conn.prepare(
            "SELECT id, report_id, patient_id, attachment_index, file_url, file_name,
                    status, ocr_text, page_count, error_message, updated_at
             FROM report_ocr_attachments
             WHERE report_id = ?1
             ORDER BY attachment_index ASC",
        )?;
        let iter = stmt.query_map(params![report_id], Self::map_report_attachment)?;
        let mut items = Vec::new();
        for item in iter {
            items.push(item?);
        }
        Ok(items)
    }

    fn query_record_with_conn(
        conn: &rusqlite::Connection,
        report_id: &str,
    ) -> Result<Option<ReportAiRecord>, Box<dyn std::error::Error>> {
        let mut stmt = conn.prepare(
            "SELECT report_id, patient_id, report_name, report_time, medical_org,
                    ocr_combined_text, ocr_status, ocr_updated_at, custom_prompt,
                    interpretation_text, reasoning_content, interpretation_model,
                    interpretation_updated_at, created_at, updated_at
             FROM report_ai_records
             WHERE report_id = ?1",
        )?;
        let res = stmt
            .query_row(params![report_id], Self::map_report_record)
            .optional()?;
        Ok(res)
    }

    fn summarize_attachments(attachments: &[ReportOcrAttachment]) -> (String, String) {
        if attachments.is_empty() {
            return ("pending".to_string(), String::new());
        }
        let completed_count = attachments.iter().filter(|a| a.status == "completed").count();
        let failed_count = attachments.iter().filter(|a| a.status == "failed").count();

        let status = if completed_count == attachments.len() {
            "completed".to_string()
        } else if completed_count > 0 {
            "partial".to_string()
        } else if failed_count > 0 {
            "failed".to_string()
        } else {
            "pending".to_string()
        };

        let mut parts = Vec::new();
        for att in attachments {
            if att.status == "completed" {
                if let Some(text) = att.ocr_text.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let label = att
                        .file_name
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .map(|name| format!("【附件 {} · {}】", att.attachment_index + 1, name))
                        .unwrap_or_else(|| format!("【附件 {}】", att.attachment_index + 1));
                    parts.push(format!("{}\n{}", label, text));
                }
            }
        }
        (status, parts.join("\n\n"))
    }

    fn sync_record_ocr_from_attachments(
        tx: &rusqlite::Transaction,
        report_id: &str,
        patient_id: &str,
        now: &str,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let attachments = Self::query_attachments_with_conn(tx, report_id)?;
        let (ocr_status, combined_text) = Self::summarize_attachments(&attachments);
        let existing = Self::query_record_with_conn(tx, report_id)?;

        if existing.is_some() {
            tx.execute(
                "UPDATE report_ai_records
                 SET ocr_combined_text = ?1, ocr_status = ?2, ocr_updated_at = ?3, updated_at = ?3
                 WHERE report_id = ?4",
                params![combined_text, ocr_status, now, report_id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO report_ai_records (
                    report_id, patient_id, ocr_combined_text, ocr_status, ocr_updated_at, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5)",
                params![report_id, patient_id, combined_text, ocr_status, now],
            )?;
        }
        Ok(())
    }

    pub fn get_report_ai_detail(&self, report_id: &str) -> Result<ReportAiDetail, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let record = Self::query_record_with_conn(&conn, report_id)?;
        let attachments = Self::query_attachments_with_conn(&conn, report_id)?;
        Ok(ReportAiDetail { record, attachments })
    }

    pub fn list_report_ai_summaries(&self, patient_id: &str) -> Result<Vec<ReportAiRecord>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT report_id, patient_id, report_name, report_time, medical_org,
                    ocr_combined_text, ocr_status, ocr_updated_at, custom_prompt,
                    interpretation_text, reasoning_content, interpretation_model,
                    interpretation_updated_at, created_at, updated_at
             FROM report_ai_records
             WHERE patient_id = ?1
             ORDER BY updated_at DESC",
        )?;
        let iter = stmt.query_map(params![patient_id], Self::map_report_record)?;
        let mut records = Vec::new();
        for row in iter {
            records.push(row?);
        }
        Ok(records)
    }

    /// 同步报告的最新附件清单：同序号且同 URL 的附件保留既有识别结果，其余重置或补建
    pub fn reconcile_report_attachments(
        &self,
        report_id: &str,
        patient_id: &str,
        file_urls: &[String],
    ) -> Result<ReportAiDetail, Box<dyn std::error::Error>> {
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction()?;
        let now = Self::now_iso();

        let existing = Self::query_attachments_with_conn(&tx, report_id)?;
        let mut changed = false;

        // 删除多出来的旧附件行
        let new_len = file_urls.len() as i32;
        let deleted = tx.execute(
            "DELETE FROM report_ocr_attachments WHERE report_id = ?1 AND attachment_index >= ?2",
            params![report_id, new_len],
        )?;
        if deleted > 0 {
            changed = true;
        }

        for (idx, url) in file_urls.iter().enumerate() {
            let idx_i32 = idx as i32;
            let matched = existing
                .iter()
                .find(|item| item.attachment_index == idx_i32);

            if let Some(prev) = matched {
                if prev.file_url == *url {
                    continue;
                }
            }

            changed = true;
            let att_id = matched
                .map(|m| m.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let file_name = url
                .split('?')
                .next()
                .and_then(|clean| clean.rsplit('/').next())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string());

            tx.execute(
                "INSERT INTO report_ocr_attachments (
                    id, report_id, patient_id, attachment_index, file_url, file_name,
                    status, ocr_text, page_count, error_message, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', NULL, 0, NULL, ?7)
                 ON CONFLICT(report_id, attachment_index) DO UPDATE SET
                    patient_id = excluded.patient_id,
                    file_url = excluded.file_url,
                    file_name = excluded.file_name,
                    status = 'pending',
                    ocr_text = NULL,
                    page_count = 0,
                    error_message = NULL,
                    updated_at = excluded.updated_at",
                params![att_id, report_id, patient_id, idx_i32, url, file_name, now],
            )?;
        }

        if changed {
            Self::sync_record_ocr_from_attachments(&tx, report_id, patient_id, &now)?;
        }

        let record = Self::query_record_with_conn(&tx, report_id)?;
        let attachments = Self::query_attachments_with_conn(&tx, report_id)?;
        tx.commit()?;
        Ok(ReportAiDetail { record, attachments })
    }

    pub fn upsert_report_ocr_attachment(
        &self,
        input: &SaveReportOcrAttachmentInput,
    ) -> Result<ReportOcrAttachment, Box<dyn std::error::Error>> {
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction()?;
        let now = Self::now_iso();

        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM report_ocr_attachments WHERE report_id = ?1 AND attachment_index = ?2",
                params![input.report_id, input.attachment_index],
                |row| row.get(0),
            )
            .optional()?;
        let att_id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());

        tx.execute(
            "INSERT INTO report_ocr_attachments (
                id, report_id, patient_id, attachment_index, file_url, file_name,
                status, ocr_text, page_count, error_message, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(report_id, attachment_index) DO UPDATE SET
                patient_id = excluded.patient_id,
                file_url = excluded.file_url,
                file_name = COALESCE(excluded.file_name, report_ocr_attachments.file_name),
                status = excluded.status,
                ocr_text = CASE WHEN excluded.status = 'completed' THEN excluded.ocr_text ELSE report_ocr_attachments.ocr_text END,
                page_count = CASE WHEN excluded.status = 'completed' THEN excluded.page_count ELSE report_ocr_attachments.page_count END,
                error_message = excluded.error_message,
                updated_at = excluded.updated_at",
            params![
                att_id,
                input.report_id,
                input.patient_id,
                input.attachment_index,
                input.file_url,
                input.file_name,
                input.status,
                input.ocr_text,
                input.page_count,
                input.error_message,
                now,
            ],
        )?;

        Self::sync_record_ocr_from_attachments(&tx, &input.report_id, &input.patient_id, &now)?;

        let saved = tx.query_row(
            "SELECT id, report_id, patient_id, attachment_index, file_url, file_name,
                    status, ocr_text, page_count, error_message, updated_at
             FROM report_ocr_attachments WHERE report_id = ?1 AND attachment_index = ?2",
            params![input.report_id, input.attachment_index],
            Self::map_report_attachment,
        )?;

        tx.commit()?;
        Ok(saved)
    }

    pub fn upsert_report_ai_record(
        &self,
        input: &SaveReportAiRecordInput,
    ) -> Result<ReportAiRecord, Box<dyn std::error::Error>> {
        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction()?;
        let now = Self::now_iso();
        let existing = Self::query_record_with_conn(&tx, &input.report_id)?;

        let merged = match existing {
            Some(prev) => ReportAiRecord {
                report_id: input.report_id.clone(),
                patient_id: input.patient_id.clone(),
                report_name: input.report_name.clone().or(prev.report_name),
                report_time: input.report_time.clone().or(prev.report_time),
                medical_org: input.medical_org.clone().or(prev.medical_org),
                ocr_combined_text: input.ocr_combined_text.clone().or(prev.ocr_combined_text),
                ocr_status: input.ocr_status.clone().unwrap_or(prev.ocr_status),
                ocr_updated_at: input.ocr_updated_at.clone().or(prev.ocr_updated_at),
                custom_prompt: input.custom_prompt.clone().or(prev.custom_prompt),
                interpretation_text: input.interpretation_text.clone().or(prev.interpretation_text),
                reasoning_content: input.reasoning_content.clone().or(prev.reasoning_content),
                interpretation_model: input.interpretation_model.clone().or(prev.interpretation_model),
                interpretation_updated_at: input
                    .interpretation_updated_at
                    .clone()
                    .or(prev.interpretation_updated_at),
                created_at: prev.created_at,
                updated_at: now.clone(),
            },
            None => ReportAiRecord {
                report_id: input.report_id.clone(),
                patient_id: input.patient_id.clone(),
                report_name: input.report_name.clone(),
                report_time: input.report_time.clone(),
                medical_org: input.medical_org.clone(),
                ocr_combined_text: input.ocr_combined_text.clone(),
                ocr_status: input.ocr_status.clone().unwrap_or_else(|| "pending".to_string()),
                ocr_updated_at: input.ocr_updated_at.clone(),
                custom_prompt: input.custom_prompt.clone(),
                interpretation_text: input.interpretation_text.clone(),
                reasoning_content: input.reasoning_content.clone(),
                interpretation_model: input.interpretation_model.clone(),
                interpretation_updated_at: input.interpretation_updated_at.clone(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
        };

        tx.execute(
            "INSERT INTO report_ai_records (
                report_id, patient_id, report_name, report_time, medical_org,
                ocr_combined_text, ocr_status, ocr_updated_at, custom_prompt,
                interpretation_text, reasoning_content, interpretation_model,
                interpretation_updated_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(report_id) DO UPDATE SET
                patient_id = excluded.patient_id,
                report_name = excluded.report_name,
                report_time = excluded.report_time,
                medical_org = excluded.medical_org,
                ocr_combined_text = excluded.ocr_combined_text,
                ocr_status = excluded.ocr_status,
                ocr_updated_at = excluded.ocr_updated_at,
                custom_prompt = excluded.custom_prompt,
                interpretation_text = excluded.interpretation_text,
                reasoning_content = excluded.reasoning_content,
                interpretation_model = excluded.interpretation_model,
                interpretation_updated_at = excluded.interpretation_updated_at,
                updated_at = excluded.updated_at",
            params![
                merged.report_id,
                merged.patient_id,
                merged.report_name,
                merged.report_time,
                merged.medical_org,
                merged.ocr_combined_text,
                merged.ocr_status,
                merged.ocr_updated_at,
                merged.custom_prompt,
                merged.interpretation_text,
                merged.reasoning_content,
                merged.interpretation_model,
                merged.interpretation_updated_at,
                merged.created_at,
                merged.updated_at,
            ],
        )?;

        tx.commit()?;
        Ok(merged)
    }

    // -------------------------------------------------------------
    // 同一客户多份体检报告联合解读存储
    // -------------------------------------------------------------

    pub fn build_report_set_key(report_ids: &[String]) -> Result<(Vec<String>, String), Box<dyn std::error::Error>> {
        let mut ordered_unique: Vec<String> = Vec::new();
        for raw in report_ids {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !ordered_unique.iter().any(|existing| existing == trimmed) {
                ordered_unique.push(trimmed.to_string());
            }
        }
        if ordered_unique.len() < 2 {
            return Err("联合解读至少需要指定 2 份有效体检报告".into());
        }
        let mut sorted = ordered_unique.clone();
        sorted.sort();
        let set_key = serde_json::to_string(&sorted)?;
        Ok((ordered_unique, set_key))
    }

    fn map_multi_interpretation(row: &rusqlite::Row) -> rusqlite::Result<ReportMultiInterpretation> {
        Ok(ReportMultiInterpretation {
            id: row.get(0)?,
            patient_id: row.get(1)?,
            report_ids_json: row.get(2)?,
            report_set_key: row.get(3)?,
            reports_snapshot_json: row.get(4)?,
            title: row.get(5)?,
            custom_prompt: row.get(6)?,
            interpretation_text: row.get(7)?,
            reasoning_content: row.get(8)?,
            interpretation_model: row.get(9)?,
            interpretation_updated_at: row.get(10)?,
            comparison_json: row.get(11)?,
            comparison_reasoning: row.get(12)?,
            comparison_model: row.get(13)?,
            comparison_updated_at: row.get(14)?,
            created_at: row.get(15)?,
            updated_at: row.get(16)?,
        })
    }

    fn query_multi_interpretation_by_set_with_conn(
        conn: &rusqlite::Connection,
        patient_id: &str,
        report_set_key: &str,
    ) -> Result<Option<ReportMultiInterpretation>, Box<dyn std::error::Error>> {
        let mut stmt = conn.prepare(
            "SELECT id, patient_id, report_ids_json, report_set_key, reports_snapshot_json,
                    title, custom_prompt, interpretation_text, reasoning_content,
                    interpretation_model, interpretation_updated_at,
                    comparison_json, comparison_reasoning, comparison_model, comparison_updated_at,
                    created_at, updated_at
             FROM report_multi_interpretations
             WHERE patient_id = ?1 AND report_set_key = ?2",
        )?;
        let res = stmt
            .query_row(params![patient_id, report_set_key], Self::map_multi_interpretation)
            .optional()?;
        Ok(res)
    }

    pub fn list_multi_report_interpretations(
        &self,
        patient_id: &str,
    ) -> Result<Vec<ReportMultiInterpretation>, Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, patient_id, report_ids_json, report_set_key, reports_snapshot_json,
                    title, custom_prompt, interpretation_text, reasoning_content,
                    interpretation_model, interpretation_updated_at,
                    comparison_json, comparison_reasoning, comparison_model, comparison_updated_at,
                    created_at, updated_at
             FROM report_multi_interpretations
             WHERE patient_id = ?1
             ORDER BY updated_at DESC",
        )?;
        let iter = stmt.query_map(params![patient_id], Self::map_multi_interpretation)?;
        let mut items = Vec::new();
        for row in iter {
            items.push(row?);
        }
        Ok(items)
    }

    /// 按 (patient_id, report_set_key) 覆盖保存同一报告组合的联合解读与指标对比缓存
    pub fn upsert_multi_report_interpretation(
        &self,
        input: &SaveReportMultiInterpretationInput,
    ) -> Result<ReportMultiInterpretation, Box<dyn std::error::Error>> {
        let (ordered_ids, report_set_key) = Self::build_report_set_key(&input.report_ids)?;
        let report_ids_json = serde_json::to_string(&ordered_ids)?;

        let mut conn = self.connection.lock().unwrap();
        let tx = conn.transaction()?;
        let now = Self::now_iso();
        let existing =
            Self::query_multi_interpretation_by_set_with_conn(&tx, &input.patient_id, &report_set_key)?;

        let merged = match existing {
            Some(prev) => ReportMultiInterpretation {
                id: prev.id,
                patient_id: input.patient_id.clone(),
                report_ids_json,
                report_set_key,
                reports_snapshot_json: input
                    .reports_snapshot_json
                    .clone()
                    .or(prev.reports_snapshot_json),
                title: input.title.clone().or(prev.title),
                custom_prompt: input.custom_prompt.clone().or(prev.custom_prompt),
                interpretation_text: input
                    .interpretation_text
                    .clone()
                    .or(prev.interpretation_text),
                reasoning_content: input.reasoning_content.clone().or(prev.reasoning_content),
                interpretation_model: input
                    .interpretation_model
                    .clone()
                    .or(prev.interpretation_model),
                interpretation_updated_at: input
                    .interpretation_updated_at
                    .clone()
                    .or(prev.interpretation_updated_at),
                comparison_json: input.comparison_json.clone().or(prev.comparison_json),
                comparison_reasoning: input
                    .comparison_reasoning
                    .clone()
                    .or(prev.comparison_reasoning),
                comparison_model: input.comparison_model.clone().or(prev.comparison_model),
                comparison_updated_at: input
                    .comparison_updated_at
                    .clone()
                    .or(prev.comparison_updated_at),
                created_at: prev.created_at,
                updated_at: now.clone(),
            },
            None => ReportMultiInterpretation {
                id: Uuid::new_v4().to_string(),
                patient_id: input.patient_id.clone(),
                report_ids_json,
                report_set_key,
                reports_snapshot_json: input.reports_snapshot_json.clone(),
                title: input.title.clone(),
                custom_prompt: input.custom_prompt.clone(),
                interpretation_text: input.interpretation_text.clone(),
                reasoning_content: input.reasoning_content.clone(),
                interpretation_model: input.interpretation_model.clone(),
                interpretation_updated_at: input.interpretation_updated_at.clone(),
                comparison_json: input.comparison_json.clone(),
                comparison_reasoning: input.comparison_reasoning.clone(),
                comparison_model: input.comparison_model.clone(),
                comparison_updated_at: input.comparison_updated_at.clone(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
        };

        tx.execute(
            "INSERT INTO report_multi_interpretations (
                id, patient_id, report_ids_json, report_set_key, reports_snapshot_json,
                title, custom_prompt, interpretation_text, reasoning_content,
                interpretation_model, interpretation_updated_at,
                comparison_json, comparison_reasoning, comparison_model, comparison_updated_at,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
             ON CONFLICT(patient_id, report_set_key) DO UPDATE SET
                report_ids_json = excluded.report_ids_json,
                reports_snapshot_json = excluded.reports_snapshot_json,
                title = excluded.title,
                custom_prompt = excluded.custom_prompt,
                interpretation_text = excluded.interpretation_text,
                reasoning_content = excluded.reasoning_content,
                interpretation_model = excluded.interpretation_model,
                interpretation_updated_at = excluded.interpretation_updated_at,
                comparison_json = excluded.comparison_json,
                comparison_reasoning = excluded.comparison_reasoning,
                comparison_model = excluded.comparison_model,
                comparison_updated_at = excluded.comparison_updated_at,
                updated_at = excluded.updated_at",
            params![
                merged.id,
                merged.patient_id,
                merged.report_ids_json,
                merged.report_set_key,
                merged.reports_snapshot_json,
                merged.title,
                merged.custom_prompt,
                merged.interpretation_text,
                merged.reasoning_content,
                merged.interpretation_model,
                merged.interpretation_updated_at,
                merged.comparison_json,
                merged.comparison_reasoning,
                merged.comparison_model,
                merged.comparison_updated_at,
                merged.created_at,
                merged.updated_at,
            ],
        )?;

        tx.commit()?;
        Ok(merged)
    }

    pub fn delete_multi_report_interpretation(
        &self,
        id: &str,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let conn = self.connection.lock().unwrap();
        conn.execute(
            "DELETE FROM report_multi_interpretations WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::migrations::MigrationManager;
    use rusqlite::Connection;
    use std::sync::{Arc, Mutex};
    use tempfile::tempdir;

    /// 目录放在最后声明，析构时最后释放：数据库连接关掉之后再删临时目录，否则 Windows 上会删不掉
    struct TestDb {
        dao: AiDao,
        /// 测试用的会话编号。消息表对会话有外键，存消息之前必须先有会话
        session_id: String,
        _dir: tempfile::TempDir,
    }

    fn create_dao() -> TestDb {
        let dir = tempdir().unwrap();
        let conn = Connection::open(dir.path().join("test.db")).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        MigrationManager::new().run_migrations(&conn).unwrap();
        let dao = AiDao::with_connection(Arc::new(Mutex::new(conn)));
        let session_id = dao.get_or_create_session("123456", "测试").unwrap().id;
        TestDb {
            dao,
            session_id,
            _dir: dir,
        }
    }

    fn message(session_id: &str, id: &str, created_at: &str) -> AiMessage {
        AiMessage {
            id: id.to_string(),
            session_id: session_id.to_string(),
            role: "user".to_string(),
            content: Some(id.to_string()),
            reasoning_content: None,
            tool_calls: None,
            tool_call_id: None,
            is_archived: 0,
            tokens_estimate: 1,
            created_at: created_at.to_string(),
        }
    }

    fn ids(db: &TestDb, limit: i64) -> Vec<String> {
        db.dao
            .get_active_messages(&db.session_id, limit)
            .unwrap()
            .into_iter()
            .map(|m| m.id)
            .collect()
    }

    #[test]
    fn sessions_can_be_created_for_customers_not_in_the_local_patients_table() {
        let db = create_dao();

        let session = db.dao.get_or_create_session("123456", "测试").unwrap();
        let again = db.dao.get_or_create_session("123456", "另一个标题").unwrap();

        assert_eq!(session.id, again.id);
        assert_eq!(again.title, "测试");
        assert!(!session.created_at.is_empty());
    }

    #[test]
    fn saved_messages_keep_the_timestamp_given_by_the_frontend() {
        let db = create_dao();
        let sid = db.session_id.as_str();

        db.dao.save_message(&message(sid, "m-1", "2026-11-25T08:00:00.123Z")).unwrap();
        db.dao.save_message(&message(sid, "m-2", "")).unwrap();

        let stored = db.dao.get_all_messages(sid, 1, 10).unwrap();
        assert_eq!(stored[0].created_at, "2026-11-25T08:00:00.123Z");
        // 没给时间的消息补上当前时间，格式同样是 ISO
        assert!(stored[1].created_at.ends_with('Z'), "{}", stored[1].created_at);
    }

    #[test]
    fn active_messages_are_the_most_recent_ones_in_order() {
        let db = create_dao();
        let sid = db.session_id.as_str();
        for i in 0..6 {
            let minute = format!("2026-11-25T08:0{i}:00.000Z");
            db.dao.save_message(&message(sid, &format!("m-{i}"), &minute)).unwrap();
        }

        // 取最近 3 条，按时间正序返回
        assert_eq!(ids(&db, 3), vec!["m-3", "m-4", "m-5"]);

        // 归档使用前端给的 ISO 时间比较：m-3 及更早的被归档
        db.dao
            .update_rolling_summary(sid, "摘要", Some("2026-11-25T08:03:00.000Z"))
            .unwrap();
        assert_eq!(ids(&db, 60), vec!["m-4", "m-5"]);
        // 全部历史（含归档）仍然完整、有序
        let all = db.dao.get_all_messages(sid, 1, 10).unwrap();
        assert_eq!(all.len(), 6);
        assert_eq!(all[0].id, "m-0");
        assert_eq!(all[5].id, "m-5");
        // 摘要保存在会话上
        let session = db.dao.get_or_create_session("123456", "测试").unwrap();
        assert_eq!(session.rolling_summary.as_deref(), Some("摘要"));
    }

    #[test]
    fn messages_saved_at_the_same_time_keep_their_insertion_order() {
        let db = create_dao();
        let sid = db.session_id.as_str();
        for i in 0..4 {
            db.dao.save_message(&message(sid, &format!("m-{i}"), "2026-11-25T08:00:00.000Z")).unwrap();
        }

        assert_eq!(ids(&db, 10), vec!["m-0", "m-1", "m-2", "m-3"]);
        assert_eq!(ids(&db, 2), vec!["m-2", "m-3"]);
    }

    #[test]
    fn report_ocr_attachments_support_partial_failure_retry_and_overwrite_interpretation() {
        let db = create_dao();
        let urls = vec![
            "https://example.com/p1.jpg".to_string(),
            "https://example.com/p2.jpg".to_string(),
        ];

        let init = db.dao.reconcile_report_attachments("rep-100", "pat-1", &urls).unwrap();
        assert_eq!(init.attachments.len(), 2);
        assert_eq!(init.record.as_ref().unwrap().ocr_status, "pending");

        // 第 1 个附件识别成功，第 2 个附件失败
        db.dao
            .upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                attachment_index: 0,
                file_url: urls[0].clone(),
                file_name: Some("p1.jpg".to_string()),
                status: "completed".to_string(),
                ocr_text: Some("空腹血糖 6.8 mmol/L".to_string()),
                page_count: 1,
                error_message: None,
            })
            .unwrap();
        db.dao
            .upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                attachment_index: 1,
                file_url: urls[1].clone(),
                file_name: Some("p2.jpg".to_string()),
                status: "failed".to_string(),
                ocr_text: None,
                page_count: 0,
                error_message: Some("网络超时".to_string()),
            })
            .unwrap();

        let partial = db.dao.get_report_ai_detail("rep-100").unwrap();
        let partial_rec = partial.record.unwrap();
        assert_eq!(partial_rec.ocr_status, "partial");
        assert!(partial_rec.ocr_combined_text.unwrap().contains("空腹血糖 6.8 mmol/L"));
        assert_eq!(partial.attachments[1].status, "failed");

        // 重试第 2 个附件成功后，状态变为 completed 且按顺序拼接
        db.dao
            .upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                attachment_index: 1,
                file_url: urls[1].clone(),
                file_name: Some("p2.jpg".to_string()),
                status: "completed".to_string(),
                ocr_text: Some("甘油三酯 2.4 mmol/L".to_string()),
                page_count: 1,
                error_message: None,
            })
            .unwrap();

        let done = db.dao.get_report_ai_detail("rep-100").unwrap();
        let done_rec = done.record.unwrap();
        assert_eq!(done_rec.ocr_status, "completed");
        let combined = done_rec.ocr_combined_text.unwrap();
        assert!(combined.find("空腹血糖").unwrap() < combined.find("甘油三酯").unwrap());

        // 保存并覆盖解读文本，不影响已有 OCR 识别结果
        db.dao
            .upsert_report_ai_record(&SaveReportAiRecordInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                report_name: Some("年度体检".to_string()),
                report_time: Some("2026-11-20".to_string()),
                medical_org: Some("仁爱体检".to_string()),
                ocr_combined_text: None,
                ocr_status: None,
                ocr_updated_at: None,
                custom_prompt: Some("重点看血糖血脂".to_string()),
                interpretation_text: Some("初版解读".to_string()),
                reasoning_content: Some("思考过程".to_string()),
                interpretation_model: Some("deepseek-flash".to_string()),
                interpretation_updated_at: Some("2026-11-30T08:00:00Z".to_string()),
            })
            .unwrap();
        let overwritten = db.dao
            .upsert_report_ai_record(&SaveReportAiRecordInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                report_name: None,
                report_time: None,
                medical_org: None,
                ocr_combined_text: None,
                ocr_status: None,
                ocr_updated_at: None,
                custom_prompt: None,
                interpretation_text: Some("医生修改后的解读".to_string()),
                reasoning_content: None,
                interpretation_model: None,
                interpretation_updated_at: Some("2026-11-30T08:05:00Z".to_string()),
            })
            .unwrap();

        assert_eq!(overwritten.interpretation_text.as_deref(), Some("医生修改后的解读"));
        assert!(overwritten.ocr_combined_text.unwrap().contains("甘油三酯 2.4 mmol/L"));
        assert_eq!(db.dao.list_report_ai_summaries("pat-1").unwrap().len(), 1);

        // 医生在对照窗手动校对第 1 个已完成附件后，应覆盖该附件正文并自动重拼 ocr_combined_text
        db.dao
            .upsert_report_ocr_attachment(&SaveReportOcrAttachmentInput {
                report_id: "rep-100".to_string(),
                patient_id: "pat-1".to_string(),
                attachment_index: 0,
                file_url: urls[0].clone(),
                file_name: Some("p1.jpg".to_string()),
                status: "completed".to_string(),
                ocr_text: Some("空腹血糖 5.8 mmol/L（已人工核对）".to_string()),
                page_count: 1,
                error_message: None,
            })
            .unwrap();

        let edited_detail = db.dao.get_report_ai_detail("rep-100").unwrap();
        assert_eq!(
            edited_detail.attachments[0].ocr_text.as_deref(),
            Some("空腹血糖 5.8 mmol/L（已人工核对）")
        );
        let edited_rec = edited_detail.record.unwrap();
        let rebuilt = edited_rec.ocr_combined_text.unwrap();
        assert!(rebuilt.contains("空腹血糖 5.8 mmol/L（已人工核对）"));
        assert!(rebuilt.contains("甘油三酯 2.4 mmol/L"));
        assert_eq!(edited_rec.interpretation_text.as_deref(), Some("医生修改后的解读"));
    }

    #[test]
    fn multi_report_interpretations_overwrite_same_set_regardless_of_order_and_keep_distinct_sets() {
        let db = create_dao();

        // 少于 2 份报告应拒绝保存
        assert!(db
            .dao
            .upsert_multi_report_interpretation(&SaveReportMultiInterpretationInput {
                patient_id: "pat-1".to_string(),
                report_ids: vec!["rep-1".to_string()],
                reports_snapshot_json: None,
                title: None,
                custom_prompt: None,
                interpretation_text: Some("无效".to_string()),
                reasoning_content: None,
                interpretation_model: None,
                interpretation_updated_at: None,
                comparison_json: None,
                comparison_reasoning: None,
                comparison_model: None,
                comparison_updated_at: None,
            })
            .is_err());

        // 首次保存组合 [rep-2, rep-1]
        let first = db
            .dao
            .upsert_multi_report_interpretation(&SaveReportMultiInterpretationInput {
                patient_id: "pat-1".to_string(),
                report_ids: vec!["rep-2".to_string(), "rep-1".to_string()],
                reports_snapshot_json: Some("[{\"reportId\":\"rep-2\"},{\"reportId\":\"rep-1\"}]".to_string()),
                title: Some("2025 + 2026 联合解读".to_string()),
                custom_prompt: Some("重点对比血脂".to_string()),
                interpretation_text: Some("第一版联合解读".to_string()),
                reasoning_content: Some("推理 1".to_string()),
                interpretation_model: Some("deepseek-flash".to_string()),
                interpretation_updated_at: Some("2026-12-07T01:00:00Z".to_string()),
                comparison_json: None,
                comparison_reasoning: None,
                comparison_model: None,
                comparison_updated_at: None,
            })
            .unwrap();
        assert_eq!(first.report_set_key, "[\"rep-1\",\"rep-2\"]");

        // 交换顺序 [rep-1, rep-2] 再次保存，应命中同一组合并覆盖原记录
        let overwritten = db
            .dao
            .upsert_multi_report_interpretation(&SaveReportMultiInterpretationInput {
                patient_id: "pat-1".to_string(),
                report_ids: vec!["rep-1".to_string(), "rep-2".to_string()],
                reports_snapshot_json: None,
                title: None,
                custom_prompt: None,
                interpretation_text: Some("医生修改后的联合解读".to_string()),
                reasoning_content: None,
                interpretation_model: None,
                interpretation_updated_at: Some("2026-12-07T02:00:00Z".to_string()),
                comparison_json: None,
                comparison_reasoning: None,
                comparison_model: None,
                comparison_updated_at: None,
            })
            .unwrap();
        assert_eq!(overwritten.id, first.id);
        assert_eq!(
            overwritten.interpretation_text.as_deref(),
            Some("医生修改后的联合解读")
        );
        assert_eq!(overwritten.custom_prompt.as_deref(), Some("重点对比血脂"));

        // 独立保存该组合的医生指标对比表缓存，不应覆盖已有微信解读
        let with_comparison = db
            .dao
            .upsert_multi_report_interpretation(&SaveReportMultiInterpretationInput {
                patient_id: "pat-1".to_string(),
                report_ids: vec!["rep-2".to_string(), "rep-1".to_string()],
                reports_snapshot_json: None,
                title: None,
                custom_prompt: None,
                interpretation_text: None,
                reasoning_content: None,
                interpretation_model: None,
                interpretation_updated_at: None,
                comparison_json: Some("{\"summary\":\"血脂升高\"}".to_string()),
                comparison_reasoning: Some("对比推理".to_string()),
                comparison_model: Some("deepseek-flash".to_string()),
                comparison_updated_at: Some("2026-12-07T02:30:00Z".to_string()),
            })
            .unwrap();
        assert_eq!(with_comparison.id, first.id);
        assert_eq!(
            with_comparison.interpretation_text.as_deref(),
            Some("医生修改后的联合解读")
        );
        assert_eq!(
            with_comparison.comparison_json.as_deref(),
            Some("{\"summary\":\"血脂升高\"}")
        );

        // 保存另一组合 [rep-1, rep-3]，应作为独立记录并存
        let second = db
            .dao
            .upsert_multi_report_interpretation(&SaveReportMultiInterpretationInput {
                patient_id: "pat-1".to_string(),
                report_ids: vec!["rep-1".to_string(), "rep-3".to_string()],
                reports_snapshot_json: None,
                title: Some("2025 + 专项联合解读".to_string()),
                custom_prompt: None,
                interpretation_text: Some("另一组合解读".to_string()),
                reasoning_content: None,
                interpretation_model: Some("deepseek-flash".to_string()),
                interpretation_updated_at: Some("2026-12-07T03:00:00Z".to_string()),
                comparison_json: None,
                comparison_reasoning: None,
                comparison_model: None,
                comparison_updated_at: None,
            })
            .unwrap();
        assert_ne!(second.id, first.id);

        let listed = db.dao.list_multi_report_interpretations("pat-1").unwrap();
        assert_eq!(listed.len(), 2);

        // 删除其中一条记录
        db.dao.delete_multi_report_interpretation(&first.id).unwrap();
        let after_delete = db.dao.list_multi_report_interpretations("pat-1").unwrap();
        assert_eq!(after_delete.len(), 1);
        assert_eq!(after_delete[0].id, second.id);
    }
}

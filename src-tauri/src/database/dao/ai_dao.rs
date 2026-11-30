// AI 专属数据访问层 (AiDao)
use crate::database::connection::{get_database, try_get_database, DbConnection};
use crate::models::{AiSession, AiMessage, AiIdempotencyRecord, AiToolAuditRecord};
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
             VALUES (?1, ?2, ?3, 'deepseek-4.1-flash', NULL, NULL)",
            params![session_id, patient_id, default_title],
        )?;

        let new_session = AiSession {
            id: session_id,
            patient_id: patient_id.to_string(),
            title: default_title.to_string(),
            model: "deepseek-4.1-flash".to_string(),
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
}

// 数据库迁移管理

use rusqlite::{Connection, Result};
use std::collections::HashMap;

pub struct Migration {
    pub version: i32,
    pub description: String,
    pub up_sql: String,
    pub down_sql: String,
    /// 迁移期间临时关闭外键检查。重建被其他表外键引用的表时需要，
    /// 否则删除旧表会触发 ON DELETE CASCADE。迁移结束后恢复原来的设置。
    pub disable_foreign_keys: bool,
}

pub struct MigrationManager {
    migrations: HashMap<i32, Migration>,
}

impl MigrationManager {
    pub fn new() -> Self {
        let mut migrations = HashMap::new();

        // 初始化迁移
        migrations.insert(1, Migration {
            version: 1,
            description: "Initial database schema".to_string(),
            up_sql: include_str!("../../migrations/001_initial_schema.sql").to_string(),
            down_sql: "DROP TABLE IF EXISTS file_cache; DROP TABLE IF EXISTS medical_records; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS consultations; DROP TABLE IF EXISTS patients; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS schema_migrations;".to_string(),
            disable_foreign_keys: false,
        });

        // AI Person Agent 迁移
        migrations.insert(2, Migration {
            version: 2,
            description: "AI Person Agent schema".to_string(),
            up_sql: include_str!("../../migrations/002_ai_agent_schema.sql").to_string(),
            down_sql: "DROP TABLE IF EXISTS app_settings; DROP TABLE IF EXISTS ai_tool_audit_records; DROP TABLE IF EXISTS ai_idempotency_records; DROP TABLE IF EXISTS ai_messages; DROP TABLE IF EXISTS ai_sessions;".to_string(),
            disable_foreign_keys: false,
        });

        // 客户随访便签迁移（便签文本 + 照片元数据）
        migrations.insert(3, Migration {
            version: 3,
            description: "Customer memo schema".to_string(),
            up_sql: include_str!("../../migrations/003_customer_memo.sql").to_string(),
            down_sql: "DROP TABLE IF EXISTS customer_memo_images; DROP TABLE IF EXISTS customer_memos;".to_string(),
            disable_foreign_keys: false,
        });

        // AI 会话表去掉指向本地 patients 表的外键（否则任何客户都无法创建会话）
        migrations.insert(4, Migration {
            version: 4,
            description: "Drop patients foreign key on ai_sessions".to_string(),
            up_sql: include_str!("../../migrations/004_ai_sessions_without_patients_fk.sql").to_string(),
            down_sql: String::new(), // 重建回带外键的旧表会让现有会话无法保存，不提供回滚
            disable_foreign_keys: true,
        });

        // 清理早期写入工具审计表和幂等表的客户信息
        migrations.insert(5, Migration {
            version: 5,
            description: "Scrub customer data from AI logs".to_string(),
            up_sql: include_str!("../../migrations/005_scrub_ai_logs_pii.sql").to_string(),
            down_sql: String::new(), // 原始数据是客户信息，不应恢复
            disable_foreign_keys: false,
        });

        // 体检报告 AI OCR 识别与解读存储，并迁移旧模型标识为 deepseek-flash
        migrations.insert(6, Migration {
            version: 6,
            description: "Medical report AI OCR and interpretation storage".to_string(),
            up_sql: include_str!("../../migrations/006_medical_report_ai.sql").to_string(),
            down_sql: "DROP TABLE IF EXISTS report_ocr_attachments; DROP TABLE IF EXISTS report_ai_records;".to_string(),
            disable_foreign_keys: false,
        });

        // 同一客户多份体检报告联合 AI 解读存储
        migrations.insert(7, Migration {
            version: 7,
            description: "Multi-report joint AI interpretation storage".to_string(),
            up_sql: include_str!("../../migrations/007_multi_report_interpretation.sql").to_string(),
            down_sql: "DROP TABLE IF EXISTS report_multi_interpretations;".to_string(),
            disable_foreign_keys: false,
        });

        // 多份体检报告医生指标对比结构化缓存字段
        migrations.insert(8, Migration {
            version: 8,
            description: "Multi-report doctor indicator comparison cache columns".to_string(),
            up_sql: include_str!("../../migrations/008_multi_report_comparison.sql").to_string(),
            down_sql: String::new(),
            disable_foreign_keys: false,
        });

        Self { migrations }
    }

    pub fn run_migrations(&self, conn: &Connection) -> Result<(), Box<dyn std::error::Error>> {
        self.run_migrations_up_to(conn, i32::MAX)
    }

    /// 执行所有版本号不超过 max_version 的待执行迁移
    fn run_migrations_up_to(&self, conn: &Connection, max_version: i32) -> Result<(), Box<dyn std::error::Error>> {
        // 创建迁移表
        self.create_migration_table(conn)?;

        // 获取当前版本
        let current_version = self.get_current_version(conn)?;

        // 运行待执行的迁移
        let mut versions: Vec<i32> = self.migrations.keys().cloned().collect();
        versions.sort();

        for version in versions {
            if version > current_version && version <= max_version {
                if let Some(migration) = self.migrations.get(&version) {
                    println!("Running migration {}: {}", version, migration.description);
                    self.run_migration(conn, migration)?;
                }
            }
        }

        Ok(())
    }

    fn create_migration_table(&self, conn: &Connection) -> Result<(), Box<dyn std::error::Error>> {
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                description TEXT NOT NULL,
                applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
            [],
        )?;
        Ok(())
    }

    fn get_current_version(&self, conn: &Connection) -> Result<i32, Box<dyn std::error::Error>> {
        let mut stmt = conn.prepare("SELECT MAX(version) FROM schema_migrations")?;
        let version: Option<i32> = stmt.query_row([], |row| row.get(0)).unwrap_or(None);
        Ok(version.unwrap_or(0))
    }

    fn run_migration(&self, conn: &Connection, migration: &Migration) -> Result<(), Box<dyn std::error::Error>> {
        // PRAGMA foreign_keys 在事务内不生效，所以必须在事务外切换，迁移结束后恢复原值
        let previous_foreign_keys = if migration.disable_foreign_keys {
            let previous = Self::foreign_keys_enabled(conn)?;
            conn.execute_batch("PRAGMA foreign_keys = OFF")?;
            Some(previous)
        } else {
            None
        };

        let result = self.run_migration_in_transaction(conn, migration);

        if let Some(previous) = previous_foreign_keys {
            let restore = if previous { "PRAGMA foreign_keys = ON" } else { "PRAGMA foreign_keys = OFF" };
            if let Err(e) = conn.execute_batch(restore) {
                if result.is_ok() {
                    return Err(format!("迁移 {} 已执行，但恢复外键检查设置失败: {}", migration.version, e).into());
                }
                eprintln!("Failed to restore foreign_keys setting after migration {}: {}", migration.version, e);
            }
        }

        result
    }

    fn foreign_keys_enabled(conn: &Connection) -> Result<bool, Box<dyn std::error::Error>> {
        let mut stmt = conn.prepare("PRAGMA foreign_keys")?;
        let enabled: i64 = stmt.query_row([], |row| row.get(0))?;
        Ok(enabled != 0)
    }

    fn run_migration_in_transaction(&self, conn: &Connection, migration: &Migration) -> Result<(), Box<dyn std::error::Error>> {
        // 开始事务
        let tx = conn.unchecked_transaction()?;

        // 执行迁移SQL
        tx.execute_batch(&migration.up_sql)?;

        // 记录迁移
        tx.execute(
            "INSERT INTO schema_migrations (version, description) VALUES (?1, ?2)",
            [&migration.version.to_string(), &migration.description],
        )?;

        // 提交事务
        tx.commit()?;

        println!("Migration {} completed successfully", migration.version);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    /// 与应用一致：打开外键检查
    fn open_db() -> (tempfile::TempDir, Connection) {
        let dir = tempdir().unwrap();
        let conn = Connection::open(dir.path().join("test.db")).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        (dir, conn)
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn ai_sessions_no_longer_requires_a_row_in_patients() {
        let (_dir, conn) = open_db();
        MigrationManager::new().run_migrations(&conn).unwrap();

        // 客户不在本地 patients 表里，也能创建会话
        conn.execute(
            "INSERT INTO ai_sessions (id, patient_id, title) VALUES ('s1', '123456', '测试')",
            [],
        )
        .unwrap();

        // 会话表上已经没有外键，其他约束还在
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM pragma_foreign_key_list('ai_sessions')"), 0);
        assert!(
            conn.execute(
                "INSERT INTO ai_sessions (id, patient_id, title) VALUES ('s2', '123456', '重复')",
                []
            )
            .is_err(),
            "每个客户仍然只能有一个会话"
        );

        // 迁移结束后外键检查是打开的，消息表对会话的约束仍然生效
        assert!(MigrationManager::foreign_keys_enabled(&conn).unwrap());
        let err = conn
            .execute(
                "INSERT INTO ai_messages (id, session_id, role) VALUES ('m0', 'missing', 'user')",
                [],
            )
            .unwrap_err();
        assert!(err.to_string().contains("FOREIGN KEY"), "{err}");
    }

    #[test]
    fn rebuilding_ai_sessions_keeps_sessions_and_messages() {
        let (_dir, conn) = open_db();
        let manager = MigrationManager::new();
        manager.run_migrations_up_to(&conn, 3).unwrap();

        // 迁移 4 之前的旧结构：会话必须对应本地 patients 表里的记录
        conn.execute("INSERT INTO patients (id, name) VALUES ('p-1', '测试客户')", []).unwrap();
        conn.execute(
            "INSERT INTO ai_sessions (id, patient_id, title, rolling_summary) VALUES ('s-1', 'p-1', '标题', '摘要')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO ai_messages (id, session_id, role, content) VALUES ('m-1', 's-1', 'user', '问题')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO ai_messages (id, session_id, role, content) VALUES ('m-2', 's-1', 'assistant', '回答')",
            [],
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM pragma_foreign_key_list('ai_sessions')"), 1);

        // 只会执行第 4 个迁移
        manager.run_migrations(&conn).unwrap();

        let (id, patient_id, title, summary): (String, String, String, Option<String>) = conn
            .query_row(
                "SELECT id, patient_id, title, rolling_summary FROM ai_sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!((id.as_str(), patient_id.as_str(), title.as_str(), summary.as_deref()), ("s-1", "p-1", "标题", Some("摘要")));
        // 重建没有把消息级联删除
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM ai_messages WHERE session_id = 's-1'"), 2);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM pragma_foreign_key_list('ai_sessions')"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM pragma_foreign_key_check"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM schema_migrations WHERE version = 4"), 1);

        // 删除会话仍然会级联删除它的消息
        conn.execute("DELETE FROM ai_sessions WHERE id = 's-1'", []).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM ai_messages"), 0);

        // 重复执行不会出错，也不会再次迁移
        manager.run_migrations(&conn).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM schema_migrations WHERE version = 4"), 1);
    }

    #[test]
    fn foreign_keys_setting_is_restored_after_migration() {
        let (_dir, conn) = open_db();
        MigrationManager::new().run_migrations(&conn).unwrap();
        assert!(MigrationManager::foreign_keys_enabled(&conn).unwrap());

        // 迁移前外键检查是关闭的，迁移后也保持关闭
        let (_dir2, conn2) = open_db();
        conn2.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
        MigrationManager::new().run_migrations(&conn2).unwrap();
        assert!(!MigrationManager::foreign_keys_enabled(&conn2).unwrap());
    }

    #[test]
    fn scrubbing_ai_logs_removes_customer_data_but_keeps_the_rows() {
        let (_dir, conn) = open_db();
        let manager = MigrationManager::new();
        manager.run_migrations_up_to(&conn, 4).unwrap();

        conn.execute(
            "INSERT INTO ai_tool_audit_records (id, session_id, tool_name, security_level, parameters, user_action) VALUES ('a1', 's1', 'get_patient_profile', 'L1', '{\"patientInfo\":{\"name\":\"张三\",\"phone\":\"13800000000\"}}', 'auto_allowed')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO ai_idempotency_records (idempotency_key, action_type, session_id, request_hash, status) VALUES ('k1', 'chat_stream', 's1', '张三 13800000000 的报告怎么样', 'completed')",
            [],
        ).unwrap();

        manager.run_migrations(&conn).unwrap();

        let parameters: Option<String> = conn
            .query_row("SELECT parameters FROM ai_tool_audit_records WHERE id = 'a1'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(parameters, None);
        let request_hash: String = conn
            .query_row("SELECT request_hash FROM ai_idempotency_records WHERE idempotency_key = 'k1'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(request_hash, "");
        // 审计记录本身保留（工具名、医生的操作），对话记录不受影响
        let audits: i64 = count(&conn, "SELECT COUNT(*) FROM ai_tool_audit_records");
        assert_eq!(audits, 1);
    }

    #[test]
    fn migration_6_creates_report_tables_and_upgrades_legacy_model_names() {
        let (_dir, conn) = open_db();
        let manager = MigrationManager::new();
        manager.run_migrations_up_to(&conn, 5).unwrap();

        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('deepseek_model', 'deepseek-chat')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO ai_sessions (id, patient_id, title, model) VALUES ('s-old', 'p-old', '测试', 'deepseek-reasoner')",
            [],
        )
        .unwrap();

        manager.run_migrations(&conn).unwrap();

        let configured_model: String = conn
            .query_row("SELECT value FROM app_settings WHERE key = 'deepseek_model'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(configured_model, "deepseek-flash");

        let session_model: String = conn
            .query_row("SELECT model FROM ai_sessions WHERE id = 's-old'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(session_model, "deepseek-flash");

        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'report_ai_records'"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'report_ocr_attachments'"), 1);
    }

    #[test]
    fn migration_7_creates_multi_report_interpretation_table() {
        let (_dir, conn) = open_db();
        let manager = MigrationManager::new();
        manager.run_migrations_up_to(&conn, 6).unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'report_multi_interpretations'"
            ),
            0
        );

        manager.run_migrations(&conn).unwrap();

        assert_eq!(
            count(
                &conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'report_multi_interpretations'"
            ),
            1
        );
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM schema_migrations WHERE version = 7"), 1);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM schema_migrations WHERE version = 8"), 1);
    }

    #[test]
    fn migration_8_adds_comparison_columns_to_multi_report_interpretations() {
        let (_dir, conn) = open_db();
        let manager = MigrationManager::new();
        manager.run_migrations_up_to(&conn, 7).unwrap();

        let has_col_before: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('report_multi_interpretations') WHERE name = 'comparison_json'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(has_col_before, 0);

        manager.run_migrations(&conn).unwrap();

        let added_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('report_multi_interpretations') WHERE name IN ('comparison_json', 'comparison_reasoning', 'comparison_model', 'comparison_updated_at')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(added_cols, 4);
    }
}
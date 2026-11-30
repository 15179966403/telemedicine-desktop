-- AI 会话表去掉指向本地 patients 表的外键
-- 版本: 4
-- 描述: 客户数据来自后台，本地 patients 表一直没用过（是空的）。原先的外键导致任何客户都无法创建 AI 会话，
--       对话记录被迫降级到 localStorage。
--       SQLite 不支持直接删除外键约束，只能重建表。重建期间必须临时关闭外键检查：
--       否则 DROP TABLE 会触发 ai_messages 的 ON DELETE CASCADE，把对话消息一起删掉。
--       外键检查的切换由迁移管理器在事务外完成（见 migrations.rs 的 disable_foreign_keys）。

-- 1. 按原结构新建会话表（列、默认值、UNIQUE 约束都不变，只去掉外键）
CREATE TABLE ai_sessions_rebuild (
    id TEXT PRIMARY KEY,
    patient_id TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'deepseek-4.1-flash',
    rolling_summary TEXT,
    system_prompt TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. 搬迁已有数据
INSERT INTO ai_sessions_rebuild (id, patient_id, title, model, rolling_summary, system_prompt, created_at, updated_at)
SELECT id, patient_id, title, model, rolling_summary, system_prompt, created_at, updated_at
FROM ai_sessions;

-- 3. 用新表替换旧表；ai_messages 里的外键引用的是表名，替换后自动指向新表
DROP TABLE ai_sessions;

ALTER TABLE ai_sessions_rebuild RENAME TO ai_sessions;

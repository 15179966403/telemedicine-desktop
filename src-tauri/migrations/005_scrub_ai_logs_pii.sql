-- 清理早期写入日志表的客户信息
-- 版本: 5
-- 描述: 早期把工具的完整调用参数写进了工具审计表，其中带有客户姓名、手机号、健康标签等；
--       幂等表的 request_hash 列存的其实是医生输入的原话，也可能带有客户信息。
--       现在审计只记工具名和医生的操作（见 commands/ai.rs 与 toolSandbox.ts），
--       这里把两处已经写入的内容清空。对话记录（ai_messages）是产品本身的数据，不在清理范围内。

UPDATE ai_tool_audit_records SET parameters = NULL WHERE parameters IS NOT NULL;

UPDATE ai_idempotency_records SET request_hash = '' WHERE request_hash IS NOT NULL AND request_hash <> '';

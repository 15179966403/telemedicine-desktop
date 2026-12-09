-- 多份体检报告医生指标对比结构化结果独立缓存字段
-- 版本: 8
-- 描述: 为 report_multi_interpretations 表补充医生指标对比（JSON）、推理过程、模型与更新时间字段，
--       与微信客户版联合解读按同一 (patient_id, report_set_key) 独立触发、独立缓存、互不覆盖。

ALTER TABLE report_multi_interpretations ADD COLUMN comparison_json TEXT;
ALTER TABLE report_multi_interpretations ADD COLUMN comparison_reasoning TEXT;
ALTER TABLE report_multi_interpretations ADD COLUMN comparison_model TEXT;
ALTER TABLE report_multi_interpretations ADD COLUMN comparison_updated_at TEXT;

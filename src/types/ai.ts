// AI 智能体类型定义

export interface AiSession {
  id: string
  patient_id: string
  title: string
  model: string
  rolling_summary?: string | null
  system_prompt?: string | null
  created_at: string
  updated_at: string
}

export interface AiMessage {
  id: string
  session_id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: string | null
  tool_call_id?: string | null
  is_archived: number
  tokens_estimate: number
  created_at: string
}

export interface StreamChunkPayload {
  request_id: string
  delta_content?: string | null
  delta_reasoning?: string | null
  tool_calls?: any | null
  done: boolean
  error?: string | null
}

export type SecurityLevel = 'L1' | 'L2' | 'L3'

export interface ToolDefinition {
  name: string
  description: string
  securityLevel: SecurityLevel
  parameters: {
    type: 'object'
    properties: Record<string, any>
    required?: string[]
  }
}

export interface ToolCallItem {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface PendingToolConfirmation {
  confirmationId: string
  sessionId: string
  toolCallId: string
  toolName: string
  securityLevel: SecurityLevel
  parameters: Record<string, any>
  title: string
  description: string
  /** 这次操作将作用于哪位客户，显示在确认卡片上供医生核对 */
  customerName?: string
  diffPreview?: {
    before?: string
    after?: string
  }
  resolve: (allowed: boolean) => void
}

export interface AiIdempotencyRecord {
  idempotency_key: string
  action_type: string
  session_id?: string | null
  request_hash: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  result_payload?: string | null
  error_message?: string | null
  created_at: string
  updated_at: string
}

export interface AiToolAuditRecord {
  id: string
  session_id: string
  tool_name: string
  security_level: SecurityLevel
  parameters?: string | null
  user_action?: 'auto_allowed' | 'confirmed' | 'rejected' | null
  execution_result?: string | null
  created_at: string
}

export interface AIConfigDto {
  apiKey?: string
  baseUrl?: string
  model?: string
}

export interface AIConfigStatusDto {
  has_configured: boolean
  base_url: string
  model: string
  /** API Key 在本机的保护方式。读不到配置时没有这个字段。 */
  key_protection?: 'windows_dpapi' | 'obfuscated' | 'browser_storage'
}

export type ReportOcrStatus = 'pending' | 'partial' | 'completed' | 'failed'
export type AttachmentOcrStatus = 'pending' | 'completed' | 'failed'

export interface ReportAiRecord {
  report_id: string
  patient_id: string
  report_name?: string | null
  report_time?: string | null
  medical_org?: string | null
  ocr_combined_text?: string | null
  ocr_status: ReportOcrStatus
  ocr_updated_at?: string | null
  custom_prompt?: string | null
  interpretation_text?: string | null
  reasoning_content?: string | null
  interpretation_model?: string | null
  interpretation_updated_at?: string | null
  created_at: string
  updated_at: string
}

export interface ReportOcrAttachment {
  id: string
  report_id: string
  patient_id: string
  attachment_index: number
  file_url: string
  file_name?: string | null
  status: AttachmentOcrStatus
  ocr_text?: string | null
  page_count: number
  error_message?: string | null
  updated_at: string
}

export interface ReportAiDetail {
  record: ReportAiRecord | null
  attachments: ReportOcrAttachment[]
}

export interface SaveReportOcrAttachmentInput {
  report_id: string
  patient_id: string
  attachment_index: number
  file_url: string
  file_name?: string | null
  status: AttachmentOcrStatus
  ocr_text?: string | null
  page_count: number
  error_message?: string | null
}

export interface SaveReportAiRecordInput {
  report_id: string
  patient_id: string
  report_name?: string | null
  report_time?: string | null
  medical_org?: string | null
  ocr_combined_text?: string | null
  ocr_status?: ReportOcrStatus | null
  ocr_updated_at?: string | null
  custom_prompt?: string | null
  interpretation_text?: string | null
  reasoning_content?: string | null
  interpretation_model?: string | null
  interpretation_updated_at?: string | null
}

export interface MultiReportSnapshotItem {
  report_id: string
  report_name?: string | null
  report_time?: string | null
  medical_org?: string | null
}

export interface ReportMultiInterpretation {
  id: string
  patient_id: string
  report_ids_json: string
  report_set_key: string
  reports_snapshot_json?: string | null
  title?: string | null
  custom_prompt?: string | null
  interpretation_text?: string | null
  reasoning_content?: string | null
  interpretation_model?: string | null
  interpretation_updated_at?: string | null
  comparison_json?: string | null
  comparison_reasoning?: string | null
  comparison_model?: string | null
  comparison_updated_at?: string | null
  created_at: string
  updated_at: string
}

export interface SaveReportMultiInterpretationInput {
  patient_id: string
  report_ids: string[]
  reports_snapshot_json?: string | null
  title?: string | null
  custom_prompt?: string | null
  interpretation_text?: string | null
  reasoning_content?: string | null
  interpretation_model?: string | null
  interpretation_updated_at?: string | null
  comparison_json?: string | null
  comparison_reasoning?: string | null
  comparison_model?: string | null
  comparison_updated_at?: string | null
}

export type ComparisonTrend =
  | 'worsened'
  | 'new_abnormal'
  | 'fluctuating'
  | 'improved'
  | 'abnormal_only'
  | 'stable'
  | 'check_needed'

export type ComparisonMode = 'longitudinal' | 'complementary' | 'mixed'

export interface ComparisonReportColumn {
  key: string
  reportId?: string
  label: string
  subLabel?: string
}

export interface IndicatorComparisonRow {
  category: string
  indicator: string
  unit?: string
  referenceRange?: string
  values: Record<string, string>
  trend: ComparisonTrend
  trendLabel: string
  isAbnormal: boolean
  note?: string
}

export interface FindingComparisonRow {
  category: string
  item: string
  findings: Record<string, string>
  trend: ComparisonTrend
  trendLabel: string
  note?: string
}

export interface MultiReportComparisonResult {
  summary: string
  comparisonMode: ComparisonMode
  columns: ComparisonReportColumn[]
  indicatorRows: IndicatorComparisonRow[]
  stableIndicatorRows: IndicatorComparisonRow[]
  findingRows: FindingComparisonRow[]
  dataWarnings: string[]
}

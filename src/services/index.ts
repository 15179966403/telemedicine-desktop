export { AuthService } from './authService'
export { PatientService, patientService } from './patientService'
export {
  AIService,
  aiService,
  DEFAULT_MODEL,
  DEFAULT_BASE_URL,
  normalizeModelName,
} from './ai/aiService'
export {
  buildCombinedOcrText,
  buildReportInterpretationMessages,
} from './ai/reportInterpretation'
export { ToolSandbox, toolSandbox } from './ai/toolSandbox'
export { IdempotencyService, idempotencyService } from './ai/idempotencyService'
export { ContextCompressor, contextCompressor } from './ai/contextCompressor'
export { DictService } from './dictService'
export type { DictItem } from './dictService'
export { ReportFileService, reportFileService } from './reportFileService'
export type {
  ReportStorageConfig,
  SingleReportFileInfo,
  ReportStatusResult,
  CheckReportStatusParams,
  DownloadReportFileParams,
  DownloadReportBatchParams,
  DownloadResult,
  SchemeStatusParams,
  SchemeStatusResult,
  DownloadSchemeParams,
} from './reportFileService'
export { CustomerMemoService, customerMemoService } from './customerMemoService'
export type {
  AddImageMeta,
  AddImagesFailure,
  AddImagesResult,
} from './customerMemoService'

// 服务层导出
export { AuthService } from './authService'
export { PatientService, patientService } from './patientService'
export { MessageService } from './messageService'
export { FileService } from './fileService'
export { WindowService } from './windowService'

// 问诊服务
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

// WebSocket 实时通信服务
export { WebSocketService, webSocketService } from './webSocketService'
export type { WebSocketConfig } from './webSocketService'

// 文件管理服务
export { FileStorageService } from './fileStorageService'
export { FileValidationService } from './fileValidationService'
export { FileCacheService } from './fileCacheService'

// 窗口间通信服务
export * from './windowCommunication'

// 窗口状态持久化服务
export * from './windowPersistence'

// 窗口资源管理服务
export * from './windowResourceManager'

// 离线功能服务
export { OfflineService, offlineService } from './offlineService'
export type {
  OfflineDataItem,
  SyncConflict,
  OfflineConfig,
} from './offlineService'

// 网络状态检测服务
export {
  NetworkStatusService,
  networkStatusService,
} from './networkStatusService'
export type {
  NetworkStatus,
  NetworkInfo,
  NetworkStatusCallback,
} from './networkStatusService'

// 字典服务
export { DictService } from './dictService'
export type { DictItem } from './dictService'

// 体检报告与健管方案本地文件资产管理服务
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

// 离线消息队列服务
export { OfflineMessageQueue, offlineMessageQueue } from './offlineMessageQueue'
export type {
  QueuedMessage,
  MessageSendResult,
  QueueStats,
} from './offlineMessageQueue'

// 客户随访便签服务（文本与照片都只保存在本机）
export { CustomerMemoService, customerMemoService } from './customerMemoService'
export type {
  AddImageMeta,
  AddImagesFailure,
  AddImagesResult,
} from './customerMemoService'

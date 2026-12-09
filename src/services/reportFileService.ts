import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isDesktopApp } from './desktopEnv'
import { API_BASE_URL, STORAGE_KEYS } from '@/utils/constants'
import { isLocalFileSystemPath, resolveRemoteFileUrl } from '@/utils/helpers'

export interface ReportStorageConfig {
  rootPath: string
  diskFreeBytes: number
  diskFreeGb: number
  isCustom: boolean
}

export interface SingleReportFileInfo {
  url: string
  fileName: string
  localPath: string
  exists: boolean
  fileSize: number
  isOutdated: boolean
  modifiedTime?: string
}

export interface ReportStatusResult {
  customerDir: string
  reportDir: string
  reportDirExists: boolean
  files: SingleReportFileInfo[]
  allDownloaded: boolean
  hasUpdates: boolean
}

export interface CheckReportStatusParams {
  customerName: string
  mobile: string
  customerId: string | number
  reportId: string | number
  reportDate?: string
  medicalOrg?: string
  fileUrls: string[]
  remoteUpdateTime?: string
}

export interface DownloadReportFileParams {
  customerName: string
  mobile: string
  customerId: string | number
  reportId: string | number
  reportDate?: string
  medicalOrg?: string
  fileUrl: string
  customFileName?: string
}

export interface DownloadReportBatchParams {
  customerName: string
  mobile: string
  customerId: string | number
  reportId: string | number
  reportDate?: string
  medicalOrg?: string
  fileUrls: string[]
}

export interface DownloadResult {
  success: boolean
  url: string
  localPath: string
  fileName: string
  fileSize: number
  error?: string
}

export interface CleanAllResult {
  cleanedItemsCount: number
  config: ReportStorageConfig
}

export interface SchemeStatusParams {
  customerName: string
  mobile: string
  customerId: string | number
  schemeId: string | number
  fileName: string
}

export interface SchemeStatusResult {
  customerDir: string
  schemeDir: string
  localPath: string
  exists: boolean
  fileSize: number
}

export interface DownloadSchemeParams {
  customerName: string
  mobile: string
  customerId: string | number
  schemeId: string | number
  fileUrl: string
  fileName: string
}

async function callTauri<T>(cmd: string, args?: Record<string, any>): Promise<T> {
  try {
    return args !== undefined ? await invoke<T>(cmd, args) : await invoke<T>(cmd)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}

export class ReportFileService {
  private static instance: ReportFileService

  static getInstance(): ReportFileService {
    if (!ReportFileService.instance) {
      ReportFileService.instance = new ReportFileService()
    }
    return ReportFileService.instance
  }

  getStorageConfig(): Promise<ReportStorageConfig> {
    return callTauri<ReportStorageConfig>('get_report_storage_dir')
  }

  setStorageConfig(newPath: string): Promise<ReportStorageConfig> {
    return callTauri<ReportStorageConfig>('set_report_storage_dir', { newPath })
  }

  selectFolderDialog(): Promise<string | null> {
    return callTauri<string | null>('select_report_folder_dialog')
  }

  checkReportStatus(params: CheckReportStatusParams): Promise<ReportStatusResult> {
    return callTauri<ReportStatusResult>('check_report_file_status', {
      params: {
        ...params,
        customerId: String(params.customerId),
        reportId: String(params.reportId),
      },
    })
  }

  downloadSingleFile(params: DownloadReportFileParams): Promise<DownloadResult> {
    return callTauri<DownloadResult>('download_single_report_file', {
      params: {
        ...params,
        customerId: String(params.customerId),
        reportId: String(params.reportId),
      },
    })
  }

  downloadBatchFiles(params: DownloadReportBatchParams): Promise<DownloadResult[]> {
    return callTauri<DownloadResult[]>('download_batch_report_files', {
      params: {
        ...params,
        customerId: String(params.customerId),
        reportId: String(params.reportId),
      },
    })
  }

  async openLocalFile(filePath: string): Promise<void> {
    await callTauri('open_report_local_file', { filePath })
  }

  async openLocalFolder(folderPath: string, selectFile?: string): Promise<void> {
    await callTauri('open_report_local_folder', { folderPath, selectFile })
  }

  cleanSingleReportFiles(params: CheckReportStatusParams): Promise<boolean> {
    return callTauri<boolean>('clean_single_report_files', {
      params: {
        ...params,
        customerId: String(params.customerId),
        reportId: String(params.reportId),
      },
    })
  }

  cleanCustomerReportFiles(
    customerName: string,
    mobile: string,
    customerId: string | number
  ): Promise<boolean> {
    return callTauri<boolean>('clean_customer_report_files', {
      customerName,
      mobile,
      customerId: String(customerId),
    })
  }

  cleanAllReportFiles(): Promise<CleanAllResult> {
    return callTauri<CleanAllResult>('clean_all_report_files')
  }

  checkSchemeStatus(params: SchemeStatusParams): Promise<SchemeStatusResult> {
    return callTauri<SchemeStatusResult>('check_scheme_file_status', {
      params: {
        ...params,
        customerId: String(params.customerId),
        schemeId: String(params.schemeId),
      },
    })
  }

  downloadSchemeFile(params: DownloadSchemeParams): Promise<DownloadResult> {
    return callTauri<DownloadResult>('download_scheme_file', {
      params: {
        ...params,
        customerId: String(params.customerId),
        schemeId: String(params.schemeId),
      },
    })
  }

  cleanSingleSchemeFile(params: SchemeStatusParams): Promise<boolean> {
    return callTauri<boolean>('clean_single_scheme_file', {
      params: {
        ...params,
        customerId: String(params.customerId),
        schemeId: String(params.schemeId),
      },
    })
  }

  private getStoredAuthToken(): string | undefined {
    try {
      const token =
        typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) : null
      return token?.trim() || undefined
    } catch {
      return undefined
    }
  }

  private shouldAttachAuthToken(resolvedUrl: string, apiBaseUrl: string): boolean {
    if (!/^https?:/i.test(resolvedUrl)) return false
    try {
      const target = new URL(resolvedUrl)
      if (/^https?:/i.test(apiBaseUrl)) {
        return target.origin === new URL(apiBaseUrl).origin
      }
      if (typeof window !== 'undefined' && /^https?:/i.test(window.location?.origin || '')) {
        return target.origin === window.location.origin
      }
    } catch {
      return false
    }
    return false
  }

  async getPdfFileBytes(fileUrlOrPath: string): Promise<Uint8Array> {
    const trimmedInput = (fileUrlOrPath || '').trim()
    if (!trimmedInput) throw new Error('文件地址为空')

    const authToken = this.getStoredAuthToken()
    if (isDesktopApp()) {
      const raw = await invoke<ArrayBuffer | Uint8Array | number[]>('get_pdf_file_bytes', {
        fileUrlOrPath: trimmedInput,
        authToken,
        apiBaseUrl: API_BASE_URL,
      })
      const bytes =
        raw instanceof ArrayBuffer
          ? new Uint8Array(raw)
          : raw instanceof Uint8Array
            ? raw
            : new Uint8Array(raw)
      if (bytes.length === 0) throw new Error('读取到的文件内容为空')
      return bytes
    }

    if (isLocalFileSystemPath(trimmedInput)) {
      throw new Error('浏览器预览环境无法直接读取本地磁盘路径，请在桌面客户端中打开')
    }

    const resolvedUrl = resolveRemoteFileUrl(trimmedInput, API_BASE_URL)
    const headers: Record<string, string> = {}
    if (authToken && this.shouldAttachAuthToken(resolvedUrl, API_BASE_URL)) {
      headers.Authorization = `Bearer ${authToken}`
    }

    const res = await fetch(resolvedUrl, { headers })
    if (!res.ok) {
      throw new Error(
        `获取文件失败 (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''})`
      )
    }

    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.length === 0) throw new Error('读取到的文件内容为空')
    return bytes
  }

  getReportFileBytes(fileUrlOrPath: string): Promise<Uint8Array> {
    return this.getPdfFileBytes(fileUrlOrPath)
  }

  async openExternalUrl(fileUrlOrPath: string): Promise<void> {
    const trimmedInput = (fileUrlOrPath || '').trim()
    if (!trimmedInput) throw new Error('文件地址为空')

    if (isLocalFileSystemPath(trimmedInput)) {
      await this.openLocalFile(trimmedInput)
      return
    }

    const resolvedUrl = resolveRemoteFileUrl(trimmedInput, API_BASE_URL)
    if (isDesktopApp()) {
      try {
        await openUrl(resolvedUrl)
        return
      } catch {
        // fallback to window.open
      }
    }
    if (typeof window !== 'undefined') {
      window.open(resolvedUrl, '_blank', 'noopener,noreferrer')
    }
  }
}

export const reportFileService = ReportFileService.getInstance()

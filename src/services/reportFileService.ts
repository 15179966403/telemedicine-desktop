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

export class ReportFileService {
  private static instance: ReportFileService

  static getInstance(): ReportFileService {
    if (!ReportFileService.instance) {
      ReportFileService.instance = new ReportFileService()
    }
    return ReportFileService.instance
  }

  /**
   * 1. 获取当前报告文件存储根目录及磁盘剩余空间
   */
  async getStorageConfig(): Promise<ReportStorageConfig> {
    try {
      return await invoke<ReportStorageConfig>('get_report_storage_dir')
    } catch (error) {
      console.error('get_report_storage_dir failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 2. 设置并保存新的报告文件存储根目录
   */
  async setStorageConfig(newPath: string): Promise<ReportStorageConfig> {
    try {
      return await invoke<ReportStorageConfig>('set_report_storage_dir', { newPath })
    } catch (error) {
      console.error('set_report_storage_dir failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 3. 调起系统原生文件夹选择对话框
   */
  async selectFolderDialog(): Promise<string | null> {
    try {
      return await invoke<string | null>('select_report_folder_dialog')
    } catch (error) {
      console.error('select_report_folder_dialog failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 4. 检查单份体检报告在本地的下载与更新状态
   */
  async checkReportStatus(params: CheckReportStatusParams): Promise<ReportStatusResult> {
    try {
      return await invoke<ReportStatusResult>('check_report_file_status', {
        params: {
          ...params,
          customerId: String(params.customerId),
          reportId: String(params.reportId),
        },
      })
    } catch (error) {
      console.error('check_report_file_status failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 5. 下载单个附件文件到本地规范目录
   */
  async downloadSingleFile(params: DownloadReportFileParams): Promise<DownloadResult> {
    try {
      return await invoke<DownloadResult>('download_single_report_file', {
        params: {
          ...params,
          customerId: String(params.customerId),
          reportId: String(params.reportId),
        },
      })
    } catch (error) {
      console.error('download_single_report_file failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 6. 批量下载某份报告下的全部附件
   */
  async downloadBatchFiles(params: DownloadReportBatchParams): Promise<DownloadResult[]> {
    try {
      return await invoke<DownloadResult[]>('download_batch_report_files', {
        params: {
          ...params,
          customerId: String(params.customerId),
          reportId: String(params.reportId),
        },
      })
    } catch (error) {
      console.error('download_batch_report_files failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 7. 使用 Windows 默认关联程序打开本地文件
   */
  async openLocalFile(filePath: string): Promise<void> {
    try {
      await invoke('open_report_local_file', { filePath })
    } catch (error) {
      console.error('open_report_local_file failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 8. 在 Windows 资源管理器中打开文件夹并选中文件
   */
  async openLocalFolder(folderPath: string, selectFile?: string): Promise<void> {
    try {
      await invoke('open_report_local_folder', {
        folderPath,
        selectFile,
      })
    } catch (error) {
      console.error('open_report_local_folder failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 9. 清理单份体检报告在本地磁盘的下载文件与目录
   */
  async cleanSingleReportFiles(params: CheckReportStatusParams): Promise<boolean> {
    try {
      return await invoke<boolean>('clean_single_report_files', {
        params: {
          ...params,
          customerId: String(params.customerId),
          reportId: String(params.reportId),
        },
      })
    } catch (error) {
      console.error('clean_single_report_files failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 10. 清理某个客户名下的所有已归档本地报告目录与文件
   */
  async cleanCustomerReportFiles(
    customerName: string,
    mobile: string,
    customerId: string | number
  ): Promise<boolean> {
    try {
      return await invoke<boolean>('clean_customer_report_files', {
        customerName,
        mobile,
        customerId: String(customerId),
      })
    } catch (error) {
      console.error('clean_customer_report_files failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 11. 一键清理存储根目录下的所有本地报告与方案缓存文件（彻底擦除磁盘数据）
   */
  async cleanAllReportFiles(): Promise<CleanAllResult> {
    try {
      return await invoke<CleanAllResult>('clean_all_report_files')
    } catch (error) {
      console.error('clean_all_report_files failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 12. 检查单份健管方案在本地电脑是否已归档
   */
  async checkSchemeStatus(params: SchemeStatusParams): Promise<SchemeStatusResult> {
    try {
      return await invoke<SchemeStatusResult>('check_scheme_file_status', {
        params: {
          ...params,
          customerId: String(params.customerId),
          schemeId: String(params.schemeId),
        },
      })
    } catch (error) {
      console.error('check_scheme_file_status failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 13. 下载健管方案 PDF 至客户专属本地“健管方案”子目录
   */
  async downloadSchemeFile(params: DownloadSchemeParams): Promise<DownloadResult> {
    try {
      return await invoke<DownloadResult>('download_scheme_file', {
        params: {
          ...params,
          customerId: String(params.customerId),
          schemeId: String(params.schemeId),
        },
      })
    } catch (error) {
      console.error('download_scheme_file failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * 14. 清除单份健管方案在本地电脑上的文件
   */
  async cleanSingleSchemeFile(params: SchemeStatusParams): Promise<boolean> {
    try {
      return await invoke<boolean>('clean_single_scheme_file', {
        params: {
          ...params,
          customerId: String(params.customerId),
          schemeId: String(params.schemeId),
        },
      })
    } catch (error) {
      console.error('clean_single_scheme_file failed:', error)
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  private getStoredAuthToken(): string | undefined {
    try {
      const token =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)
          : null
      const trimmed = token?.trim()
      return trimmed || undefined
    } catch {
      return undefined
    }
  }

  private shouldAttachAuthToken(resolvedUrl: string, apiBaseUrl: string): boolean {
    if (!/^https?:/i.test(resolvedUrl)) {
      return false
    }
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

  /**
   * 15. 读取本地或远程报告/PDF 文件的二进制数据（彻底解决 WebView2 iframe 拦截与跨域问题）
   */
  async getPdfFileBytes(fileUrlOrPath: string): Promise<Uint8Array> {
    const trimmedInput = (fileUrlOrPath || '').trim()
    if (!trimmedInput) {
      throw new Error('文件地址为空')
    }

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
      if (bytes.length === 0) {
        throw new Error('读取到的文件内容为空')
      }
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
      throw new Error(`获取文件失败 (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''})`)
    }

    const buf = await res.arrayBuffer()
    const bytes = new Uint8Array(buf)
    if (bytes.length === 0) {
      throw new Error('读取到的文件内容为空')
    }
    return bytes
  }

  /**
   * 16. 读取报告附件（PDF/图片/二进制）的通用字节读取入口
   */
  async getReportFileBytes(fileUrlOrPath: string): Promise<Uint8Array> {
    return this.getPdfFileBytes(fileUrlOrPath)
  }

  /**
   * 17. 使用系统默认浏览器或系统关联程序打开报告文件/链接
   */
  async openExternalUrl(fileUrlOrPath: string): Promise<void> {
    const trimmedInput = (fileUrlOrPath || '').trim()
    if (!trimmedInput) {
      throw new Error('文件地址为空')
    }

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
        // 回退至 window.open
      }
    }

    if (typeof window !== 'undefined') {
      window.open(resolvedUrl, '_blank', 'noopener,noreferrer')
    }
  }
}

export const reportFileService = ReportFileService.getInstance()


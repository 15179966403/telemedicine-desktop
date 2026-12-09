import React from 'react'
import { Tag } from 'antd'
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
} from '@ant-design/icons'
import type { HealthSchemeRecord } from '@/types'
import { PatientService } from '@/services/patientService'
import { ReportFileService, SchemeStatusResult } from '@/services/reportFileService'
import { buildHealthSchemeFileName, downloadFile } from '@/utils/helpers'

export interface SchemeCustomerContext {
  id?: string | number
  customerId?: string | number
  customerName?: string
  mobile?: string
}

const AUDIT_STATUS_META: Record<
  number,
  { color: string; text: string; icon: 'clock' | 'check' | 'close' }
> = {
  0: { color: 'default', text: '待审核', icon: 'clock' },
  1: { color: 'cyan', text: '营养师通过', icon: 'check' },
  2: { color: 'error', text: '营养师驳回', icon: 'close' },
  3: { color: 'success', text: '医师通过', icon: 'check' },
  4: { color: 'error', text: '医师驳回', icon: 'close' },
  5: { color: 'warning', text: '数据不全', icon: 'clock' },
}

export function renderSchemeAuditTag(status?: number, withIcon = false): React.ReactNode {
  const cfg = status !== undefined ? AUDIT_STATUS_META[status] : undefined
  if (!cfg) return <Tag color="default">方案已生成</Tag>
  if (!withIcon) return <Tag color={cfg.color}>{cfg.text}</Tag>
  const IconComp =
    cfg.icon === 'check'
      ? CheckCircleOutlined
      : cfg.icon === 'close'
        ? CloseCircleOutlined
        : ClockCircleOutlined
  return (
    <Tag color={cfg.color}>
      <IconComp /> {cfg.text}
    </Tag>
  )
}

export function buildSchemeStorageParams(
  record: HealthSchemeRecord,
  customer?: SchemeCustomerContext | null
) {
  return {
    customerName: record.customerName || record.userName || customer?.customerName || '客户',
    mobile: customer?.mobile || record.mobile || '',
    customerId: customer?.id ?? customer?.customerId ?? record.customerId ?? record.id ?? '',
    schemeId: record.id,
    fileName: buildHealthSchemeFileName(record),
  }
}

export async function downloadAndArchiveScheme(
  record: HealthSchemeRecord,
  customer?: SchemeCustomerContext | null,
  explicitPdfUrl?: string
): Promise<void> {
  const pdfUrl = explicitPdfUrl || record.doctorFileUrl || record.fileUrl
  if (!pdfUrl) throw new Error('该方案暂无有效 PDF 附件文件')

  const base = buildSchemeStorageParams(record, customer)
  let downloadedLocally = false
  try {
    const res = await ReportFileService.getInstance().downloadSchemeFile({
      ...base,
      fileUrl: pdfUrl,
    })
    downloadedLocally = res.success
  } catch {
    // fallback to browser download
  }

  if (!downloadedLocally) {
    downloadFile(pdfUrl, base.fileName)
  }
  if (record.id) {
    await PatientService.getInstance().recordHealthSchemeDownload(record.id)
  }
}

export async function openSchemeLocalFolder(
  record: HealthSchemeRecord,
  customer?: SchemeCustomerContext | null,
  cachedStatus?: SchemeStatusResult | null
): Promise<SchemeStatusResult> {
  const service = ReportFileService.getInstance()
  const st =
    cachedStatus || (await service.checkSchemeStatus(buildSchemeStorageParams(record, customer)))
  await service.openLocalFolder(st.schemeDir, st.exists ? st.localPath : undefined)
  return st
}

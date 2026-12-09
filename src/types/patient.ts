/**
 * 患者与客户健康管理类型定义
 * 遵循项目约束：所有名为 id 或符合 xxxxId 形式的字段，保持其原始格式；不得通过自动添加的方法对这些字段进行格式转换。
 */

export interface CustomerRecord {
  id: string | number
  customerId?: string | number
  customerName: string
  mobile: string
  gender?: number | string
  age?: number | string
  idCardNo?: string
  customerType?: number | string
  roleType?: number | string
  vipName?: string
  bankLabel?: string
  recordsType?: number | string
  abTag?: string
  diTag?: string
  chTag?: string
  topCompanyName?: string
  companyName?: string
  subCompanyName?: string
  ownerPhysician?: string | number
  ownerPhysicianName?: string
  ownerCs?: string | number
  ownerCsName?: string
  ownerNurse?: string | number
  ownerNurseName?: string
  ownerDietitian?: string | number
  ownerDietitianName?: string
  hasReport?: number
  createTime?: string
  updateTime?: string
  allergyHistory?: string
  pastHistory?: string
  familyHistory?: string
  [key: string]: any
}

export interface CustomerQueryParams {
  pageNum: number
  pageSize: number
  customerName?: string
  mobile?: string
  gender?: number | string
  topCompanyName?: string
  companyName?: string
  subCompanyName?: string
  customerType?: number | string
  abTag?: string
  diTag?: string
  chTag?: string
  ownerPhysician?: string | number
  hasReport?: number
  createTimeBegin?: string
  createTimeEnd?: string
}

export interface CustomerPageResult {
  code: number
  msg?: string
  rows: CustomerRecord[]
  total: number
}

export interface ServiceRecord {
  id: string | number
  customerId?: string | number
  recordsNumber?: string
  vipCode?: string
  vipUuid?: string
  userName: string
  mobile: string
  gender?: number | string
  age?: number | string
  bankLabel?: string
  recordsType?: number | string
  codeType?: number | string
  codeTypeName?: string
  status: number
  remainingDays?: number | string
  serviceStartTime?: string
  serviceEndTime?: string
  itemCode?: string | number
  itemCodeName?: string
  testProjectName?: string
  groupChatName?: string
  interestsName?: string
  codeStatus?: number
  thirdCodeStatus?: number
  indicatorsNum?: number | string
  activationNum?: number | string
  ownerPhysician?: string | number
  ownerPhysicianName?: string
  ownerDietitian?: string | number
  ownerDietitianName?: string
  ownerHealth?: string | number
  ownerHealthName?: string
  topCompanyName?: string
  companyName?: string
  subCompanyName?: string
  generateStatus?: number
  haveRead?: number
  joinGroupFlag?: number
  joinGroupTime?: string
  exitGroupReason?: string
  customerAddress?: string
  sureAddress?: number
  memo?: string
  tagsName?: string[] | string
  sysTag?: string
  activationTime?: string
  recommender?: string
  ships?: Array<{
    orderSn?: string
    spCode?: string
    receiverAddress?: string
    [key: string]: any
  }>
  [key: string]: any
}

export interface ServiceRecordQueryParams {
  pageNum: number
  pageSize: number
  userName?: string
  mobile?: string
  status?: number | number[]
  ownerPhysician?: string | number
  remainingDays?: number | string
  codeType?: string | number
  recordsType?: string | number
  itemCode?: string | number
  companyFlag?: number
  vipCode?: string
  joinGroupFlag?: number
  generateStatus?: number
  haveRead?: number
  isSelect?: number
}

export interface ServiceRecordPageResult {
  code: number
  msg?: string
  rows: ServiceRecord[]
  total: number
}

export interface AppointmentRecord {
  id: string | number
  reservationId?: string | number
  customerId?: string | number
  userName: string
  mobile: string
  gender?: number | string
  age?: number | string
  reservationDate: string
  startTime?: string
  endTime?: string
  reservationType?: string | number
  reservationTypeName?: string
  status?: number
  doctorName?: string
  ownerPhysicianId?: string | number
  remarks?: string
  isLocal?: boolean
  syncStatus?: 'synced' | 'local_only' | 'pending'
  createdAt?: string | Date
  updatedAt?: string | Date
  [key: string]: any
}

export interface AppointmentQueryParams {
  pageNum?: number
  pageSize?: number
  reservationDate?: string
  startTime?: string
  endTime?: string
  mobile?: string
  userName?: string
  reservationType?: string | number
  status?: number
}

export interface Patient {
  id: string | number
  customerId?: string | number
  name: string
  age: number
  gender: 'male' | 'female'
  phone: string
  idCard?: string
  avatar?: string
  tags: string[]
  lastVisit?: Date
  medicalHistory: any[]
  createdAt: Date
  updatedAt: Date
  vipName?: string
  companyName?: string
  subCompanyName?: string
  ownerPhysicianName?: string
  ownerCsName?: string
  serviceStatus?: number
  remainingDays?: number
}

export interface PatientQuery {
  keyword?: string
  customerName?: string
  mobile?: string
  tags?: string[]
  page: number
  pageSize: number
}

export interface PatientList {
  patients: Patient[]
  total: number
  page: number
  pageSize: number
}

export interface MedicalReport {
  id?: string | number
  reportId?: string | number
  customerId?: string | number
  reportType?: number | string
  reportTime?: string
  medicalOrg?: string
  uploadTime?: string
  fileUrls?: string[]
  orcStatus?: number
  clinicalEvaluation?: string
  anyiHealth?: boolean
  [key: string]: any
}

export interface AddCustomerReportParams {
  customerId: string | number
  fileUrls: string[]
  reportName: string
  reportTime: string
  medicalOrg: string
  reportType: number
  templateId?: string
  alias?: string
  associatRecord?: number
}

export interface QuestionnaireRecord {
  id: string | number
  userName: string
  mobile: string
  baseMobile?: string
  questionnaireName: string
  alias?: string
  completionStatus: number | string
  createTime: string
  questionCode?: string
  gender?: number | string
  height?: number | string
  weight?: number | string
  birthday?: string
  [key: string]: any
}

export interface QuestionnaireAnswerItem {
  id?: string | number
  questionnaireTitleId?: string | number
  questionName: string
  questionAnswer: string
  questionType?: number
}

export interface QuestionnaireDetailResult {
  id: string | number
  userName?: string
  mobile?: string
  createTime?: string
  birthday?: string
  gender?: number | string
  height?: number | string
  weight?: number | string
  completionStatus?: number | string
  questionnaireName?: string
  peServiceRecords?: {
    recordsType?: string | number
    codeType?: string | number
    status?: number
    activationTime?: string
    serviceStartTime?: string
    serviceEndTime?: string
    [key: string]: any
  }
  answerList: QuestionnaireAnswerItem[]
  [key: string]: any
}

export interface QuestionnaireQueryParams {
  mobile?: string
  userName?: string
  customerId?: string | number
  completionStatus?: number | string
  questionCode?: string
  pageNum?: number
  pageSize?: number
}

export interface HealthSchemeRecord {
  id: string | number
  customerName?: string
  userName?: string
  mobile?: string
  vipCode?: string
  recordsType?: number
  codeType?: string | number
  activationTime?: string
  auditStatus?: number
  ownerPhysicianName?: string
  doctorName?: string
  doctorId?: string | number
  doctorAuditTime?: string
  doctorRejectionReason?: string
  fileUrl?: string
  doctorFileUrl?: string
  doctorDownload?: number
  createTime?: string
  dietitianName?: string
  healthName?: string
  async?: number
  [key: string]: any
}

export interface HealthSchemeQueryParams {
  customerName?: string
  mobile?: string
  vipCode?: string
  dietitianName?: string
  doctorName?: string
  healthName?: string
  recordsType?: number | string
  auditStatus?: number | string
  reportType?: number | string
  healthSchemeRecordId?: string | number
  pageNum?: number
  pageSize?: number
}

export interface HealthSchemeIndicator {
  indicatorName: string
  indicatorValue: string
  [key: string]: any
}

export interface HealthSchemeMedicalReportItem {
  id: string | number
  reportType?: number
  reportTime?: string
  medicalOrg?: string
  uploadTime?: string
  fileUrls?: string[]
  [key: string]: any
}

export interface HealthSchemeDetail {
  id?: string | number
  healthSchemeRecordId?: string | number
  userName?: string
  age?: number | string
  gender?: number | string
  hcyNo?: string
  codeType?: string | number
  hcyLevel?: string
  value?: string
  cholesterol?: string
  protein?: string
  reportType?: number
  peMedicalReportList?: HealthSchemeMedicalReportItem[]
  indicatorList?: HealthSchemeIndicator[]
  diet?: string
  motion?: string
  smoke?: string
  drink?: string
  sleep?: string
  socialize?: string
  allergyHistory?: string
  medicalHistory?: string
  dietSuitable?: string
  dietLimit?: string
  dietTaboo?: string
  nutritionalGoal?: string
  healthFocus?: string
  healthManage?: string
  medication?: string
  checkItem?: string
  retestItem?: string
  firstStage?: string
  secondStage?: string
  thirdStage?: string
  doctorId?: string | number
  doctorName?: string
  async?: number
  [key: string]: any
}

export interface AuditHealthSchemeParams {
  id: string | number
  type: 1 | 2
  auditStatus: 1 | 2 | 3 | 4
  doctorId?: string | number
  doctorName?: string
  doctorFileUrl?: string
  doctorRejectionReason?: string
  dietitianId?: string | number
  dietitianName?: string
  dietitianFileUrl?: string
  dietitianRejectionReason?: string
}

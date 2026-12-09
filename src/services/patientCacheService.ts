import type {
  CustomerRecord,
  CustomerQueryParams,
  CustomerPageResult,
  ServiceRecordQueryParams,
  ServiceRecordPageResult,
} from '@/types'
import { StorageService } from '@/utils/storage'

interface CacheEnvelope<T> {
  data: T
  timestamp: number
  expiry: number
}

export class PatientCacheService {
  private static instance: PatientCacheService
  private readonly CACHE_PREFIX = 'patient_cache'
  private readonly CACHE_EXPIRY = 24 * 60 * 60 * 1000

  static getInstance(): PatientCacheService {
    if (!PatientCacheService.instance) {
      PatientCacheService.instance = new PatientCacheService()
    }
    return PatientCacheService.instance
  }

  private async writeCache<T>(suffix: string, data: T): Promise<void> {
    try {
      await StorageService.setItem<CacheEnvelope<T>>(`${this.CACHE_PREFIX}_${suffix}`, {
        data,
        timestamp: Date.now(),
        expiry: Date.now() + this.CACHE_EXPIRY,
      })
    } catch {
      // ignore localStorage quota/parse issues
    }
  }

  private async readCache<T>(suffix: string): Promise<T | null> {
    try {
      const cached = await StorageService.getItem<CacheEnvelope<T>>(`${this.CACHE_PREFIX}_${suffix}`)
      if (cached && cached.expiry > Date.now() && cached.data) {
        return cached.data
      }
      return null
    } catch {
      return null
    }
  }

  async cacheCustomerList(query: CustomerQueryParams, data: CustomerPageResult): Promise<void> {
    await this.writeCache(`customers_${encodeURIComponent(JSON.stringify(query))}`, data)
  }

  async getCachedCustomerList(query: CustomerQueryParams): Promise<CustomerPageResult | null> {
    return this.readCache(`customers_${encodeURIComponent(JSON.stringify(query))}`)
  }

  async cacheServiceRecordList(
    query: ServiceRecordQueryParams,
    data: ServiceRecordPageResult
  ): Promise<void> {
    await this.writeCache(`services_${encodeURIComponent(JSON.stringify(query))}`, data)
  }

  async getCachedServiceRecordList(
    query: ServiceRecordQueryParams
  ): Promise<ServiceRecordPageResult | null> {
    return this.readCache(`services_${encodeURIComponent(JSON.stringify(query))}`)
  }

  async cacheCustomerDetail(id: string | number, data: CustomerRecord): Promise<void> {
    await this.writeCache(`cust_detail_${id}`, data)
  }

  async getCachedCustomerDetail(id: string | number): Promise<CustomerRecord | null> {
    return this.readCache(`cust_detail_${id}`)
  }
}

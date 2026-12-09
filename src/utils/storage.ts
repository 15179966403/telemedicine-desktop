export const StorageService = {
  async setItem<T>(key: string, value: T): Promise<void> {
    localStorage.setItem(key, JSON.stringify(value))
  },

  async getItem<T>(key: string): Promise<T | null> {
    const item = localStorage.getItem(key)
    return item === null ? null : (JSON.parse(item) as T)
  },

  async removeItem(key: string): Promise<void> {
    localStorage.removeItem(key)
  },

  async getAllKeys(): Promise<string[]> {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key) keys.push(key)
    }
    return keys
  },
}

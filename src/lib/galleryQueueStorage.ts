import type { GalleryQueueJob } from '../types'
import { openDB, STORE_SYNC_STATE } from './idb'

const QUEUE_KEY = 'galleryQueue'
export interface GalleryQueueState {
  revision: number
  jobs: GalleryQueueJob[]
  worker: { id: string; expiresAt: number } | null
}

const emptyQueue: GalleryQueueState = { revision: 0, jobs: [], worker: null }
let memoryQueue = emptyQueue

export function readGalleryQueue() {
  return writeGalleryQueue((state) => state, true)
}

/** 队列顺序、领取任务与所有权必须在同一个事务中读取并更新。 */
export async function writeGalleryQueue(change: (state: GalleryQueueState) => GalleryQueueState, readOnly = false): Promise<GalleryQueueState> {
  if (typeof indexedDB === 'undefined') {
    const next = change(memoryQueue)
    if (next !== memoryQueue) memoryQueue = { ...next, revision: memoryQueue.revision + 1 }
    return memoryQueue
  }

  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_STATE, readOnly ? 'readonly' : 'readwrite')
    const store = tx.objectStore(STORE_SYNC_STATE)
    const request = store.get(QUEUE_KEY)
    let result: GalleryQueueState
    let updateError: unknown
    request.onsuccess = () => {
      const current: GalleryQueueState = request.result ?? emptyQueue
      try {
        const next = change(current)
        result = next === current ? current : { ...next, revision: current.revision + 1 }
        if (result !== current) store.put(result, QUEUE_KEY)
      } catch (err) {
        updateError = err
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(updateError ?? tx.error ?? request.error)
    tx.onerror = () => reject(updateError ?? tx.error ?? request.error)
  })
}

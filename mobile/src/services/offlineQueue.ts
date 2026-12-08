import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiRequest } from './api';

const QUEUE_KEY = '@worli_rider_offline_queue';

export interface QueuedRiderAction {
  idempotencyKey: string;
  deliveryId: string;
  action: 'DELIVERED' | 'NOT_DELIVERED';
  reason?: string;
  proofPhotoUrl?: string;
  proofLat?: number;
  proofLng?: number;
  bottlesCollected?: number;
  clientTimestamp: string;
}

export async function getOfflineQueue(): Promise<QueuedRiderAction[]> {
  const raw = await AsyncStorage.getItem(QUEUE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function enqueueOfflineAction(action: QueuedRiderAction): Promise<QueuedRiderAction[]> {
  const queue = await getOfflineQueue();
  // Deduplicate by deliveryId so marking the same stop twice offline keeps only one queued item
  const filtered = queue.filter((q) => q.deliveryId !== action.deliveryId);
  const next = [...filtered, action];
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  return next;
}

export async function clearSyncedItems(processedKeys: Set<string>): Promise<QueuedRiderAction[]> {
  const queue = await getOfflineQueue();
  const remaining = queue.filter((q) => !processedKeys.has(q.idempotencyKey));
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(remaining));
  return remaining;
}

export async function flushOfflineQueue(): Promise<{
  syncedCount: number;
  remaining: QueuedRiderAction[];
  results: Array<{
    idempotencyKey: string;
    deliveryId: string;
    status: string;
    duplicate: boolean;
    message: string;
  }>;
}> {
  const queue = await getOfflineQueue();
  if (queue.length === 0) {
    return { syncedCount: 0, remaining: [], results: [] };
  }

  const res = await apiRequest<{
    results: Array<{
      idempotencyKey: string;
      deliveryId: string;
      status: string;
      duplicate: boolean;
      message: string;
    }>;
  }>('/rider/sync', {
    method: 'POST',
    body: JSON.stringify({ actions: queue }),
  });

  // Remove ACCEPTED, DUPLICATE, REJECTED_LOCKOUT, and REJECTED_ERROR from local queue (server processed/decided them)
  const settledKeys = new Set(res.results.map((r) => r.idempotencyKey));
  const remaining = await clearSyncedItems(settledKeys);

  return {
    syncedCount: res.results.length,
    remaining,
    results: res.results,
  };
}

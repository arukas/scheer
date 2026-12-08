import { DEFAULT_DEBUG_LOGS } from '@/shared/schema';

export async function getDebugLogs() {
  return { ...DEFAULT_DEBUG_LOGS, entries: [] };
}

export async function appendDebugLog() {}

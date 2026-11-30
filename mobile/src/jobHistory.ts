import { documentDirectory, readAsStringAsync, writeAsStringAsync } from 'expo-file-system/legacy';

import type { JobStatus } from './api';

export type HistoryStatus = JobStatus | 'expired';

export type HistoryJob = {
  id: string;
  pageCount: number;
  createdAt: string;
  status: HistoryStatus;
  error: string | null;
  previewUris: string[];
  savedPages: number[];
};

const MAX_JOBS = 30;
const historyFile = documentDirectory == null ? null : `${documentDirectory}job-history.json`;

export function isOpenStatus(status: HistoryStatus): boolean {
  return status === 'pending' || status === 'running';
}

export function prependJob(list: HistoryJob[], job: HistoryJob): HistoryJob[] {
  return [job, ...list.filter((item) => item.id !== job.id)].slice(0, MAX_JOBS);
}

export function patchJob(list: HistoryJob[], id: string, patch: Partial<HistoryJob>): HistoryJob[] {
  return list.map((item) => (item.id === id ? { ...item, ...patch } : item));
}

export async function loadJobHistory(): Promise<HistoryJob[]> {
  if (historyFile == null) {
    return [];
  }
  try {
    const raw = await readAsStringAsync(historyFile);
    if (raw.trim() === '') {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.flatMap((item) => {
      const job = parseJob(item);
      return job == null ? [] : [job];
    });
  } catch {
    return [];
  }
}

export async function saveJobHistory(jobs: HistoryJob[]): Promise<void> {
  if (historyFile == null) {
    return;
  }
  try {
    await writeAsStringAsync(historyFile, JSON.stringify(jobs.slice(0, MAX_JOBS)));
  } catch {
    // Keep the in-memory list even if disk write fails.
  }
}

function parseJob(raw: unknown): HistoryJob | null {
  if (raw == null || typeof raw !== 'object') {
    return null;
  }
  const item = raw as Partial<HistoryJob>;
  if (typeof item.id !== 'string' || item.id === '') {
    return null;
  }
  const status = parseStatus(item.status);
  if (status == null) {
    return null;
  }
  return {
    id: item.id,
    pageCount: typeof item.pageCount === 'number' ? item.pageCount : 0,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    status,
    error: typeof item.error === 'string' ? item.error : null,
    previewUris: Array.isArray(item.previewUris)
      ? item.previewUris.filter((uri): uri is string => typeof uri === 'string' && uri !== '')
      : [],
    savedPages: Array.isArray(item.savedPages)
      ? item.savedPages.filter((page): page is number => typeof page === 'number')
      : [],
  };
}

function parseStatus(value: unknown): HistoryStatus | null {
  if (
    value === 'pending' ||
    value === 'running' ||
    value === 'succeeded' ||
    value === 'failed' ||
    value === 'expired'
  ) {
    return value;
  }
  return null;
}

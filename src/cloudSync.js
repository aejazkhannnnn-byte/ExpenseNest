
import { supabase } from './supabase';
import { mergeSharedPreferencesWithCloudData, SHARED_PREFERENCES_STORAGE_KEY } from './sharedPreferences';
import { mergeExpenseSnapshots } from './cloudMerge';

const STORAGE_KEYS = {
  transactions: 'expenseNestTransactions',
  accounts: 'expenseNestAccounts',
  monthlyBudget: 'expenseNestMonthlyBudget',
  monthlyBudgets: 'expenseNestMonthlyBudgets',
  categoryBudgets: 'expenseNestCategoryBudgets',
  recurringRules: 'expenseNestRecurringRules',
  goals: 'expenseNestSavingsGoals',
  customCategories: 'expenseNestCustomCategories',
  theme: 'expenseNestTheme',
  language: 'expenseNestLanguage',
  currency: 'expenseNestCurrency',
  dateFormat: 'expenseNestDateFormat',
  density: 'expenseNestDensity',
  privacyMode: 'expenseNestPrivacyMode',
  weekStart: 'expenseNestWeekStart',
  motionPreference: 'expenseNestMotionPreference',
  syncConflicts: 'expenseNestSyncConflicts',
  preferences: SHARED_PREFERENCES_STORAGE_KEY,
};

const MAX_SAVE_ATTEMPTS = 6;
const MAX_NETWORK_RETRIES = 4;

export function getLocalExpenseData() {
  const data = {};

  Object.entries(STORAGE_KEYS).forEach(([name, key]) => {
    data[name] = localStorage.getItem(key);
  });

  return data;
}

export function applyExpenseData(data) {
  const { data: mergedData, localPreferenceIsNewer } = mergeSharedPreferencesWithCloudData(data);

  Object.entries(STORAGE_KEYS).forEach(([name, key]) => {
    const value = mergedData?.[name];

    if (value === null || value === undefined) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  });

  return localPreferenceIsNewer;
}

export async function loadCloudData(userId) {
  const { data, error } = await supabase
    .from('user_data')
    .select('user_id, data, revision, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    if (error.code === 'PGRST204' || error.code === '42703') {
      throw new Error('Run supabase/cloud_sync_concurrency.sql before using the updated cloud sync.');
    }
    throw error;
  }

  return data
    ? { data: data.data ?? {}, revision: Number(data.revision) || 1, updatedAt: data.updated_at ?? null }
    : null;
}

export async function saveCloudData(userId, expenseData, expectedRevision) {
  if (!userId) throw new Error('Sign in before syncing ExpenseNest data.');
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('The current cloud revision is unavailable. Refresh your session and retry.');
  }

  const { data, error } = await supabase.rpc('save_user_data_snapshot', {
    _data: expenseData,
    _expected_revision: expectedRevision,
  });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new Error('Run supabase/cloud_sync_concurrency.sql before saving cloud changes.');
    }
    throw error;
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.revision === 'undefined' || !row.data) {
    throw new Error('The cloud sync service returned an incomplete response.');
  }

  return {
    data: row.data,
    revision: Number(row.revision),
    updatedAt: row.updated_at ?? null,
    conflict: row.conflict === true,
  };
}

const sleep = (duration) => new Promise((resolve) => window.setTimeout(resolve, duration));

function isRetryableSyncError(error) {
  const status = Number(error?.status ?? error?.statusCode);
  return !Number.isFinite(status) || status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

async function saveWithNetworkRetry(userId, data, revision) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_NETWORK_RETRIES; attempt += 1) {
    try {
      return await saveCloudData(userId, data, revision);
    } catch (error) {
      lastError = error;
      if (attempt === MAX_NETWORK_RETRIES || !isRetryableSyncError(error)) throw error;
      await sleep(Math.min(400 * (2 ** attempt), 5000));
    }
  }
  throw lastError;
}

/** Save a snapshot with optimistic concurrency, merging against its last acknowledged base. */
export async function saveCloudSnapshot(userId, localSnapshot, baseSnapshot = {}, baseRevision = 0) {
  let baseline = baseSnapshot ?? {};
  let revision = Number(baseRevision) || 0;
  let working = localSnapshot ?? {};
  let conflicts = [];

  for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt += 1) {
    const result = await saveWithNetworkRetry(userId, working, revision);
    if (!result.conflict) {
      return { ...result, conflicts, data: result.data ?? working };
    }

    const merged = mergeExpenseSnapshots(baseline, working, result.data ?? {});
    conflicts = [...conflicts, ...merged.conflicts];
    baseline = result.data ?? {};
    revision = result.revision;
    working = merged.data;

    if (attempt < MAX_SAVE_ATTEMPTS - 1) {
      await sleep(Math.min(80 * (2 ** attempt), 1200) + Math.floor(Math.random() * 90));
    }
  }

  const error = new Error('Your changes are still syncing on another device. Please retry in a moment.');
  error.code = 'SYNC_CONFLICT_RETRY_LIMIT';
  throw error;
}


import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { supabase } from './supabase';
import Auth from './Auth';
import App from './App';
import BrandAsset from './components/BrandAsset.jsx';
import { SHARED_PREFERENCE_STORAGE_KEYS, SHARED_PREFERENCES_STORAGE_KEY } from './sharedPreferences';
import { recordUserActivity } from './activityLog';

import {
  getLocalExpenseData,
  applyExpenseData,
  loadCloudData,
  saveCloudSnapshot,
} from './cloudSync';
import { hasSnapshotChanges, mergeExpenseSnapshots } from './cloudMerge';

export default function AuthenticatedApp() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [accountAccessState, setAccountAccessState] = useState('checking');
  const [accountAccessError, setAccountAccessError] = useState('');
  const [choiceLoading, setChoiceLoading] = useState(false);
  const [syncStatus, setSyncStatus] = useState('Synced');
  const [error, setError] = useState('');
  const [syncConflicts, setSyncConflicts] = useState([]);

  const timerRef = useRef(null);
  const sharedPreferenceSyncTimerRef = useRef(null);
  const userIdRef = useRef(null);
  const readyRef = useRef(false);
  const accountAccessStateRef = useRef('checking');
  const activityLoggedForRef = useRef(null);
  const activitySessionLoggedRef = useRef(null);
  const activityAttemptRef = useRef({ key: null, at: 0 });
  const activityTrackingDisabledRef = useRef(false);
  const savingRef = useRef(false);
  const pendingRef = useRef(false);
  const savePromiseRef = useRef(Promise.resolve());
  const syncBaseRef = useRef({ userId: null, data: {}, revision: 0 });
  const applyingCloudRef = useRef(false);
  const retryCountRef = useRef(0);

  const updateAccountAccessState = useCallback((state) => {
    accountAccessStateRef.current = state;
    setAccountAccessState(state);
  }, []);

  const verifyAccountAccess = useCallback(async () => {
    const { data, error: accessError } = await supabase.rpc('is_account_allowed');

    if (accessError) {
      const migrationMissing = accessError.code === 'PGRST202' || accessError.code === '42883';
      throw new Error(migrationMissing
        ? 'Account protection is not installed yet. Ask the administrator to run supabase/suspended_account_access.sql in the Supabase SQL Editor.'
        : accessError.message || 'Account access could not be verified.');
    }

    return data === true;
  }, []);

  const applyCloudSnapshotLocally = useCallback((data) => {
    applyingCloudRef.current = true;
    try {
      applyExpenseData(data);
    } finally {
      applyingCloudRef.current = false;
    }
    try {
      const recovery = JSON.parse(data?.syncConflicts ?? '[]');
      setSyncConflicts(Array.isArray(recovery) ? recovery : []);
    } catch {
      setSyncConflicts([]);
    }
    window.dispatchEvent(new CustomEvent('expensenest:cloud-data-updated'));
    window.dispatchEvent(new CustomEvent('expensenest:preferences-changed'));
  }, []);

  const recordAppActivity = useCallback(async (userId) => {
    if (!userId || activityTrackingDisabledRef.current) return;

    const dateParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const localDate = `${dateParts.find((part) => part.type === 'year')?.value}-${dateParts.find((part) => part.type === 'month')?.value}-${dateParts.find((part) => part.type === 'day')?.value}`;
    const activityKey = `${userId}:${localDate}`;
    if (activityLoggedForRef.current === activityKey) return;
    if (activityAttemptRef.current.key === activityKey
      && Date.now() - activityAttemptRef.current.at < 15 * 60 * 1000) return;
    activityAttemptRef.current = { key: activityKey, at: Date.now() };

    try {
      const { error: activityError } = await supabase.rpc('record_account_activity');
      if (activityError) {
        if (activityError.code === 'PGRST202' || activityError.code === '42883') {
          activityTrackingDisabledRef.current = true;
        }
        return;
      }
      activityLoggedForRef.current = activityKey;
    } catch {
      // Usage analytics are optional; a tracking outage must not interrupt financial data access.
    }
  }, []);

  // Keep current session updated
  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;

      if (error) {
        setError(error.message);
      }

      setSession(data?.session ?? null);
      setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (!mounted) return;

      if (!newSession) activitySessionLoggedRef.current = null;
      setSession(newSession);
      setError('');
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  // Load data when user logs in
  useEffect(() => {
    let active = true;

    async function initializeUser() {
      setReady(false);
      readyRef.current = false;
      userIdRef.current = session?.user?.id ?? null;
      syncBaseRef.current = { userId: session?.user?.id ?? null, data: {}, revision: 0 };

      if (!session?.user?.id) {
        updateAccountAccessState('checking');
        setAccountAccessError('');
        return;
      }

      setLoading(true);
      setError('');
      updateAccountAccessState('checking');
      setAccountAccessError('');

      try {
        const allowed = await verifyAccountAccess();

        if (!active) return;

        if (!allowed) {
          updateAccountAccessState('blocked');
          return;
        }

        updateAccountAccessState('allowed');
        if (activitySessionLoggedRef.current !== session.user.id) {
          activitySessionLoggedRef.current = session.user.id;
          void recordUserActivity('user_signed_in').catch(() => {});
        }
        void recordAppActivity(session.user.id);
        const cloudData = await loadCloudData(session.user.id);

        if (!active) return;

        if (cloudData !== null) {
          syncBaseRef.current = { userId: session.user.id, data: cloudData.data, revision: cloudData.revision };
          const syncNewerLocalPreferences = applyExpenseData(cloudData.data);
          try {
            const recovery = JSON.parse(cloudData.data?.syncConflicts ?? '[]');
            setSyncConflicts(Array.isArray(recovery) ? recovery : []);
          } catch { setSyncConflicts([]); }
          window.dispatchEvent(new CustomEvent('expensenest:cloud-data-updated'));
          window.dispatchEvent(new CustomEvent('expensenest:preferences-changed'));
          readyRef.current = true;
          setReady(true);
          if (syncNewerLocalPreferences) {
            window.setTimeout(() => syncNow(), 0);
          }
        } else {
          syncBaseRef.current = { userId: session.user.id, data: {}, revision: 0 };
          setReady(false);
        }
      } catch (err) {
        if (active) {
          readyRef.current = false;
          setReady(false);
          updateAccountAccessState('unavailable');
          setAccountAccessError(err?.message || 'Account access could not be verified.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    initializeUser();

    return () => {
      active = false;
    };
  }, [session?.user?.id, recordAppActivity, updateAccountAccessState, verifyAccountAccess]);

  // Recheck access while the app is open so an administrator's suspension takes effect promptly.
  useEffect(() => {
    if (!session?.user?.id) return undefined;

    let active = true;
    const interval = window.setInterval(async () => {
      try {
        const allowed = await verifyAccountAccess();
        if (!active) return;

        if (!allowed) {
          clearTimeout(timerRef.current);
          readyRef.current = false;
          setReady(false);
          setAccountAccessError('');
          updateAccountAccessState('blocked');
          return;
        }

        void recordAppActivity(session.user.id);

        const previousState = accountAccessStateRef.current;
        if (previousState === 'blocked' || previousState === 'unavailable') {
          window.location.reload();
          return;
        }

        setAccountAccessError('');
        updateAccountAccessState('allowed');
      } catch (accessError) {
        if (!active) return;
        clearTimeout(timerRef.current);
        readyRef.current = false;
        setReady(false);
        setAccountAccessError(accessError?.message || 'Account access could not be verified.');
        updateAccountAccessState('unavailable');
      }
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [session?.user?.id, recordAppActivity, updateAccountAccessState, verifyAccountAccess]);

  // Save current local data to cloud
  const syncNow = useCallback(async () => {
    const userId = userIdRef.current;

    if (!userId || !readyRef.current) return;

    if (savingRef.current) {
      pendingRef.current = true;
      return savePromiseRef.current;
    }

    savingRef.current = true;
    pendingRef.current = false;
    setSyncStatus('Saving...');

    const expenseData = getLocalExpenseData();
    const baseline = syncBaseRef.current?.userId === userId
      ? syncBaseRef.current
      : { userId, data: {}, revision: 0 };

    const operation = saveCloudSnapshot(userId, expenseData, baseline.data, baseline.revision)
      .then((saved) => {
        const latestLocal = getLocalExpenseData();
        const settled = mergeExpenseSnapshots(expenseData, latestLocal, saved.data);
        syncBaseRef.current = { userId, data: saved.data, revision: saved.revision };
        retryCountRef.current = 0;

        try {
          const recovery = JSON.parse(saved.data?.syncConflicts ?? '[]');
          setSyncConflicts(Array.isArray(recovery) ? recovery : []);
        } catch { setSyncConflicts([]); }

        if (hasSnapshotChanges(settled.data, latestLocal)) applyCloudSnapshotLocally(settled.data);

        const needsFollowUp = hasSnapshotChanges(settled.data, saved.data);
        setSyncStatus(saved.conflicts?.length || settled.conflicts.length
          ? 'Concurrent changes recovered'
          : 'All changes saved');

        if (needsFollowUp) {
          clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => syncNow(), 120);
        }
      })
      .catch((err) => {
        setSyncStatus('Sync failed');
        setError(
          'Cloud sync error: ' +
          (err?.message || 'Unknown error')
        );

        if (retryCountRef.current < 5 && readyRef.current && userIdRef.current === userId) {
          retryCountRef.current += 1;
          const retryDelay = Math.min(1000 * (2 ** (retryCountRef.current - 1)), 16000);
          clearTimeout(timerRef.current);
          timerRef.current = window.setTimeout(() => syncNow(), retryDelay);
        }
      })
      .finally(() => {
        savingRef.current = false;

        if (pendingRef.current) {
          pendingRef.current = false;
          syncNow();
        }
      });

    savePromiseRef.current = operation;
    return operation;
  }, [applyCloudSnapshotLocally]);

  useEffect(() => {
    if (!ready) return undefined;
    const retryWhenOnline = () => {
      retryCountRef.current = 0;
      void syncNow();
    };
    window.addEventListener('online', retryWhenOnline);
    return () => window.removeEventListener('online', retryWhenOnline);
  }, [ready, syncNow]);

  // Keep other tabs and devices in step. Revisions make duplicate/out-of-order events harmless.
  useEffect(() => {
    const userId = session?.user?.id;
    if (!ready || !userId) return undefined;

    let active = true;
    let remoteTimer = null;

    const receiveCloudRow = (row) => {
      if (!active || !row || row.user_id !== userId) return;
      const revision = Number(row.revision) || 0;
      const baseline = syncBaseRef.current?.userId === userId
        ? syncBaseRef.current
        : { userId, data: {}, revision: 0 };
      if (revision <= baseline.revision) return;

      const currentLocal = getLocalExpenseData();
      const merged = mergeExpenseSnapshots(baseline.data, currentLocal, row.data ?? {});
      syncBaseRef.current = { userId, data: row.data ?? {}, revision };
      applyCloudSnapshotLocally(merged.data);

      if (merged.conflicts.length) setSyncStatus('Concurrent changes recovered');
      else if (hasSnapshotChanges(merged.data, row.data ?? {})) setSyncStatus('Merging changes from another device...');
      else setSyncStatus('Updated from another device');

      if (hasSnapshotChanges(merged.data, row.data ?? {})) {
        clearTimeout(remoteTimer);
        remoteTimer = window.setTimeout(() => syncNow(), 160);
      }
    };

    const channel = supabase
      .channel(`expense-data-${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'user_data',
        filter: `user_id=eq.${userId}`,
      }, (payload) => receiveCloudRow(payload.new))
      .subscribe((status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          // Re-fetch after reconnect so updates missed while offline are reconciled.
          loadCloudData(userId)
            .then((row) => {
              if (active && row) receiveCloudRow({ user_id: userId, ...row });
            })
            .catch(() => setSyncStatus('Live sync reconnecting'));
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setSyncStatus('Live sync reconnecting');
        }
      });

    return () => {
      active = false;
      clearTimeout(remoteTimer);
      void supabase.removeChannel(channel);
    };
  }, [ready, session?.user?.id, applyCloudSnapshotLocally, syncNow]);

  // If an open admin tab changes shared preferences, persist those changes with this account's data.
  useEffect(() => {
    const sharedPreferenceKeys = new Set([
      ...Object.values(SHARED_PREFERENCE_STORAGE_KEYS),
      SHARED_PREFERENCES_STORAGE_KEY,
    ]);
    const syncExternalPreferenceChange = (event) => {
      if (!sharedPreferenceKeys.has(event.key) || !readyRef.current) return;
      clearTimeout(sharedPreferenceSyncTimerRef.current);
      sharedPreferenceSyncTimerRef.current = window.setTimeout(() => {
        void syncNow();
      }, 180);
    };

    window.addEventListener('storage', syncExternalPreferenceChange);
    return () => {
      clearTimeout(sharedPreferenceSyncTimerRef.current);
      window.removeEventListener('storage', syncExternalPreferenceChange);
    };
  }, [syncNow]);

  // Automatic localStorage sync
  useEffect(() => {
    if (!ready || !session?.user?.id) return;

    const originalSetItem = Storage.prototype.setItem;
    const originalRemoveItem = Storage.prototype.removeItem;

    const scheduleSync = () => {
      if (!readyRef.current || applyingCloudRef.current) return;

      setSyncStatus('Unsaved changes');

      clearTimeout(timerRef.current);

      timerRef.current = setTimeout(() => {
        syncNow();
      }, 1000);
    };

    Storage.prototype.setItem = function (key, value) {
      originalSetItem.call(this, key, value);

      if (this === window.localStorage) {
        scheduleSync();
      }
    };

    Storage.prototype.removeItem = function (key) {
      originalRemoveItem.call(this, key);

      if (this === window.localStorage) {
        scheduleSync();
      }
    };

    return () => {
      clearTimeout(timerRef.current);

      Storage.prototype.setItem = originalSetItem;
      Storage.prototype.removeItem = originalRemoveItem;
    };
  }, [ready, session?.user?.id, syncNow]);

  // Import existing local data
  const handleImport = async () => {
    if (!session?.user?.id) return;

    setChoiceLoading(true);
    setError('');

    try {
      const localData = getLocalExpenseData();
      const saved = await saveCloudSnapshot(session.user.id, localData, {}, 0);
      syncBaseRef.current = { userId: session.user.id, data: saved.data, revision: saved.revision };
      applyCloudSnapshotLocally(saved.data);

      readyRef.current = true;
      setReady(true);
      setSyncStatus('All changes saved');
    } catch (err) {
      setError(err?.message || 'Could not import the data.');
    } finally {
      setChoiceLoading(false);
    }
  };

  // Start with fresh data
  const handleFresh = async () => {
    if (!session?.user?.id) return;

    const confirmed = window.confirm(
      'Starting fresh will clear the existing ExpenseNest data in this browser. Continue?'
    );

    if (!confirmed) return;

    setChoiceLoading(true);
    setError('');

    try {
      readyRef.current = false;

      // Clear only ExpenseNest data keys
      const keys = Object.keys(getLocalExpenseData());

      const storageKeys = [
        'expenseNestTransactions',
        'expenseNestAccounts',
        'expenseNestMonthlyBudget',
        'expenseNestMonthlyBudgets',
        'expenseNestCategoryBudgets',
        'expenseNestRecurringRules',
        'expenseNestSavingsGoals',
        'expenseNestCustomCategories',
        'expenseNestSyncConflicts',
        'expenseNestTheme',
        'expenseNestCurrency',
        ...Object.values(SHARED_PREFERENCE_STORAGE_KEYS).filter((key) => !['expenseNestTheme', 'expenseNestCurrency'].includes(key)),
        SHARED_PREFERENCES_STORAGE_KEY,
      ];

      storageKeys.forEach((key) => {
        localStorage.removeItem(key);
      });

      const freshData = getLocalExpenseData();

      const baseline = syncBaseRef.current?.userId === session.user.id
        ? syncBaseRef.current
        : { data: {}, revision: 0 };
      const saved = await saveCloudSnapshot(session.user.id, freshData, baseline.data, baseline.revision);
      syncBaseRef.current = { userId: session.user.id, data: saved.data, revision: saved.revision };
      applyCloudSnapshotLocally(saved.data);

      readyRef.current = true;
      setReady(true);
      setSyncStatus('All changes saved');
    } catch (err) {
      setError(err?.message || 'Could not start a fresh account.');
    } finally {
      setChoiceLoading(false);
    }
  };

  function downloadSyncRecovery() {
    if (!syncConflicts.length) return;
    const backup = {
      app: 'ExpenseNest',
      type: 'concurrent-sync-recovery',
      exportedAt: new Date().toISOString(),
      conflicts: syncConflicts,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `ExpenseNest_sync_recovery_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // Logout
  const handleLogout = async () => {
    const confirmed = window.confirm(
      'Do you want to sign out of ExpenseNest?'
    );

    if (!confirmed) return;

    clearTimeout(timerRef.current);

    if (readyRef.current) {
      await syncNow();
    }

    try {
      await recordUserActivity('user_signed_out');
    } catch {
      // Session history is optional and must not prevent sign-out.
    }

    readyRef.current = false;
    setReady(false);

    const { error } = await supabase.auth.signOut();

    if (error) {
      setError(error.message);
    }
  };

  // Loading screen
  if (loading) {
    return (
      <div className="en-loading">
        <span className="en-loading-mark"><BrandAsset /></span>
        <div className="en-loader"></div>
        <h2>ExpenseNest</h2>
        <p>Preparing your financial dashboard...</p>

        <style>{`
          .en-loading {
            min-height: 100vh;
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            background: #080f20;
            color: white;
            font-family: var(--font-ui);
          }
          .en-loading-mark {
            width: 54px;
            height: 54px;
            margin-bottom: 17px;
            overflow: hidden;
            padding: 1px;
            border: 1px solid rgba(67,218,183,.28);
            border-radius: 16px;
            background: #061329;
            box-shadow: 0 10px 26px rgba(0,0,0,.28);
          }
          .en-loading-mark .brand-asset-mark {
            width: 100%;
            height: 100%;
            border-radius: inherit;
            object-fit: cover;
          }
          .en-loader {
            width: 45px;
            height: 45px;
            border: 4px solid #263957;
            border-top-color: #38bdf8;
            border-radius: 50%;
            animation: enSpin 0.8s linear infinite;
          }
          @keyframes enSpin {
            to { transform: rotate(360deg); }
          }
        `}</style>
      </div>
    );
  }

  // Login and signup
  if (!session) {
    return <Auth />;
  }

  if (accountAccessState === 'blocked' || accountAccessState === 'unavailable') {
    const accessUnavailable = accountAccessState === 'unavailable';

    const signOutLockedAccount = async () => {
      await supabase.auth.signOut({ scope: 'local' });
    };

    return (
      <main className="en-access-lock">
        <section className="en-access-card" role="alert" aria-labelledby="en-access-title">
          <span className={`en-access-icon${accessUnavailable ? ' warning' : ''}`}>
            {accessUnavailable ? <CircleAlert size={25} /> : <ShieldAlert size={25} />}
          </span>
          <span className="en-access-kicker">ACCOUNT ACCESS</span>
          <h1 id="en-access-title">{accessUnavailable ? 'We could not verify access' : 'This account is temporarily blocked'}</h1>
          <p>
            {accessUnavailable
              ? 'ExpenseNest paused this session to protect your data. Ask the administrator to install account protection, then try again.'
              : 'An administrator has temporarily suspended this account. Synced transactions and family data are protected. Data saved on this device has not been deleted.'}
          </p>
          {accessUnavailable && accountAccessError && <div className="en-access-error">{accountAccessError}</div>}
          <div className="en-access-actions">
            <button type="button" className="en-access-primary" onClick={() => window.location.reload()}>
              <RefreshCw size={16} /> Check access again
            </button>
            <button type="button" className="en-access-secondary" onClick={signOutLockedAccount}>
              <LogOut size={16} /> Sign out
            </button>
          </div>
        </section>
        <style>{`
          .en-access-lock {
            min-height: 100vh;
            box-sizing: border-box;
            display: grid;
            place-items: center;
            padding: 24px;
            color: #edf3ff;
            background: radial-gradient(ellipse at 50% 0%, #172a4b 0%, #0b1220 55%, #080d17 100%);
            font-family: var(--font-ui, Inter, sans-serif);
          }
          .en-access-card {
            width: min(100%, 510px);
            box-sizing: border-box;
            padding: 38px;
            border: 1px solid rgba(148, 163, 184, .17);
            border-radius: 24px;
            background: rgba(17, 28, 47, .94);
            box-shadow: 0 28px 90px rgba(0, 0, 0, .38);
            text-align: center;
          }
          .en-access-icon {
            width: 58px;
            height: 58px;
            margin: 0 auto 20px;
            display: grid;
            place-items: center;
            border: 1px solid rgba(248, 113, 113, .22);
            border-radius: 18px;
            color: #fb8c8c;
            background: rgba(127, 29, 29, .19);
          }
          .en-access-icon.warning {
            color: #fbbf70;
            border-color: rgba(251, 191, 36, .22);
            background: rgba(120, 70, 16, .2);
          }
          .en-access-kicker {
            color: #91a4c4;
            font-size: 11px;
            font-weight: 700;
            letter-spacing: .16em;
          }
          .en-access-card h1 {
            margin: 10px 0 12px;
            color: #f4f7ff;
            font-size: clamp(23px, 5vw, 29px);
            line-height: 1.22;
            letter-spacing: -.035em;
          }
          .en-access-card p {
            margin: 0;
            color: #9dacc4;
            font-size: 14px;
            line-height: 1.7;
          }
          .en-access-error {
            margin-top: 18px;
            padding: 12px 14px;
            border: 1px solid rgba(251, 191, 36, .18);
            border-radius: 12px;
            color: #f6d38d;
            background: rgba(120, 70, 16, .16);
            font-size: 12px;
            line-height: 1.6;
            text-align: left;
            overflow-wrap: anywhere;
          }
          .en-access-actions {
            margin-top: 26px;
            display: flex;
            justify-content: center;
            gap: 10px;
            flex-wrap: wrap;
          }
          .en-access-actions button {
            min-height: 44px;
            padding: 0 16px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            border: 1px solid transparent;
            border-radius: 12px;
            color: #f6f8ff;
            font: 600 13px var(--font-ui, Inter, sans-serif);
            cursor: pointer;
          }
          .en-access-primary { background: linear-gradient(110deg, #6676ee, #2fb7a8); }
          .en-access-secondary { border-color: rgba(148, 163, 184, .2) !important; background: rgba(255, 255, 255, .045); }
          .en-access-actions button:focus-visible { outline: 2px solid #91a5ff; outline-offset: 3px; }
          @media (max-width: 520px) {
            .en-access-card { padding: 30px 22px; }
            .en-access-actions { flex-direction: column; }
            .en-access-actions button { width: 100%; }
          }
        `}</style>
      </main>
    );
  }

  // Cloud data not found: ask user what to do
  if (!ready) {
    return (
      <div className="en-welcome">
        <div className="en-welcome-card">
          <div className="en-logo"><BrandAsset /></div>

          <div className="en-brand">ExpenseNest</div>

          <h1>Welcome to ExpenseNest!</h1>

          <p className="en-description">
            Your account is ready. Choose how to start.
          </p>

          <div className="en-actions">
            <button
              className="en-primary"
              onClick={handleImport}
              disabled={choiceLoading}
            >
              {choiceLoading
                ? 'Please wait...'
                : 'Import Existing Data'}
            </button>

            <button
              className="en-secondary"
              onClick={handleFresh}
              disabled={choiceLoading}
            >
              Start Fresh
            </button>
          </div>

          {error && (
            <div className="en-error">{error}</div>
          )}

          <div className="en-footer">
            YOUR MONEY. YOUR CONTROL.
          </div>
        </div>

        <style>{`
          .en-welcome {
            min-height: 100vh;
            width: 100%;
            padding: 24px;
            box-sizing: border-box;
            display: flex;
            align-items: center;
            justify-content: center;
            background:
              radial-gradient(
                circle at 50% 0%,
                #1d3764 0%,
                transparent 48%
              ),
              linear-gradient(
                135deg,
                #080f20,
                #101b32 55%,
                #080f20
              );
            font-family: var(--font-ui);
          }

          .en-welcome-card {
            width: 100%;
            max-width: 510px;
            padding: 42px 38px 30px;
            box-sizing: border-box;
            text-align: center;
            border: 1px solid rgba(255,255,255,.12);
            border-radius: 26px;
            background: rgba(24,37,61,.96);
            box-shadow: 0 24px 70px rgba(0,0,0,.4);
            animation: enAppear .65s ease both;
          }

          .en-logo {
            width: 66px;
            height: 66px;
            margin: 0 auto 14px;
            display: grid;
            place-items: center;
            overflow: hidden;
            padding: 1px;
            box-sizing: border-box;
            border: 1px solid rgba(67,218,183,.28);
            border-radius: 20px;
            color: white;
            font-size: 34px;
            font-weight: 700;
            background: #061329;
            box-shadow: 0 10px 30px rgba(0,0,0,.28);
          }

          .en-logo .brand-asset-mark {
            width: 100%;
            height: 100%;
            border-radius: inherit;
            object-fit: cover;
          }

          .en-brand {
            color: #8dbbff;
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 1.2px;
            margin-bottom: 22px;
          }

          .en-welcome-card h1 {
            color: white;
            font-size: clamp(25px,4vw,32px);
            line-height: 1.2;
            margin: 0 0 12px;
            font-weight: 700;
            letter-spacing: -.7px;
          }

          .en-description {
            color: #b9c7dc;
            font-size: 15px;
            line-height: 1.6;
            margin: 0 0 30px;
          }

          .en-actions {
            display: flex;
            flex-direction: column;
            gap: 14px;
          }

          .en-actions button {
            width: 100%;
            min-height: 54px;
            padding: 13px 18px;
            border-radius: 13px;
            font-size: 16px;
            font-weight: 600;
            cursor: pointer;
            transition: transform .2s ease, box-shadow .2s ease;
          }

          .en-primary {
            color: white;
            border: 0;
            background: linear-gradient(110deg,#2563eb,#0ea5e9);
          }

          .en-secondary {
            color: #e7efff;
            border: 1px solid rgba(120,160,220,.35);
            background: rgba(255,255,255,.07);
          }

          .en-actions button:hover:not(:disabled) {
            transform: translateY(-3px);
            box-shadow: 0 10px 25px rgba(37,99,235,.25);
          }

          .en-actions button:disabled {
            opacity: .6;
            cursor: not-allowed;
          }

          .en-error {
            margin-top: 18px;
            padding: 12px;
            border-radius: 10px;
            color: #fecaca;
            background: rgba(220,38,38,.13);
            font-size: 13px;
            overflow-wrap: anywhere;
          }

          .en-footer {
            margin-top: 28px;
            color: #8195b5;
            font-size: 11px;
            letter-spacing: 1.5px;
          }

          @keyframes enAppear {
            from {
              opacity: 0;
              transform: translateY(18px);
            }
            to {
              opacity: 1;
              transform: translateY(0);
            }
          }

          @media(max-width:600px) {
            .en-welcome {
              padding: 18px;
            }
            .en-welcome-card {
              padding: 34px 22px 26px;
              border-radius: 21px;
            }
          }

          @media(prefers-reduced-motion:reduce) {
            .en-welcome-card {
              animation: none;
            }
            .en-actions button {
              transition: none;
            }
          }
        `}</style>
      </div>
    );
  }

  // Main ExpenseNest application
  return (
    <>
      <div className="en-cloud-bar">
        <span>
          ☁ {syncStatus}
        </span>

        {syncConflicts.length > 0 && <button className="en-recovery-button" onClick={downloadSyncRecovery}>
          Download recovery copy ({syncConflicts.length})
        </button>}

        <button onClick={handleLogout}>
          Logout
        </button>
      </div>

      <App user={session.user} />

      <style>{`
        .en-cloud-bar {
          min-height: 36px;
          padding: 5px 18px;
          box-sizing: border-box;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 16px;
          background: #101b32;
          color: #b9d7ff;
          font: 12px var(--font-ui);
        }

        .en-cloud-bar button {
          border: 1px solid #45658f;
          border-radius: 7px;
          padding: 5px 12px;
          background: transparent;
          color: white;
          cursor: pointer;
        }

        .en-cloud-bar .en-recovery-button {
          border-color: rgba(240, 187, 112, .42);
          color: #f4d39c;
        }
      `}</style>
    </>
  );
}

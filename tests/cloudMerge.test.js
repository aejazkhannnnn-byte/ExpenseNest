import assert from 'node:assert/strict';
import test from 'node:test';
import { hasSnapshotChanges, mergeExpenseSnapshots } from '../src/cloudMerge.js';

const snapshot = (value) => JSON.stringify(value);

test('three-way merge keeps transactions added by separate sessions', () => {
  const base = { transactions: snapshot([{ id: 'old', amount: 10 }]) };
  const local = { transactions: snapshot([{ id: 'old', amount: 10 }, { id: 'device-a', amount: 20 }]) };
  const remote = { transactions: snapshot([{ id: 'old', amount: 10 }, { id: 'device-b', amount: 30 }]) };

  const result = mergeExpenseSnapshots(base, local, remote);
  const rows = JSON.parse(result.data.transactions);

  assert.deepEqual(new Set(rows.map((row) => row.id)), new Set(['old', 'device-a', 'device-b']));
  assert.equal(result.conflicts.length, 0);
});

test('independent edits to one transaction merge field by field', () => {
  const base = { transactions: snapshot([{ id: 'tx-1', title: 'Lunch', amount: 100, category: 'Food' }]) };
  const local = { transactions: snapshot([{ id: 'tx-1', title: 'Team lunch', amount: 100, category: 'Food' }]) };
  const remote = { transactions: snapshot([{ id: 'tx-1', title: 'Lunch', amount: 125, category: 'Food' }]) };

  const result = mergeExpenseSnapshots(base, local, remote);
  const [transaction] = JSON.parse(result.data.transactions);

  assert.equal(transaction.title, 'Team lunch');
  assert.equal(transaction.amount, 125);
  assert.equal(result.conflicts.length, 0);
});

test('same-field conflicts keep the committed cloud value and preserve the local value for recovery', () => {
  const base = { transactions: snapshot([{ id: 'tx-1', title: 'Lunch', amount: 100 }]) };
  const local = { transactions: snapshot([{ id: 'tx-1', title: 'Client edit', amount: 100 }]) };
  const remote = { transactions: snapshot([{ id: 'tx-1', title: 'Cloud edit', amount: 100 }]) };

  const result = mergeExpenseSnapshots(base, local, remote);
  const [transaction] = JSON.parse(result.data.transactions);
  const recovery = JSON.parse(result.data.syncConflicts);

  assert.equal(transaction.title, 'Cloud edit');
  assert.equal(recovery.length, 1);
  assert.equal(recovery[0].localValue, 'Client edit');
  assert.equal(recovery[0].remoteValue, 'Cloud edit');
  assert.match(recovery[0].resolution, /preserved/);
});

test('a delete is kept when the other session did not edit that record', () => {
  const base = { transactions: snapshot([{ id: 'remove-me' }, { id: 'keep-me' }]) };
  const local = { transactions: snapshot([{ id: 'keep-me' }]) };
  const remote = { transactions: snapshot([{ id: 'remove-me' }, { id: 'keep-me' }, { id: 'new' }]) };

  const result = mergeExpenseSnapshots(base, local, remote);
  assert.deepEqual(JSON.parse(result.data.transactions).map((row) => row.id), ['keep-me', 'new']);
  assert.equal(result.conflicts.length, 0);
});

test('a delete does not erase a concurrent transaction edit', () => {
  const base = { transactions: snapshot([{ id: 'tx-1', title: 'Old title', amount: 100 }]) };
  const local = { transactions: snapshot([]) };
  const remote = { transactions: snapshot([{ id: 'tx-1', title: 'Updated title', amount: 100 }]) };

  const result = mergeExpenseSnapshots(base, local, remote);
  assert.equal(JSON.parse(result.data.transactions)[0].title, 'Updated title');
  assert.equal(result.conflicts.length, 1);
  assert.equal(JSON.parse(result.data.syncConflicts)[0].localValue.deleted, true);
});

test('settings changed in separate sessions merge independently', () => {
  const base = { preferences: snapshot({ theme: { value: 'dark', updatedAt: 1 }, currency: { value: 'INR', updatedAt: 1 } }) };
  const local = { preferences: snapshot({ theme: { value: 'light', updatedAt: 2 }, currency: { value: 'INR', updatedAt: 1 } }) };
  const remote = { preferences: snapshot({ theme: { value: 'dark', updatedAt: 1 }, currency: { value: 'USD', updatedAt: 3 } }) };

  const result = mergeExpenseSnapshots(base, local, remote);
  const preferences = JSON.parse(result.data.preferences);
  assert.equal(preferences.theme.value, 'light');
  assert.equal(preferences.currency.value, 'USD');
  assert.equal(result.conflicts.length, 0);
});

test('simultaneous account saves use revisions and retry from the newest snapshot', async () => {
  const rows = new Map([
    ['user-a', { revision: 1, data: { transactions: snapshot([]) } }],
    ['user-b', { revision: 1, data: { transactions: snapshot([]) } }],
  ]);
  const compareAndSave = async (userId, expectedRevision, data) => {
    await Promise.resolve();
    const current = rows.get(userId);
    if (current.revision !== expectedRevision) return { ...current, conflict: true };
    const next = { revision: current.revision + 1, data, conflict: false };
    rows.set(userId, next);
    return next;
  };
  const base = { transactions: snapshot([]) };
  const firstA = { transactions: snapshot([{ id: 'a-one' }]) };
  const secondA = { transactions: snapshot([{ id: 'a-two' }]) };
  const onlyB = { transactions: snapshot([{ id: 'b-one' }]) };

  const [firstCommit, competingCommit, otherUserCommit] = await Promise.all([
    compareAndSave('user-a', 1, firstA),
    compareAndSave('user-a', 1, secondA),
    compareAndSave('user-b', 1, onlyB),
  ]);
  assert.equal(firstCommit.conflict, false);
  assert.equal(competingCommit.conflict, true);
  assert.equal(otherUserCommit.conflict, false);

  const merged = mergeExpenseSnapshots(base, secondA, competingCommit.data);
  const retry = await compareAndSave('user-a', competingCommit.revision, merged.data);

  assert.equal(retry.conflict, false);
  assert.deepEqual(new Set(JSON.parse(rows.get('user-a').data.transactions).map((row) => row.id)), new Set(['a-one', 'a-two']));
  assert.deepEqual(JSON.parse(rows.get('user-b').data.transactions).map((row) => row.id), ['b-one']);
});

test('snapshot change detection ignores identical snapshots', () => {
  assert.equal(hasSnapshotChanges({ transactions: '[]' }, { transactions: '[]' }), false);
  assert.equal(hasSnapshotChanges({ transactions: '[]' }, { transactions: '[{"id":"a"}]' }), true);
});


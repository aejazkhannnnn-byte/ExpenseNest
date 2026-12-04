const MISSING = Symbol('missing');
const CONFLICTS_KEY = 'syncConflicts';
const MAX_CONFLICTS = 100;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  if (value === MISSING) return MISSING;
  return value === undefined ? MISSING : JSON.parse(JSON.stringify(value));
}

function equal(left, right) {
  if (left === right) return true;
  if (left === MISSING || right === MISSING || left === undefined || right === undefined) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => equal(value, right[index]));
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return equal(leftKeys, rightKeys) && leftKeys.every((key) => equal(left[key], right[key]));
  }
  return false;
}

function safeConflictValue(value) {
  return value === MISSING ? { deleted: true } : clone(value);
}

function makeConflict(path, base, local, remote) {
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    detectedAt: new Date().toISOString(),
    path,
    localValue: safeConflictValue(local),
    remoteValue: safeConflictValue(remote),
    baseValue: safeConflictValue(base),
    resolution: 'server-version-kept; local-version-preserved',
  };
}

function mergeArray(base, local, remote, path, conflicts) {
  const allValues = [...(base || []), ...(local || []), ...(remote || [])];
  const hasIds = allValues.some((item) => isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number'));

  if (hasIds) {
    const toMap = (items) => new Map((items || []).filter((item) => isRecord(item) && item.id != null).map((item) => [String(item.id), item]));
    const baseMap = toMap(base);
    const localMap = toMap(local);
    const remoteMap = toMap(remote);
    const ids = [...new Set([...remoteMap.keys(), ...localMap.keys(), ...baseMap.keys()])];
    const merged = [];

    ids.forEach((id) => {
      const value = mergeValue(
        baseMap.has(id) ? baseMap.get(id) : MISSING,
        localMap.has(id) ? localMap.get(id) : MISSING,
        remoteMap.has(id) ? remoteMap.get(id) : MISSING,
        `${path}[${id}]`,
        conflicts,
      );
      if (value !== MISSING) merged.push(value);
    });
    return merged;
  }

  if (allValues.every((item) => !isRecord(item) && !Array.isArray(item))) {
    const baseSet = new Set(base || []);
    const localSet = new Set(local || []);
    const remoteSet = new Set(remote || []);
    const values = [...new Set([...(remote || []), ...(local || []), ...(base || [])])];
    return values.filter((value) => {
      const inBase = baseSet.has(value);
      const inLocal = localSet.has(value);
      const inRemote = remoteSet.has(value);
      if (inLocal === inBase) return inRemote;
      if (inRemote === inBase) return inLocal;
      return inLocal && inRemote;
    });
  }

  conflicts.push(makeConflict(path, base, local, remote));
  return clone(remote);
}

function mergeValue(base, local, remote, path, conflicts) {
  if (equal(local, remote)) return clone(local);
  if (equal(local, base)) return clone(remote);
  if (equal(remote, base)) return clone(local);

  if (local === MISSING) {
    conflicts.push(makeConflict(path, base, local, remote));
    return clone(remote);
  }
  if (remote === MISSING) {
    conflicts.push(makeConflict(path, base, local, remote));
    return clone(local);
  }

  if (isRecord(local) && isRecord(remote) && (base === MISSING || isRecord(base))) {
    const baseRecord = base === MISSING ? {} : base;
    const result = {};
    const keys = new Set([...Object.keys(baseRecord), ...Object.keys(local), ...Object.keys(remote)]);
    keys.forEach((key) => {
      const value = mergeValue(
        Object.hasOwn(baseRecord, key) ? baseRecord[key] : MISSING,
        Object.hasOwn(local, key) ? local[key] : MISSING,
        Object.hasOwn(remote, key) ? remote[key] : MISSING,
        `${path}.${key}`,
        conflicts,
      );
      if (value !== MISSING) result[key] = value;
    });
    return result;
  }

  if (Array.isArray(local) && Array.isArray(remote) && (base === MISSING || Array.isArray(base))) {
    return mergeArray(base === MISSING ? [] : base, local, remote, path, conflicts);
  }

  // The cloud commit that acquired the newer revision wins a same-field conflict.
  // Keep the losing local value in the private recovery list so the edit is not discarded.
  conflicts.push(makeConflict(path, base, local, remote));
  return clone(remote);
}

function decodeStorageValue(raw) {
  if (raw === null || raw === undefined) return { value: MISSING, json: false };
  try {
    return { value: JSON.parse(raw), json: true };
  } catch {
    return { value: raw, json: false };
  }
}

function encodeMergedValue(value, json) {
  if (value === MISSING) return null;
  return json ? JSON.stringify(value) : String(value);
}

function parseConflictList(raw) {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(data) ? data.filter((item) => isRecord(item) && typeof item.id === 'string') : [];
  } catch {
    return [];
  }
}

/** Three-way merge of localStorage snapshots using the last acknowledged cloud snapshot as base. */
export function mergeExpenseSnapshots(base = {}, local = {}, remote = {}) {
  const conflicts = [];
  const merged = {};
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})]);
  keys.delete(CONFLICTS_KEY);

  keys.forEach((key) => {
    const baseValue = decodeStorageValue(base?.[key]);
    const localValue = decodeStorageValue(local?.[key]);
    const remoteValue = decodeStorageValue(remote?.[key]);
    const baseRaw = base?.[key] ?? null;
    const localRaw = local?.[key] ?? null;
    const remoteRaw = remote?.[key] ?? null;

    if (localRaw === remoteRaw) {
      if (localRaw !== null) merged[key] = localRaw;
      return;
    }
    if (localRaw === baseRaw) {
      if (remoteRaw !== null) merged[key] = remoteRaw;
      return;
    }
    if (remoteRaw === baseRaw) {
      if (localRaw !== null) merged[key] = localRaw;
      return;
    }

    const parsed = baseValue.json && localValue.json && remoteValue.json;
    if (!parsed) {
      conflicts.push(makeConflict(key, baseValue.value, localValue.value, remoteValue.value));
      if (remoteRaw !== null) merged[key] = remoteRaw;
      return;
    }

    const value = mergeValue(baseValue.value, localValue.value, remoteValue.value, key, conflicts);
    const serialized = encodeMergedValue(value, true);
    if (serialized !== null) merged[key] = serialized;
  });

  const priorConflicts = [
    ...parseConflictList(base?.[CONFLICTS_KEY]),
    ...parseConflictList(local?.[CONFLICTS_KEY]),
    ...parseConflictList(remote?.[CONFLICTS_KEY]),
  ];
  const byId = new Map(priorConflicts.map((conflict) => [conflict.id, conflict]));
  conflicts.forEach((conflict) => byId.set(conflict.id, conflict));
  const archive = [...byId.values()].slice(-MAX_CONFLICTS);
  if (archive.length) merged[CONFLICTS_KEY] = JSON.stringify(archive);

  return { data: merged, conflicts };
}

export function hasSnapshotChanges(left = {}, right = {}) {
  const keys = new Set([...Object.keys(left || {}), ...Object.keys(right || {})]);
  return [...keys].some((key) => (left?.[key] ?? null) !== (right?.[key] ?? null));
}


import {
  MAX_PREVIOUS_RECORD_COUNT,
  MAX_REVIEW_SPLITS,
} from "../config.js";

// Validation for the AI running-review request contract.
export function isNullableFiniteNumber(
  value,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max)
  );
}

// 현재 기록과 동일한 ReviewRecord 구조로 이전 기록 검증
export function isValidPreviousRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }

  // 이전 기록은 구간별 데이터가 필요하지 않다.
  // splits가 생략된 경우 빈 배열로 정규화한다.
  const normalizedRecord = {
    ...record,
    splits: record.splits === undefined ? [] : record.splits,
  };

  // 동일한 ReviewRecord 구조를 검증하고
  // 이전 기록의 splits가 비어 있는지도 확인한다.
  return (
    isValidReviewRecord(normalizedRecord) &&
    normalizedRecord.splits.length === 0
  );
}

export function isValidPreviousRecords(previousRecords) {
  return (
    Array.isArray(previousRecords) &&
    previousRecords.length <= MAX_PREVIOUS_RECORD_COUNT &&
    previousRecords.every(isValidPreviousRecord)
  );
}

export function isValidReviewRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }

  if (
    record.exerciseType !== undefined &&
    record.exerciseType !== null &&
    (typeof record.exerciseType !== "string" || record.exerciseType.length > 64)
  ) {
    return false;
  }

  if (!isNullableFiniteNumber(record.distanceMeters, 0, 1000000)) {
    return false;
  }

  if (
    record.durationSeconds !== undefined &&
    record.durationSeconds !== null &&
    (!Number.isSafeInteger(record.durationSeconds) ||
      record.durationSeconds < 0 ||
      record.durationSeconds > 864000)
  ) {
    return false;
  }

  const statistics = record.statistics;

  if (statistics !== undefined && statistics !== null) {
    if (!statistics || typeof statistics !== "object" || Array.isArray(statistics)) {
      return false;
    }

    const numericFields = [
      "averagePaceSecondsPerKm",
      "bestPaceSecondsPerKm",
      "averageHeartRateBpm",
      "maxHeartRateBpm",
      "minHeartRateBpm",
      "averageCadenceSpm",
      "maxCadenceSpm",
      "caloriesKcal",
      "elevationGainMeters",
    ];

    for (const field of numericFields) {
      if (!isNullableFiniteNumber(statistics[field], 0, 100000)) {
        return false;
      }
    }

    for (const field of [
      "averageHeartRateBpm",
      "maxHeartRateBpm",
      "minHeartRateBpm",
    ]) {
      if (statistics[field] !== null && statistics[field] > 300) {
        return false;
      }
    }

    for (const field of ["averageCadenceSpm", "maxCadenceSpm"]) {
      if (statistics[field] !== null && statistics[field] > 400) {
        return false;
      }
    }
  }

  if (!Array.isArray(record.splits) || record.splits.length > MAX_REVIEW_SPLITS) {
    return false;
  }

  for (const split of record.splits) {
    if (!split || typeof split !== "object" || Array.isArray(split)) {
      return false;
    }

    if (
      split.splitNumber !== undefined &&
      split.splitNumber !== null &&
      (!Number.isSafeInteger(split.splitNumber) ||
        split.splitNumber < 1 ||
        split.splitNumber > 1000)
    ) {
      return false;
    }

    if (!isNullableFiniteNumber(split.distanceMeters, 0, 1000000)) {
      return false;
    }

    if (
      split.durationSeconds !== undefined &&
      split.durationSeconds !== null &&
      (!Number.isSafeInteger(split.durationSeconds) ||
        split.durationSeconds < 0 ||
        split.durationSeconds > 864000)
    ) {
      return false;
    }

    if (!isNullableFiniteNumber(split.averagePaceSecondsPerKm, 0, 86400)) {
      return false;
    }

    if (!isNullableFiniteNumber(split.averageHeartRateBpm, 0, 300)) {
      return false;
    }
  }

  return true;
}

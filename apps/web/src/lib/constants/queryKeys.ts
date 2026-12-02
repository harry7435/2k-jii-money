/**
 * 거래가 바뀌면 다시 읽어야 하는 쿼리 키의 첫 요소. 모두 `[key, familyId, ...]` 형태라
 * `invalidateQueries({ queryKey: [key, familyId] })`로 월·기간 상관없이 무효화된다.
 * 새 화면이 거래에서 파생된 쿼리를 만들면 여기에 추가한다.
 */
export const TRANSACTION_DERIVED_QUERY_KEYS = [
  "transactions",
  "summary",
  "transactionHistory",
  "savingsHistory",
] as const;

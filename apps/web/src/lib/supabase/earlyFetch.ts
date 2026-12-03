/**
 * 다른 조회의 결과를 기다리지 않고 먼저 보내 둔 요청 묶음.
 *
 * 각 요청은 `take()`로 한 번만 꺼낼 수 있다. 꺼낸 뒤에는 `null`이 나오므로
 * 이후의 재조회(invalidate, 리페치)는 호출자가 평소 경로로 보내게 된다.
 * 먼저 보낸 요청이 실패해도 `null`로 바뀌어, 호출자가 평소 경로로 다시 시도할 수 있다.
 */
export function createEarlyFetch<T extends Record<string, Promise<unknown>>>(
  requests: T,
) {
  const pending = new Map<keyof T, Promise<unknown>>();
  for (const key of Object.keys(requests) as (keyof T)[]) {
    pending.set(
      key,
      requests[key].catch(() => null),
    );
  }

  return {
    take<K extends keyof T>(key: K): Promise<Awaited<T[K]> | null> {
      const request = pending.get(key);
      pending.delete(key);
      return (request ?? Promise.resolve(null)) as Promise<Awaited<
        T[K]
      > | null>;
    },
  };
}

/**
 * 첫 화면의 먼저 보내기를 문서 로드당 한 번으로 묶어 두는 모듈 슬롯.
 *
 * `useState` 초기화 함수는 커밋되지 못하고 버려진 렌더에서 다시 실행될 수 있어(운영 빌드에서도),
 * 거기서 요청을 만들면 같은 요청이 두 벌 나간다. 그래서 커밋 전에는 만들어 둔 묶음을 재사용하고,
 * 커밋된 뒤(`markEarlyFetchDone`)에는 다시는 만들지도 재사용하지도 않는다.
 * 로그아웃 후 같은 문서에서 재로그인해 페이지가 다시 마운트돼도 이전 계정의 묶음이 쓰이지 않는다.
 */
let slotBundle: unknown = null;
let slotDone = false;

export function acquireEarlyBundle<B>(create: () => B): B | null {
  if (slotDone) return null;
  if (slotBundle === null) slotBundle = create();
  return slotBundle as B;
}

export function markEarlyFetchDone() {
  slotDone = true;
  slotBundle = null;
}

/** 테스트 전용. 슬롯을 문서 로드 직후 상태로 되돌린다. */
export function resetEarlyFetchSlot() {
  slotBundle = null;
  slotDone = false;
}

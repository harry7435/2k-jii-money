/** Supabase 프로젝트 API 설정 Max rows의 기본값. `queries.ts`의 다월 조회가 이 크기로 나눠 받는다. */
export const PAGE_SIZE = 1000;

/**
 * 한 번에 최대 `pageSize`행씩 받아 전부 이어 붙인다.
 *
 * - Supabase의 Max rows(기본 1000)는 서버 상한이라 `.range(0, 19999)`처럼 크게 줘도
 *   1000행을 넘지 못한다. 넘는 행은 조용히 잘려 나가므로 페이지를 나눠 받아야 한다.
 * - `pageSize`는 그 상한 이하여야 한다. 상한보다 크면 첫 페이지가 `pageSize`보다 적게
 *   와서 첫 페이지에서 멈춘다.
 * - 페이지 사이에 순서가 흔들리면 행이 겹치거나 빠진다. 호출자는 유일한 tie-breaker(`id`)까지
 *   정렬해야 한다.
 * - `fetchPage`는 호출마다 쿼리 빌더를 새로 만들어야 한다(빌더는 한 번만 쓸 수 있다).
 */
export async function fetchAllPages<T>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = PAGE_SIZE,
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw error;
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) return all;
  }
}

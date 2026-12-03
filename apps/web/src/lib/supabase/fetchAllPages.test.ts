import { describe, it, expect } from "vitest";
import { fetchAllPages } from "./fetchAllPages";

function fakeSource(rows: number[]) {
  const calls: Array<[number, number]> = [];
  const fetchPage = async (from: number, to: number) => {
    calls.push([from, to]);
    return { data: rows.slice(from, to + 1), error: null };
  };
  return { calls, fetchPage };
}

describe("fetchAllPages", () => {
  it("행이 0개면 빈 배열", async () => {
    const { calls, fetchPage } = fakeSource([]);
    expect(await fetchAllPages(fetchPage, 3)).toEqual([]);
    expect(calls).toEqual([[0, 2]]);
  });

  it("한 페이지보다 적으면 한 번만 요청", async () => {
    const { calls, fetchPage } = fakeSource([1, 2]);
    expect(await fetchAllPages(fetchPage, 3)).toEqual([1, 2]);
    expect(calls).toEqual([[0, 2]]);
  });

  it("정확히 한 페이지면 다음 페이지를 한 번 더 요청해 0행을 확인", async () => {
    const { calls, fetchPage } = fakeSource([1, 2, 3]);
    expect(await fetchAllPages(fetchPage, 3)).toEqual([1, 2, 3]);
    expect(calls).toEqual([
      [0, 2],
      [3, 5],
    ]);
  });

  it("여러 페이지를 이어 붙인다", async () => {
    const rows = [1, 2, 3, 4, 5, 6, 7];
    const { calls, fetchPage } = fakeSource(rows);
    expect(await fetchAllPages(fetchPage, 3)).toEqual(rows);
    expect(calls).toEqual([
      [0, 2],
      [3, 5],
      [6, 8],
    ]);
  });

  it("data가 null이면 거기서 멈춘다", async () => {
    const result = await fetchAllPages<number>(
      async () => ({ data: null, error: null }),
      3,
    );
    expect(result).toEqual([]);
  });

  it("두 번째 페이지에서 오류가 나면 그 오류로 reject", async () => {
    const err = new Error("boom");
    let n = 0;
    const fetchPage = async () =>
      n++ === 0
        ? { data: [1, 2, 3], error: null }
        : { data: null, error: err };
    await expect(fetchAllPages(fetchPage, 3)).rejects.toBe(err);
  });
});

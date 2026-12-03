import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireEarlyBundle,
  createEarlyFetch,
  markEarlyFetchDone,
  resetEarlyFetchSlot,
} from "./earlyFetch";

describe("createEarlyFetch", () => {
  it("먼저 보낸 요청의 결과를 돌려준다", async () => {
    const early = createEarlyFetch({ a: Promise.resolve([1, 2]) });
    expect(await early.take("a")).toEqual([1, 2]);
  });

  it("한 번 꺼낸 요청은 다시 꺼내면 null이다", async () => {
    const early = createEarlyFetch({ a: Promise.resolve("x") });
    await early.take("a");
    expect(await early.take("a")).toBeNull();
  });

  it("요청이 실패하면 null로 바뀐다", async () => {
    const early = createEarlyFetch({ a: Promise.reject(new Error("boom")) });
    expect(await early.take("a")).toBeNull();
  });

  it("키마다 따로 꺼낸다", async () => {
    const early = createEarlyFetch({
      a: Promise.resolve(1),
      b: Promise.resolve(2),
    });
    expect(await early.take("a")).toBe(1);
    expect(await early.take("b")).toBe(2);
  });
});

describe("early fetch 슬롯", () => {
  beforeEach(() => resetEarlyFetchSlot());

  it("완료 전 두 번째 획득은 같은 묶음을 재사용하고 팩토리를 다시 부르지 않는다", () => {
    const create = vi.fn(() => ({ id: 1 }));
    const first = acquireEarlyBundle(create);
    const second = acquireEarlyBundle(create);
    expect(second).toBe(first);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("완료 뒤에는 null이고 팩토리를 부르지 않는다", () => {
    markEarlyFetchDone();
    const create = vi.fn(() => ({ id: 1 }));
    expect(acquireEarlyBundle(create)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("묶음을 만든 뒤 완료 처리하면 이후 획득은 null이다", () => {
    acquireEarlyBundle(() => ({ id: 1 }));
    markEarlyFetchDone();
    const create = vi.fn(() => ({ id: 2 }));
    expect(acquireEarlyBundle(create)).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});

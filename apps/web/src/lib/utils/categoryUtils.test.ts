import { describe, expect, it } from "vitest";
import type { Category } from "@2k-jii-money/supabase-types";
import {
  getCategoryIdsWithDescendants,
  isExpenseMiddleCategory,
} from "./categoryUtils";

function cat(id: string, parentId: string | null): Category {
  return { id, parent_id: parentId } as Category;
}

describe("getCategoryIdsWithDescendants", () => {
  const categories = [
    cat("major", null),
    cat("middle-a", "major"),
    cat("middle-b", "major"),
    cat("sub-a1", "middle-a"),
    cat("sub-a2", "middle-a"),
    cat("sub-b1", "middle-b"),
  ];

  it("하위가 없으면 자기 자신만 돌려준다", () => {
    expect(getCategoryIdsWithDescendants(categories, "sub-a1")).toEqual([
      "sub-a1",
    ]);
  });

  it("중분류는 자신과 소분류를 돌려준다", () => {
    expect(
      getCategoryIdsWithDescendants(categories, "middle-a").sort(),
    ).toEqual(["middle-a", "sub-a1", "sub-a2"]);
  });

  it("여러 단계 아래까지 모두 포함한다", () => {
    expect(getCategoryIdsWithDescendants(categories, "major")).toHaveLength(6);
  });

  it("다른 가지의 카테고리는 포함하지 않는다", () => {
    expect(getCategoryIdsWithDescendants(categories, "middle-a")).not.toContain(
      "sub-b1",
    );
  });
});

describe("isExpenseMiddleCategory", () => {
  function node(
    id: string,
    parentId: string | null,
    level: number,
    name: string,
  ): Category {
    return { id, parent_id: parentId, level, name } as Category;
  }

  const categories = [
    node("exp", null, 1, "지출"),
    node("inc", null, 1, "수입"),
    node("sav", null, 1, "저축"),
    node("exp-mid", "exp", 2, "주거"),
    node("inc-mid", "inc", 2, "급여"),
    node("sav-mid", "sav", 2, "적금"),
    node("exp-sub", "exp-mid", 3, "월세"),
    node("orphan", "nowhere", 2, "고아"),
  ];
  const byId = (id: string) => categories.find((c) => c.id === id)!;

  it("지출 중분류는 true", () => {
    expect(isExpenseMiddleCategory(byId("exp-mid"), categories)).toBe(true);
  });

  it("수입·저축 중분류는 false", () => {
    expect(isExpenseMiddleCategory(byId("inc-mid"), categories)).toBe(false);
    expect(isExpenseMiddleCategory(byId("sav-mid"), categories)).toBe(false);
  });

  it("지출 아래 소분류는 false", () => {
    expect(isExpenseMiddleCategory(byId("exp-sub"), categories)).toBe(false);
  });

  it("대분류는 false", () => {
    expect(isExpenseMiddleCategory(byId("exp"), categories)).toBe(false);
  });

  it("상위가 없으면 false", () => {
    expect(isExpenseMiddleCategory(byId("orphan"), categories)).toBe(false);
  });
});

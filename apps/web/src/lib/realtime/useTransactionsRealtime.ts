"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/src/lib/supabase/client";
import { TRANSACTION_DERIVED_QUERY_KEYS } from "@/src/lib/constants/queryKeys";

/**
 * 다른 가족이 거래를 추가·수정·삭제하면 화면을 바로 갱신한다. 페이로드는 쓰지 않고 무효화만 한다.
 *
 * - INSERT·UPDATE는 RLS를 따르고 family_id 필터도 걸린다
 * - DELETE는 Supabase가 필터·RLS를 적용하지 않고 기본 키만 보낸다. 그래서 필터 없이 받고,
 *   다른 가족의 삭제에도 무효화가 한 번 일어난다(무해한 재조회)
 * - 내가 저장해서 생긴 이벤트도 거르지 않는다. 무효화가 한 번 더 일어날 뿐이다
 * - 끊겼다 다시 붙는 사이의 변경은 React Query의 refetchOnWindowFocus가 메운다
 */
export function useTransactionsRealtime(familyId: string | undefined) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!familyId) return;
    const supabase = createClient();

    const invalidate = () => {
      for (const key of TRANSACTION_DERIVED_QUERY_KEYS) {
        qc.invalidateQueries({ queryKey: [key, familyId] });
      }
    };
    const filter = `family_id=eq.${familyId}`;

    const channel = supabase
      .channel(`transactions:${familyId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "transactions", filter },
        invalidate,
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "transactions", filter },
        invalidate,
      )
      .on(
        "postgres_changes",
        { event: "DELETE", schema: "public", table: "transactions" },
        invalidate,
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [familyId, qc]);
}

import "server-only";
import { createClient } from "@supabase/supabase-js";

/**
 * RLS를 우회하는 service role 클라이언트. /api/push/dispatch 전용이다.
 * 이 키가 클라이언트 번들에 들어가면 모든 가족의 데이터가 열린다 — server-only가 빌드에서 막는다.
 */
export function createAdminClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

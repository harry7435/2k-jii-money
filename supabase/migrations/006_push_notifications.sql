-- 006: 가족 내역 추가 알림 (Web Push) + transactions Realtime
-- 설계: docs/superpowers/specs/2026-12-02-family-push-notifications-design.md
--
-- 적용 전 준비 (README 참조):
--   Vault에 push_dispatch_url, push_dispatch_secret 등록
--   Vercel에 PUSH_DISPATCH_SECRET 등 환경변수 등록

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- ─── 기기별 푸시 구독 ───────────────────────────────────────────────────────
-- endpoint와 키를 알면 그 기기로 푸시를 보낼 수 있으므로, 가족 단위가 아니라
-- 본인 단위로만 보이게 한다. 저장은 save_push_subscription RPC 전담.
CREATE TABLE push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  family_id UUID NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_push_subscriptions_family ON push_subscriptions(family_id);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_subscriptions FROM anon, authenticated;
GRANT SELECT, DELETE ON push_subscriptions TO authenticated;
CREATE POLICY "own subscriptions select" ON push_subscriptions
  FOR SELECT TO authenticated
  USING (member_id IN (SELECT id FROM members WHERE user_id = auth.uid()));
CREATE POLICY "own subscriptions delete" ON push_subscriptions
  FOR DELETE TO authenticated
  USING (member_id IN (SELECT id FROM members WHERE user_id = auth.uid()));

-- 같은 브라우저에서 계정을 바꿔 구독하면 endpoint가 같다. 클라이언트 upsert는
-- 기존 행이 남의 것이라 RLS USING에 막히므로, 소유자 이전을 여기서 한다.
CREATE OR REPLACE FUNCTION save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_member members;
BEGIN
  SELECT * INTO v_member FROM members WHERE user_id = auth.uid();
  IF v_member.id IS NULL THEN
    RAISE EXCEPTION 'not a family member';
  END IF;
  IF coalesce(p_endpoint, '') !~ '^https://'
     OR coalesce(p_p256dh, '') = ''
     OR coalesce(p_auth, '') = '' THEN
    RAISE EXCEPTION 'invalid push subscription';
  END IF;

  INSERT INTO push_subscriptions (member_id, family_id, endpoint, p256dh, auth)
  VALUES (v_member.id, v_member.family_id, p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE
    SET member_id = EXCLUDED.member_id,
        family_id = EXCLUDED.family_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        created_at = now();
END;
$$;

REVOKE EXECUTE ON FUNCTION save_push_subscription(text, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION save_push_subscription(text, text, text) TO authenticated;

-- ─── 묶음 발송 ──────────────────────────────────────────────────────────────
-- 입력자별로 "이 시각까지 추가된 거래는 알림 완료"를 기록한다.
-- transactions.member_id가 곧 입력자라 대기열 테이블·트리거 없이 묶음을 계산한다.
CREATE TABLE push_notify_cursor (
  member_id UUID PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  last_notified_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE push_notify_cursor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON push_notify_cursor FROM anon, authenticated;

-- 묶음 계산이 입력자별 created_at 범위를 훑는다
CREATE INDEX IF NOT EXISTS idx_transactions_member_created
  ON transactions(member_id, created_at);

-- 마지막 추가가 2분 이상 지난 입력자별 묶음을 돌려주고 커서를 옮긴다.
-- 2분 이상 묵은 거래만 다루므로 커서를 옮기는 순간 새로 들어오는 거래와 겹치지 않는다.
CREATE OR REPLACE FUNCTION collect_push_batches()
RETURNS TABLE (family_id uuid, member_id uuid, nickname text, count integer)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  -- 커서가 없는 멤버(기능 도입 직후·신규 가입)는 지금부터 센다.
  -- 그래야 과거 거래 전체가 한꺼번에 알림으로 나가지 않는다.
  INSERT INTO push_notify_cursor (member_id, last_notified_at)
  SELECT m.id, now() FROM members m
  ON CONFLICT (member_id) DO NOTHING;

  RETURN QUERY
  WITH pending AS (
    SELECT t.member_id,
           t.family_id,
           count(*)::integer AS cnt,
           max(t.created_at) AS last_at
    FROM transactions t
    JOIN push_notify_cursor c ON c.member_id = t.member_id
    WHERE t.created_at > c.last_notified_at
    GROUP BY t.member_id, t.family_id
    HAVING max(t.created_at) <= now() - interval '2 minutes'
  ),
  moved AS (
    UPDATE push_notify_cursor c
    SET last_notified_at = p.last_at
    FROM pending p
    WHERE c.member_id = p.member_id
    RETURNING c.member_id
  )
  SELECT p.family_id, p.member_id, m.nickname::text, p.cnt
  FROM pending p
  JOIN moved mv ON mv.member_id = p.member_id
  JOIN members m ON m.id = p.member_id;
END;
$$;

-- pg_cron이 1분마다 부른다. Vault 값이 없으면 커서를 건드리지 않고 끝낸다.
CREATE OR REPLACE FUNCTION dispatch_push_batches() RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_url text;
  v_secret text;
  v_batches jsonb;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets WHERE name = 'push_dispatch_url';
  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets WHERE name = 'push_dispatch_secret';
  IF v_url IS NULL OR v_secret IS NULL THEN
    RAISE WARNING 'push dispatch: vault secrets missing';
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb)
    INTO v_batches
    FROM collect_push_batches() b;
  IF jsonb_array_length(v_batches) = 0 THEN
    RETURN;
  END IF;

  -- 재시도하지 않는다. 커서는 이미 옮겨졌으므로 실패하면 그 알림은 빠진다.
  PERFORM net.http_post(
    url := v_url,
    body := jsonb_build_object('batches', v_batches),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', v_secret
    ),
    timeout_milliseconds := 10000
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION collect_push_batches() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION dispatch_push_batches() FROM public, anon, authenticated;

-- 같은 이름으로 다시 부르면 기존 작업을 갱신한다
SELECT cron.schedule(
  'push-dispatch',
  '* * * * *',
  $$SELECT public.dispatch_push_batches()$$
);

-- 1분마다 도는 작업이라 cron.job_run_details가 하루 1,440행씩 쌓인다. 3일치만 남긴다
SELECT cron.schedule(
  'push-dispatch-log-cleanup',
  '0 3 * * *',
  $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '3 days'$$
);

-- ─── Realtime ───────────────────────────────────────────────────────────────
-- schema.sql로 만든 프로젝트에는 이미 들어 있다. 두 번 넣으면 오류라 확인 후 추가.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE transactions;
  END IF;
END;
$$;

-- 007: 푸시를 묶음(cron) 대신 거래 INSERT 즉시 발송으로 바꾸고, 1건이면 분류·금액을 함께 보낸다
-- 적용 순서: 새 /api/push/dispatch(events 형식)를 먼저 배포한 뒤 이 파일을 적용한다.
--   반대 순서면 그 사이 요청이 400으로 거부되어 해당 알림이 빠진다.

-- ─── 묶음 발송 제거 ─────────────────────────────────────────────────────────
-- 이름이 없으면 오류가 나는 cron.unschedule(text) 대신 jobid로 지우고,
-- pg_cron이 없는 프로젝트에서도 실패하지 않게 cron.job 존재를 먼저 확인한다
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job
    WHERE jobname IN ('push-dispatch', 'push-dispatch-log-cleanup');
  END IF;
END $$;

DROP FUNCTION IF EXISTS dispatch_push_batches();
DROP FUNCTION IF EXISTS collect_push_batches();
DROP TABLE IF EXISTS push_notify_cursor;
DROP INDEX IF EXISTS idx_transactions_member_created;

-- ─── 즉시 발송 트리거 ───────────────────────────────────────────────────────
-- 문장 단위 트리거: 한 INSERT 문(샘플 데이터 일괄 입력 등)은 입력자별로 알림 하나로 묶인다.
-- pg_net은 커밋 후에만 요청을 보내므로 롤백된 INSERT는 알림도 나가지 않는다.
CREATE OR REPLACE FUNCTION notify_push_on_transaction_insert() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_url text;
  v_secret text;
  v_events jsonb;
BEGIN
  -- 알림 실패가 거래 저장을 막으면 안 된다. 어떤 오류든 경고만 남기고 넘어간다.
  BEGIN
    SELECT decrypted_secret INTO v_url
      FROM vault.decrypted_secrets WHERE name = 'push_dispatch_url';
    SELECT decrypted_secret INTO v_secret
      FROM vault.decrypted_secrets WHERE name = 'push_dispatch_secret';
    IF v_url IS NULL OR v_secret IS NULL THEN
      RETURN NULL;
    END IF;

    WITH grouped AS (
      SELECT n.family_id, n.member_id, count(*)::integer AS cnt, min(n.id::text) AS one_id
      FROM new_rows n
      GROUP BY n.family_id, n.member_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'family_id', g.family_id,
      'member_id', g.member_id,
      'nickname', m.nickname,
      'count', g.cnt,
      'item', CASE WHEN g.cnt = 1 THEN jsonb_build_object(
        'type', t.type,
        'amount', t.amount,
        -- 대분류(수입/지출/저축)는 type으로 이미 드러나므로 중분류부터 쓴다
        'category', CASE
          WHEN c.level = 3 THEN p.name || ' > ' || c.name
          WHEN c.level = 2 THEN c.name
          ELSE NULL
        END
      ) END
    )), '[]'::jsonb)
    INTO v_events
    FROM grouped g
    JOIN members m ON m.id = g.member_id
    LEFT JOIN new_rows t ON t.id::text = g.one_id
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN categories p ON p.id = c.parent_id;

    IF jsonb_array_length(v_events) = 0 THEN
      RETURN NULL;
    END IF;

    PERFORM net.http_post(
      url := v_url,
      body := jsonb_build_object('events', v_events),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', v_secret
      ),
      timeout_milliseconds := 10000
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'push notify failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION notify_push_on_transaction_insert() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS transactions_push_notify ON transactions;
CREATE TRIGGER transactions_push_notify
  AFTER INSERT ON transactions
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION notify_push_on_transaction_insert();

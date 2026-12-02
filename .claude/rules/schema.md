# DB 스키마 특이사항

## members 테이블

| 컬럼      | 타입      | 비고                                                            |
| --------- | --------- | --------------------------------------------------------------- |
| `user_id` | `UUID FK` | `auth.users` 참조, `UNIQUE`, nullable. **`ON DELETE SET NULL`** |

`ON DELETE CASCADE`가 아닌 이유가 중요하다. CASCADE면 계정 삭제 → 멤버 삭제 →
`transactions.member_id` CASCADE로 이어져 **그 사람이 입력한 모든 거래가 사라진다.**
가족 공유 가계부에서는 명백히 잘못된 동작이라 `SET NULL`로 둔다.

## family_invites 테이블

가족 참여용 초대 토큰. 6자리 가족 코드(`families.family_code`)를 대체했으며 해당 컬럼은 제거됨.

| 컬럼         | 타입          | 비고                                              |
| ------------ | ------------- | ------------------------------------------------- |
| `token`      | `TEXT UNIQUE` | `gen_random_bytes(24)` → URL-safe base64. 192비트 |
| `expires_at` | `TIMESTAMPTZ` | 기본 발급 시점 + 7일                              |
| `max_uses`   | `INTEGER`     | 기본 1                                            |
| `used_count` | `INTEGER`     | 사용 시 증가                                      |

발급·사용은 RPC 전담이며, 테이블에는 SELECT 정책만 있다.

## RPC 함수

모두 `SECURITY DEFINER`, `authenticated`에만 `GRANT EXECUTE`.

| 함수                                     | 용도                                       |
| ---------------------------------------- | ------------------------------------------ |
| `my_family_id()`                         | RLS 정책 전체가 쓰는 기준값                |
| `create_family(p_nickname)`              | 가족 + 본인 멤버를 한 트랜잭션으로 생성    |
| `create_invite()`                        | 초대 토큰 발급                             |
| `join_family_by_invite(p_token, p_nick)` | 토큰 검증 후 멤버 등록 (`FOR UPDATE` 잠금) |
| `reset_family_data()`                    | 거래·예산·자산·월별메모 전체 삭제          |
| `save_push_subscription(p_endpoint, p_p256dh, p_auth)` | 푸시 구독 저장. 같은 endpoint면 호출자 소유로 옮긴다 |

`collect_push_batches()`·`dispatch_push_batches()`도 `SECURITY DEFINER`지만 `pg_cron` 전용이라 어떤 역할에도 `EXECUTE`를 주지 않는다.

설계 근거는 `docs/superpowers/specs/2026-08-05-web-auth-rls-design.md` 참조.

## transactions 테이블

| 컬럼                | 타입         | 비고                                                                            |
| ------------------- | ------------ | ------------------------------------------------------------------------------- |
| `time`              | `VARCHAR(5)` | `HH:mm` 형식, nullable. 사용자가 직접 입력한 시간. 없으면 `created_at`으로 폴백 |
| `type`              | `CHECK`      | `'income' \| 'expense' \| 'savings'`                                            |
| `amount`            | `INTEGER`    | `income`/`expense`는 양수만. `savings`는 0이 아닌 정수(음수 = 저축 인출)        |
| `evaluation`        | `VARCHAR`    | `'consumption' \| 'waste' \| 'investment' \| null`. 지출 타입에만 사용          |
| `payment_source_id` | `UUID FK`    | `payment_sources` 테이블 참조, nullable                                         |
| `category_id`       | `UUID FK`    | 항상 가장 구체적인 레벨(소분류 또는 중분류) ID 저장                             |

## payment_sources 테이블

가족별 결제 수단 (신용카드, 상품권, 현금 등). `sort_order`로 순서 관리.

## monthly_notes 테이블

월별 특이사항 메모. `(family_id, year_month)` unique key로 가족당 월 1행.
저장은 upsert(`onConflict: 'family_id,year_month'`) 방식 사용.

| 컬럼         | 타입         | 비고                        |
| ------------ | ------------ | --------------------------- |
| `family_id`  | `UUID FK`    | families 참조               |
| `year_month` | `VARCHAR(7)` | `YYYY-MM` 형식              |
| `content`    | `TEXT`       | 빈 문자열 허용, 기본값 `''` |

## push_subscriptions 테이블

기기별 Web Push 구독 (멤버 1 : 기기 N). **RLS가 가족 단위가 아니라 본인 단위다** — endpoint와 키를 알면
그 기기로 푸시를 보낼 수 있어서 같은 가족에게도 보이지 않게 한다. 클라이언트는 본인 행 SELECT·DELETE만,
저장은 `save_push_subscription` RPC 전담(같은 브라우저에서 계정을 바꾸면 endpoint가 같아 소유자를 옮겨야 하는데,
클라이언트 upsert는 RLS에 막힌다).

## push_notify_cursor 테이블

`(member_id PK, last_notified_at)`. 입력자별로 어디까지 알렸는지 기록한다. 클라이언트 권한 없음.
`collect_push_batches()`가 마지막 추가 후 2분 지난 묶음을 골라 커서를 옮긴다. 커서가 없는 멤버는 `now()`로
시작해 과거 거래가 한꺼번에 알림으로 나가지 않는다.

### 묶음 발송 수동 검증 (SQL Editor)

SQL Editor에서 여러 문장을 실행하면 마지막 결과만 보이므로 하나의 `DO` 블록으로 검증한다.
기대와 다르면 `FAIL n`으로 멈추고, 모두 맞으면 `ALL PASSED` 예외로 끝나 테스트 데이터가 롤백된다 — 이 오류가 정상이다.
2026-12-02 운영 DB에서 통과 확인.

```sql
do $verify$
declare
  v_member uuid;
  v_family uuid;
  v_category uuid;
  n int;
begin
  select id, family_id into v_member, v_family
    from members where user_id is not null limit 1;
  select id into v_category
    from categories where family_id = v_family and level = 2 limit 1;

  perform * from collect_push_batches();
  update push_notify_cursor
    set last_notified_at = now() - interval '10 minutes'
    where member_id = v_member;

  insert into transactions (id, family_id, member_id, category_id, type, amount, date, created_at)
  values (gen_random_uuid(), v_family, v_member, v_category, 'expense', 1000, current_date, now() - interval '3 minutes');
  select count(*) into n from collect_push_batches() b where b.member_id = v_member and b.count = 1;
  if n <> 1 then
    raise exception 'FAIL 1: batch older than 2 minutes was not returned (n=%)', n;
  end if;

  select count(*) into n from collect_push_batches() b where b.member_id = v_member;
  if n <> 0 then
    raise exception 'FAIL 2: same batch returned twice (n=%)', n;
  end if;

  insert into transactions (id, family_id, member_id, category_id, type, amount, date, created_at)
  values (gen_random_uuid(), v_family, v_member, v_category, 'expense', 1000, current_date, now() - interval '1 minute');
  select count(*) into n from collect_push_batches() b where b.member_id = v_member;
  if n <> 0 then
    raise exception 'FAIL 3: transaction younger than 2 minutes was batched (n=%)', n;
  end if;

  raise exception 'ALL PASSED (this error is intentional so the test rows are rolled back)';
end;
$verify$;
```

`FAIL 1`에서 n이 2 이상이면 최근 10분 안에 그 멤버의 실제 거래가 있는 경우라 몇 분 뒤 다시 실행한다.

cron 확인: `select jobname, schedule, active from cron.job;` 와 `select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;` 를 실행한다. 두 작업 모두 active이고 실행 기록이 매분 `succeeded`면 정상이다. `return_message`의 `1 row`는 정상이다.


## 마이그레이션 파일

`supabase/migrations/` 디렉토리에 순번 관리:

- `001_hierarchical_categories.sql` — 카테고리 3단계 계층 구조, payment_sources 테이블 추가
- `002_add_time_to_transactions.sql` — `time VARCHAR(5)` 컬럼 추가
- `003_allow_negative_savings.sql` — `savings` 타입에 한해 `amount` 음수 허용 (저축 인출)
- `003_asset_snapshots.sql` — asset_accounts, asset_snapshots 테이블 추가
- `004_monthly_notes.sql` — monthly_notes 테이블 추가
- `005_auth_and_rls.sql` — Supabase Auth 도입. `members.user_id`, `family_invites`, RPC 함수 추가. `anon` 권한 회수 후 `authenticated` 기반 RLS로 교체. `families.family_code` 제거
- `006_push_notifications.sql` — `push_subscriptions`·`push_notify_cursor`, `save_push_subscription` RPC, `pg_cron`(1분)이 `dispatch_push_batches()`로 `/api/push/dispatch` 호출. URL·시크릿은 Vault. `transactions` Realtime publication 보장

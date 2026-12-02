# 가족 내역 추가 알림 (Web Push + Realtime) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 가족 중 누군가 내역을 추가하면 다른 가족에게 Web Push 알림을 묶어서 보내고, 앱을 열어 둔 동안에는 Realtime으로 목록을 즉시 갱신한다.

**Architecture:** `pg_cron`이 1분마다 `dispatch_push_batches()`를 돌려 "2분 이상 조용한 입력자별 묶음"을 찾고 커서를 옮긴 뒤, 묶음이 있을 때만 `pg_net`으로 Next.js `/api/push/dispatch`를 호출한다. 라우트는 service role로 받는 사람 구독을 조회해 `web-push`로 보낸다. 클라이언트는 최소 service worker + 설정 화면 토글로 구독하고, `app/home/layout.tsx`에서 `transactions` Realtime을 구독해 쿼리를 무효화한다.

**Tech Stack:** Next.js 16 App Router, Supabase (Postgres, `pg_cron`, `pg_net`, Vault, Realtime), `web-push`, TanStack React Query v5, vitest

**Spec:** `docs/superpowers/specs/2026-12-02-family-push-notifications-design.md`

## Global Constraints

- 푸시 알림 대상은 거래 **추가(INSERT)** 만. 수정·삭제는 Realtime 갱신만
- 묶음 기준: 입력자의 마지막 추가가 **2분** 이상 지났을 때 한 번 발송
- 입력자 본인에게는 보내지 않는다
- 푸시 내용: `{ title: "우리집 가계부", body: "{nickname}님이 내역 {count}건을 추가했어요", url: "/home/transactions" }` — 금액·메모·카테고리 금지
- 발송 실패 재시도 없음 (중복보다 누락)
- 비밀 값(도메인·시크릿)은 마이그레이션·코드에 하드코딩 금지. DB는 Vault, 앱은 환경변수
- `SECURITY DEFINER` 함수는 `SET search_path = public, pg_temp`, `REVOKE EXECUTE ... FROM public`(+ `anon`) 후 필요한 역할에만 GRANT. Supabase는 새 함수에 `anon`·`authenticated` 실행 권한을 기본으로 주므로 명시적으로 회수한다
- 클라이언트 DB 호출은 `src/lib/supabase/queries.ts`에 두고 `(supabase as any)` 캐스팅 패턴을 따른다
- service role 클라이언트(`src/lib/supabase/admin.ts`)는 `/api/push/dispatch`에서만 import
- 버튼에 `cursor-pointer`를 붙이지 않는다 (`globals.css` base 규칙이 처리)
- 커밋 메시지에 `Co-Authored-By` 트레일러를 넣지 않는다
- 테스트: `apps/web`에서 `pnpm test:run`. vitest `environment: "node"`, `src/**/*.test.ts`만 수집
- 이 작업자는 `.env*` 파일을 읽거나 수정할 수 없다. 환경변수 값은 사용자가 넣는다

## Review Focus

1. **임의 endpoint 등록(SSRF)** — 가족 멤버가 `https://내부주소/...`를 endpoint로 저장하면 서버가 그 주소로 POST한다. 알려진 푸시 서비스 호스트만 발송해야 한다 → Task 2 `isAllowedPushEndpoint` 테스트
2. **시크릿 미설정·빈 문자열** — `PUSH_DISPATCH_SECRET`이 비어 있을 때 헤더도 비어 있으면 통과해 버리면 안 된다 → Task 2 `isAuthorizedDispatch` 테스트
3. **입력자 본인 수신** — 쿼리 필터가 빠지거나 바뀌어도 본인에게 가지 않아야 한다 → Task 2 `dispatchBatches`가 `member_id`로 한 번 더 거른다. 테스트 포함
4. **구독 하나의 실패가 나머지를 막음** — 한 기기 발송·삭제 실패나 한 묶음의 조회 실패가 다른 기기·묶음 발송을 멈추면 안 된다 → Task 2 테스트
5. **iOS 사파리 탭에서 "지원 안 함"으로 보임** — iOS 사파리 탭에는 `PushManager`가 없어서 "홈 화면에 추가" 안내가 나와야 할 자리에 "지원 안 함"이 나오기 쉽다 → Task 3 `getPushSupportState` 순서 테스트

---

## File Structure

| 파일                                                                       | 책임                                                            |
| -------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `supabase/migrations/006_push_notifications.sql` (신규)                    | 테이블 2개, RPC, 수집·발송 함수, cron, publication              |
| `supabase/schema.sql` (수정)                                               | 006 내용을 단일 진실 공급원에 반영                              |
| `apps/web/src/lib/push/dispatch.ts` (신규)                                 | 서버 발송 순수 로직: 페이로드·인가·검증·발송 루프 (의존성 주입) |
| `apps/web/src/lib/push/dispatch.test.ts` (신규)                            | 위 테스트                                                       |
| `apps/web/src/lib/supabase/admin.ts` (신규)                                | service role 클라이언트 (`server-only`)                         |
| `apps/web/app/api/push/dispatch/route.ts` (신규)                           | 인가 → 파싱 → `dispatchBatches`에 실제 의존성 연결              |
| `apps/web/src/lib/push/support.ts` (신규)                                  | 브라우저 지원 상태 판정, VAPID 키 디코딩 (순수)                 |
| `apps/web/src/lib/push/support.test.ts` (신규)                             | 위 테스트                                                       |
| `apps/web/src/lib/push/client.ts` (신규)                                   | 브라우저 API 호출: SW 등록, 구독·해제, 환경 읽기                |
| `apps/web/public/sw.js` (신규)                                             | push / notificationclick                                        |
| `apps/web/proxy.ts` (수정)                                                 | matcher에서 `sw.js` 제외                                        |
| `apps/web/src/lib/supabase/queries.ts` (수정)                              | `savePushSubscription`, `deletePushSubscription`                |
| `apps/web/src/components/settings/PushNotificationSection.tsx` (신규)      | 설정 화면 토글 UI                                               |
| `apps/web/app/home/settings/page.tsx` (수정)                               | 섹션 배치, 로그아웃 시 구독 해제, 무효화 키 상수 사용           |
| `apps/web/src/lib/constants/queryKeys.ts` (신규)                           | 거래에서 파생된 쿼리 키 목록                                    |
| `apps/web/src/lib/realtime/useTransactionsRealtime.ts` (신규)              | Realtime 구독 훅                                                |
| `apps/web/app/home/layout.tsx` (수정)                                      | 훅 호출                                                         |
| `.claude/rules/schema.md`, `.claude/rules/supabase.md`, `README.md` (수정) | 문서                                                            |

---

### Task 1: DB 마이그레이션 006

**Files:**

- Create: `supabase/migrations/006_push_notifications.sql`
- Modify: `supabase/schema.sql` (끝의 `-- ─── 실시간 구독` 블록 앞에 추가)
- Modify: `.claude/rules/schema.md`

**Interfaces:**

- Produces:
  - 테이블 `push_subscriptions(id uuid, member_id uuid, family_id uuid, endpoint text unique, p256dh text, auth text, created_at timestamptz)`
  - RPC `save_push_subscription(p_endpoint text, p_p256dh text, p_auth text) returns void` — `authenticated` 실행 가능
  - `collect_push_batches()` 반환 행 `(family_id uuid, member_id uuid, nickname text, count integer)`
  - `dispatch_push_batches()`가 `POST {vault push_dispatch_url}` 에 body `{"batches":[{"family_id","member_id","nickname","count"}]}`, 헤더 `x-push-secret` 으로 보낸다

이 저장소에는 로컬 Postgres 테스트 환경이 없다. SQL은 사용자가 Supabase SQL Editor에서 적용하고 검증한다(Step 4의 절차를 문서로 남긴다).

- [ ] **Step 1: 마이그레이션 파일 작성**

`supabase/migrations/006_push_notifications.sql`:

```sql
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
```

- [ ] **Step 2: `supabase/schema.sql`에 반영**

`schema.sql`은 새 프로젝트에 한 번에 실행하는 단일 진실 공급원이다. Step 1에서 **Realtime 블록을 제외한 전부**(확장 2줄, 두 테이블·인덱스·RLS·정책, 세 함수와 REVOKE/GRANT, `cron.schedule`)를 `-- ─── 실시간 구독 ───` 줄 바로 앞에 `-- ─── 푸시 알림 ───` 구획으로 붙인다. `transactions`는 이미 publication에 있으므로 그 블록은 넣지 않는다. 파일 상단 주석의 마이그레이션 적용 목록이 있으면 006을 추가한다.

- [ ] **Step 3: `.claude/rules/schema.md` 갱신**

`## RPC 함수` 표에 행 추가:

```markdown
| `save_push_subscription(p_endpoint, p_p256dh, p_auth)` | 푸시 구독 저장. 같은 endpoint면 호출자 소유로 옮긴다 |
```

표 아래에 한 줄: `collect_push_batches()`·`dispatch_push_batches()`도 `SECURITY DEFINER`지만 `pg_cron` 전용이라 어떤 역할에도 `EXECUTE`를 주지 않는다.

`## monthly_notes 테이블` 섹션 뒤에 추가:

```markdown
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

`collect_push_batches()`는 커서를 옮기므로 **트랜잭션 안에서 돌리고 ROLLBACK** 한다.

\`\`\`sql
begin;
-- 1) 커서 초기화 직후에는 과거 거래가 나오지 않아야 한다 (빈 결과)
select * from collect_push_batches();
-- 2) 한 멤버 커서를 10분 전으로 돌리고, 그 사이 거래가 없으면 여전히 빈 결과
-- 3분 전 created_at으로 거래를 하나 넣으면 그 멤버 count 1이 나와야 한다
update push_notify_cursor set last_notified_at = now() - interval '10 minutes' where member_id = '<멤버 ID>';
insert into transactions (id, family_id, member_id, category_id, type, amount, date, created_at)
values (gen_random_uuid(), '<가족 ID>', '<멤버 ID>', '<카테고리 ID>', 'expense', 1000, current_date, now() - interval '3 minutes');
select * from collect_push_batches(); -- 1행, count = 1
select * from collect_push_batches(); -- 빈 결과 (한 번만 나온다)
-- 3) 1분 전 거래는 아직 묶음 대상이 아니다
insert into transactions (id, family_id, member_id, category_id, type, amount, date, created_at)
values (gen_random_uuid(), '<가족 ID>', '<멤버 ID>', '<카테고리 ID>', 'expense', 1000, current_date, now() - interval '1 minute');
select * from collect_push_batches(); -- 빈 결과
rollback;
\`\`\`

`now()`는 트랜잭션 시작 시각으로 고정되므로 위 절차는 한 트랜잭션 안에서 결정적이다.
```

(위 블록의 `\`\`\``는 실제 파일에서 백틱 세 개로 쓴다.)

`## 마이그레이션 파일` 목록에 추가:

```markdown
- `006_push_notifications.sql` — `push_subscriptions`·`push_notify_cursor`, `save_push_subscription` RPC, `pg_cron`(1분)이 `dispatch_push_batches()`로 `/api/push/dispatch` 호출. URL·시크릿은 Vault. `transactions` Realtime publication 보장
```

- [ ] **Step 4: 커밋**

```bash
cd /Users/jun2/develop/2k-jii-money
git add supabase/migrations/006_push_notifications.sql supabase/schema.sql .claude/rules/schema.md
git commit -m "feat(db): 푸시 구독 테이블과 묶음 발송 cron 추가"
```

---

### Task 2: 발송 라우트 (`/api/push/dispatch`)

**Files:**

- Create: `apps/web/src/lib/push/dispatch.ts`
- Create: `apps/web/src/lib/push/dispatch.test.ts`
- Create: `apps/web/src/lib/supabase/admin.ts`
- Create: `apps/web/app/api/push/dispatch/route.ts`
- Modify: `apps/web/package.json` (의존성)
- Modify: `README.md`, `.claude/rules/supabase.md`

**Interfaces:**

- Consumes: Task 1의 요청 body `{"batches":[{family_id, member_id, nickname, count}]}`, 헤더 `x-push-secret`, 테이블 `push_subscriptions`
- Produces (`src/lib/push/dispatch.ts`):
  - `type PushBatch = { family_id: string; member_id: string; nickname: string; count: number }`
  - `type PushSubscriptionRow = { id: string; member_id: string; endpoint: string; p256dh: string; auth: string }`
  - `type PushPayload = { title: string; body: string; url: string }`
  - `buildPushPayload(batch: PushBatch): PushPayload`
  - `isExpiredSubscriptionError(err: unknown): boolean`
  - `isAllowedPushEndpoint(endpoint: string): boolean`
  - `isAuthorizedDispatch(header: string | null, secret: string | undefined): boolean`
  - `parseBatches(body: unknown): PushBatch[] | null`
  - `type DispatchDeps`, `dispatchBatches(batches, deps): Promise<DispatchResult>`
  - `createAdminClient()` in `src/lib/supabase/admin.ts`

- [ ] **Step 1: 의존성 설치**

```bash
cd /Users/jun2/develop/2k-jii-money/apps/web
pnpm add web-push server-only
pnpm add -D @types/web-push
```

- [ ] **Step 2: 실패하는 테스트 작성**

`apps/web/src/lib/push/dispatch.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import {
  buildPushPayload,
  dispatchBatches,
  isAllowedPushEndpoint,
  isAuthorizedDispatch,
  isExpiredSubscriptionError,
  parseBatches,
  type DispatchDeps,
  type PushBatch,
  type PushSubscriptionRow,
} from "./dispatch";

const batch: PushBatch = {
  family_id: "fam-1",
  member_id: "actor",
  nickname: "지이",
  count: 3,
};

const sub = (id: string, member_id = "other"): PushSubscriptionRow => ({
  id,
  member_id,
  endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
  p256dh: "p",
  auth: "a",
});

function makeDeps(overrides: Partial<DispatchDeps> = {}): DispatchDeps {
  return {
    fetchRecipients: vi.fn(async () => [sub("s1")]),
    send: vi.fn(async () => {}),
    deleteSubscription: vi.fn(async () => {}),
    logError: vi.fn(),
    ...overrides,
  };
}

describe("buildPushPayload", () => {
  it("닉네임과 건수만 담는다", () => {
    expect(buildPushPayload(batch)).toEqual({
      title: "우리집 가계부",
      body: "지이님이 내역 3건을 추가했어요",
      url: "/home/transactions",
    });
  });
});

describe("isExpiredSubscriptionError", () => {
  it("404와 410만 만료로 본다", () => {
    expect(isExpiredSubscriptionError({ statusCode: 410 })).toBe(true);
    expect(isExpiredSubscriptionError({ statusCode: 404 })).toBe(true);
    expect(isExpiredSubscriptionError({ statusCode: 429 })).toBe(false);
    expect(isExpiredSubscriptionError(new Error("x"))).toBe(false);
    expect(isExpiredSubscriptionError(null)).toBe(false);
  });
});

describe("isAllowedPushEndpoint", () => {
  it("알려진 푸시 서비스만 허용한다", () => {
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"),
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/QGx")).toBe(true);
    expect(
      isAllowedPushEndpoint(
        "https://updates.push.services.mozilla.com/wpush/v2/x",
      ),
    ).toBe(true);
    expect(
      isAllowedPushEndpoint(
        "https://wns2-par02p.notify.windows.com/w/?token=x",
      ),
    ).toBe(true);
  });

  it("내부 주소·http·닮은 도메인은 거부한다", () => {
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest")).toBe(false);
    expect(
      isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"),
    ).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.com/x")).toBe(
      false,
    );
    expect(
      isAllowedPushEndpoint("https://evilpush.apple.com.attacker.io/x"),
    ).toBe(false);
    expect(isAllowedPushEndpoint("not a url")).toBe(false);
  });
});

describe("isAuthorizedDispatch", () => {
  it("시크릿이 같을 때만 통과한다", () => {
    expect(isAuthorizedDispatch("s3cret", "s3cret")).toBe(true);
    expect(isAuthorizedDispatch("wrong!", "s3cret")).toBe(false);
    expect(isAuthorizedDispatch(null, "s3cret")).toBe(false);
  });

  it("서버 시크릿이 비어 있으면 무조건 거부한다", () => {
    expect(isAuthorizedDispatch("", "")).toBe(false);
    expect(isAuthorizedDispatch(null, undefined)).toBe(false);
    expect(isAuthorizedDispatch("", undefined)).toBe(false);
  });
});

describe("parseBatches", () => {
  it("올바른 body를 받아들인다", () => {
    expect(parseBatches({ batches: [batch] })).toEqual([batch]);
  });

  it("형식이 틀리면 null", () => {
    expect(parseBatches(null)).toBeNull();
    expect(parseBatches({})).toBeNull();
    expect(parseBatches({ batches: [{ ...batch, count: "3" }] })).toBeNull();
    expect(
      parseBatches({ batches: [{ ...batch, nickname: undefined }] }),
    ).toBeNull();
  });
});

describe("dispatchBatches", () => {
  it("받는 사람에게 페이로드를 보낸다", async () => {
    const deps = makeDeps();
    const result = await dispatchBatches([batch], deps);
    expect(deps.fetchRecipients).toHaveBeenCalledWith(batch);
    expect(deps.send).toHaveBeenCalledWith(sub("s1"), buildPushPayload(batch));
    expect(result).toEqual({ sent: 1, removed: 0, failed: 0 });
  });

  it("조회 결과에 입력자 본인 구독이 섞여 있어도 보내지 않는다", async () => {
    const deps = makeDeps({
      fetchRecipients: vi.fn(async () => [sub("mine", "actor"), sub("s1")]),
    });
    const result = await dispatchBatches([batch], deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send).toHaveBeenCalledWith(sub("s1"), expect.anything());
    expect(result.sent).toBe(1);
  });

  it("허용되지 않은 endpoint는 보내지 않고 실패로 센다", async () => {
    const bad = { ...sub("bad"), endpoint: "https://10.0.0.1/hook" };
    const deps = makeDeps({
      fetchRecipients: vi.fn(async () => [bad, sub("s1")]),
    });
    const result = await dispatchBatches([batch], deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ sent: 1, removed: 0, failed: 1 });
  });

  it("만료된 구독은 지우고 나머지는 계속 보낸다", async () => {
    const send = vi.fn(async (s: PushSubscriptionRow) => {
      if (s.id === "gone") throw { statusCode: 410 };
    });
    const deps = makeDeps({
      fetchRecipients: vi.fn(async () => [sub("gone"), sub("s1")]),
      send,
    });
    const result = await dispatchBatches([batch], deps);
    expect(deps.deleteSubscription).toHaveBeenCalledWith("gone");
    expect(result).toEqual({ sent: 1, removed: 1, failed: 0 });
  });

  it("그 밖의 발송 오류는 로그만 남기고 계속한다", async () => {
    const send = vi.fn(async (s: PushSubscriptionRow) => {
      if (s.id === "flaky") throw { statusCode: 500 };
    });
    const deps = makeDeps({
      fetchRecipients: vi.fn(async () => [sub("flaky"), sub("s1")]),
      send,
    });
    const result = await dispatchBatches([batch], deps);
    expect(deps.deleteSubscription).not.toHaveBeenCalled();
    expect(deps.logError).toHaveBeenCalled();
    expect(result).toEqual({ sent: 1, removed: 0, failed: 1 });
  });

  it("만료 구독 삭제가 실패해도 계속한다", async () => {
    const deps = makeDeps({
      fetchRecipients: vi.fn(async () => [sub("gone"), sub("s1")]),
      send: vi.fn(async (s: PushSubscriptionRow) => {
        if (s.id === "gone") throw { statusCode: 404 };
      }),
      deleteSubscription: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    const result = await dispatchBatches([batch], deps);
    expect(deps.logError).toHaveBeenCalled();
    expect(result).toEqual({ sent: 1, removed: 0, failed: 1 });
  });

  it("한 묶음의 조회가 실패해도 다음 묶음은 보낸다", async () => {
    const other: PushBatch = { ...batch, family_id: "fam-2" };
    const deps = makeDeps({
      fetchRecipients: vi.fn(async (b: PushBatch) => {
        if (b.family_id === "fam-1") throw new Error("query failed");
        return [sub("s2")];
      }),
    });
    const result = await dispatchBatches([batch, other], deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.logError).toHaveBeenCalled();
    expect(result.sent).toBe(1);
  });
});
```

- [ ] **Step 3: 테스트 실패 확인**

Run: `cd /Users/jun2/develop/2k-jii-money/apps/web && pnpm test:run src/lib/push/dispatch.test.ts`
Expected: FAIL — `Failed to resolve import "./dispatch"`

- [ ] **Step 4: 구현**

`apps/web/src/lib/push/dispatch.ts`:

```ts
import { timingSafeEqual } from "node:crypto";

/** collect_push_batches()가 돌려주는 한 행. pg_net이 JSON으로 보낸다. */
export type PushBatch = {
  family_id: string;
  member_id: string;
  nickname: string;
  count: number;
};

export type PushSubscriptionRow = {
  id: string;
  member_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushPayload = { title: string; body: string; url: string };

/** 푸시 내용은 Apple·Google 서버를 거친다. 금액·메모·카테고리는 넣지 않는다. */
export function buildPushPayload(batch: PushBatch): PushPayload {
  return {
    title: "우리집 가계부",
    body: `${batch.nickname}님이 내역 ${batch.count}건을 추가했어요`,
    url: "/home/transactions",
  };
}

/** web-push의 WebPushError.statusCode가 404·410이면 브라우저가 구독을 없앤 것이다. */
export function isExpiredSubscriptionError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { statusCode?: unknown }).statusCode;
  return code === 404 || code === 410;
}

// endpoint는 클라이언트가 저장한 값이라 그대로 POST하면 서버가 임의 주소로 요청을 보내게 된다(SSRF).
// 주요 브라우저의 푸시 서비스만 허용한다.
const ALLOWED_PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge(Android), Samsung Internet
  /(^|\.)push\.apple\.com$/, // Safari / iOS
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /(^|\.)notify\.windows\.com$/, // Edge(Windows)
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    ALLOWED_PUSH_HOSTS.some((re) => re.test(url.hostname))
  );
}

/** 서버 시크릿이 비어 있으면 무조건 거부한다. 빈 헤더와 빈 시크릿이 같다고 통과하면 안 된다. */
export function isAuthorizedDispatch(
  header: string | null,
  secret: string | undefined,
): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseBatches(body: unknown): PushBatch[] | null {
  if (typeof body !== "object" || body === null) return null;
  const batches = (body as { batches?: unknown }).batches;
  if (!Array.isArray(batches)) return null;
  const valid = batches.every(
    (b) =>
      typeof b === "object" &&
      b !== null &&
      typeof b.family_id === "string" &&
      typeof b.member_id === "string" &&
      typeof b.nickname === "string" &&
      typeof b.count === "number",
  );
  return valid ? (batches as PushBatch[]) : null;
}

export type DispatchDeps = {
  /** 같은 가족에서 입력자를 뺀 멤버의 구독 */
  fetchRecipients(batch: PushBatch): Promise<PushSubscriptionRow[]>;
  send(sub: PushSubscriptionRow, payload: PushPayload): Promise<void>;
  deleteSubscription(id: string): Promise<void>;
  logError(message: string, err: unknown): void;
};

export type DispatchResult = { sent: number; removed: number; failed: number };

/**
 * 재시도하지 않는다 — DB 쪽 커서가 이미 옮겨졌다. 한 구독·한 묶음의 실패가
 * 나머지 발송을 막지 않게 각각 따로 잡는다.
 */
export async function dispatchBatches(
  batches: PushBatch[],
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const result: DispatchResult = { sent: 0, removed: 0, failed: 0 };

  for (const batch of batches) {
    let recipients: PushSubscriptionRow[];
    try {
      recipients = await deps.fetchRecipients(batch);
    } catch (err) {
      deps.logError(
        `recipients query failed for family ${batch.family_id}`,
        err,
      );
      continue;
    }

    const payload = buildPushPayload(batch);
    // 쿼리에서도 거르지만, 입력자 본인에게 가는 일은 여기서 한 번 더 막는다
    const targets = recipients.filter((s) => s.member_id !== batch.member_id);

    await Promise.all(
      targets.map(async (sub) => {
        if (!isAllowedPushEndpoint(sub.endpoint)) {
          deps.logError(
            `blocked endpoint for subscription ${sub.id}`,
            sub.endpoint,
          );
          result.failed++;
          return;
        }
        try {
          await deps.send(sub, payload);
          result.sent++;
        } catch (err) {
          if (!isExpiredSubscriptionError(err)) {
            deps.logError(`send failed for subscription ${sub.id}`, err);
            result.failed++;
            return;
          }
          try {
            await deps.deleteSubscription(sub.id);
            result.removed++;
          } catch (deleteErr) {
            deps.logError(
              `delete failed for subscription ${sub.id}`,
              deleteErr,
            );
            result.failed++;
          }
        }
      }),
    );
  }

  return result;
}
```

- [ ] **Step 5: 테스트 통과 확인**

Run: `pnpm test:run src/lib/push/dispatch.test.ts`
Expected: PASS (all)

- [ ] **Step 6: service role 클라이언트**

`apps/web/src/lib/supabase/admin.ts`:

```ts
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
```

- [ ] **Step 7: 라우트**

`apps/web/app/api/push/dispatch/route.ts`:

```ts
import { NextResponse } from "next/server";
import webpush from "web-push";
import { createAdminClient } from "@/src/lib/supabase/admin";
import {
  dispatchBatches,
  isAuthorizedDispatch,
  parseBatches,
  type PushSubscriptionRow,
} from "@/src/lib/push/dispatch";

/**
 * Supabase pg_cron → dispatch_push_batches() → pg_net이 1분마다(묶음이 있을 때만) 호출한다.
 * proxy.ts matcher가 /api/*를 제외하므로 인가는 여기서 공유 시크릿으로 한다.
 */
export async function POST(request: Request) {
  if (
    !isAuthorizedDispatch(
      request.headers.get("x-push-secret"),
      process.env.PUSH_DISPATCH_SECRET,
    )
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const batches = parseBatches(await request.json().catch(() => null));
  if (!batches) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    console.error("[push] VAPID env is not set");
    return NextResponse.json({ error: "push not configured" }, { status: 500 });
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);

  const supabase = createAdminClient();

  const result = await dispatchBatches(batches, {
    async fetchRecipients(batch) {
      const { data, error } = await supabase
        .from("push_subscriptions")
        .select("id, member_id, endpoint, p256dh, auth")
        .eq("family_id", batch.family_id)
        .neq("member_id", batch.member_id);
      if (error) throw error;
      return (data ?? []) as PushSubscriptionRow[];
    },
    async send(sub, payload) {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify(payload),
        { TTL: 60 * 60 * 12 },
      );
    },
    async deleteSubscription(id) {
      const { error } = await supabase
        .from("push_subscriptions")
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    logError: (message, err) => console.error(`[push] ${message}`, err),
  });

  return NextResponse.json(result);
}
```

- [ ] **Step 8: 타입·린트·빌드 확인**

Run: `cd /Users/jun2/develop/2k-jii-money/apps/web && pnpm exec tsc --noEmit && pnpm lint && pnpm test:run`
Expected: 오류 없음, 전체 테스트 PASS. `pnpm build`는 환경변수 없이도 통과해야 한다(라우트는 요청 시점에만 env를 읽는다) — 실행해 확인한다.

- [ ] **Step 9: 문서**

`README.md`의 `.env.local` 예시를 다음으로 바꾼다:

```
NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ...

# 푸시 알림 (선택 — 없으면 알림만 동작하지 않음)
NEXT_PUBLIC_VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@example.com
SUPABASE_SERVICE_ROLE_KEY=eyJ...
PUSH_DISPATCH_SECRET=임의의-긴-문자열
```

그 아래에 "푸시 알림 설정" 소절을 추가한다:

````markdown
### 푸시 알림 설정

1. VAPID 키 생성: `pnpm dlx web-push generate-vapid-keys` → 위 `NEXT_PUBLIC_VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`
2. 같은 값들을 Vercel 프로젝트 환경변수에도 등록
3. Supabase SQL Editor에서 Vault 등록 (시크릿은 `PUSH_DISPATCH_SECRET`과 같은 값):
   ```sql
   select vault.create_secret('https://<배포 도메인>/api/push/dispatch', 'push_dispatch_url');
   select vault.create_secret('<PUSH_DISPATCH_SECRET 값>', 'push_dispatch_secret');
   ```
````

4. `supabase/migrations/006_push_notifications.sql` 적용 (`pg_cron`·`pg_net` 확장을 함께 켠다)

````

`.claude/rules/supabase.md`의 `### SECURITY DEFINER 함수` 섹션 뒤에 추가:

```markdown
### service role 클라이언트

`src/lib/supabase/admin.ts`의 `createAdminClient()`는 RLS를 우회한다. **`app/api/push/dispatch/route.ts`에서만 쓴다.**
`import "server-only"`로 클라이언트 번들 유입을 빌드에서 막는다. 새 용도가 생기면 RPC로 해결할 수 없는지 먼저 본다.

### 푸시 발송 경로

`pg_cron`(1분) → `dispatch_push_batches()` → `pg_net` → `POST /api/push/dispatch` (`x-push-secret`).
라우트 로직은 `src/lib/push/dispatch.ts`의 순수 함수로 두고 의존성을 주입해 테스트한다.
endpoint는 사용자가 저장한 값이라 `isAllowedPushEndpoint`로 주요 푸시 서비스 호스트만 허용한다(SSRF 방지) —
새 브라우저의 푸시 서비스가 막히면 여기에 호스트를 추가한다.
````

- [ ] **Step 10: 커밋**

```bash
cd /Users/jun2/develop/2k-jii-money
git add apps/web/package.json pnpm-lock.yaml apps/web/src/lib/push/dispatch.ts apps/web/src/lib/push/dispatch.test.ts apps/web/src/lib/supabase/admin.ts apps/web/app/api/push/dispatch/route.ts README.md .claude/rules/supabase.md
git commit -m "feat(web): 푸시 묶음 발송 라우트 추가"
```

---

### Task 3: 클라이언트 구독 (service worker + 설정 토글)

**Files:**

- Create: `apps/web/src/lib/push/support.ts`
- Create: `apps/web/src/lib/push/support.test.ts`
- Create: `apps/web/src/lib/push/client.ts`
- Create: `apps/web/public/sw.js`
- Create: `apps/web/src/components/settings/PushNotificationSection.tsx`
- Modify: `apps/web/proxy.ts` (matcher)
- Modify: `apps/web/src/lib/supabase/queries.ts` (파일 끝에 함수 2개)
- Modify: `apps/web/app/home/settings/page.tsx` (`handleSignOut` 약 247행, `<StartupTimingSection />` 약 791행)
- Modify: `.claude/rules/supabase.md`

**Interfaces:**

- Consumes: Task 1의 RPC `save_push_subscription(p_endpoint, p_p256dh, p_auth)`, 테이블 `push_subscriptions`(본인 행 DELETE 가능), Task 2의 페이로드 형태 `{ title, body, url }`
- Produces:
  - `src/lib/push/support.ts`: `type PushEnv`, `type PushSupportState = "ios-needs-install" | "unsupported" | "denied" | "available"`, `getPushSupportState(env: PushEnv): PushSupportState`, `urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer>`
  - `src/lib/push/client.ts`: `readPushEnv(): PushEnv`, `getExistingSubscription(): Promise<PushSubscription | null>`, `enablePush(): Promise<"enabled" | "denied">`, `disablePush(): Promise<void>`
  - `queries.ts`: `savePushSubscription(sub: { endpoint: string; p256dh: string; auth: string }): Promise<void>`, `deletePushSubscription(endpoint: string): Promise<void>`

- [ ] **Step 1: 실패하는 테스트 작성**

`apps/web/src/lib/push/support.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  getPushSupportState,
  urlBase64ToUint8Array,
  type PushEnv,
} from "./support";

const desktopChrome: PushEnv = {
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isIOS: false,
  isStandalone: false,
  permission: "default",
};

describe("getPushSupportState", () => {
  it("지원 브라우저는 available", () => {
    expect(getPushSupportState(desktopChrome)).toBe("available");
    expect(
      getPushSupportState({ ...desktopChrome, permission: "granted" }),
    ).toBe("available");
  });

  it("권한을 거부했으면 denied", () => {
    expect(
      getPushSupportState({ ...desktopChrome, permission: "denied" }),
    ).toBe("denied");
  });

  it("API가 없으면 unsupported", () => {
    expect(
      getPushSupportState({ ...desktopChrome, hasPushManager: false }),
    ).toBe("unsupported");
    expect(
      getPushSupportState({ ...desktopChrome, hasServiceWorker: false }),
    ).toBe("unsupported");
    expect(
      getPushSupportState({ ...desktopChrome, hasNotification: false }),
    ).toBe("unsupported");
  });

  it("iOS 사파리 탭은 PushManager가 없어도 '홈 화면에 추가' 안내가 먼저다", () => {
    expect(
      getPushSupportState({
        hasServiceWorker: true,
        hasPushManager: false,
        hasNotification: false,
        isIOS: true,
        isStandalone: false,
        permission: "unsupported",
      }),
    ).toBe("ios-needs-install");
  });

  it("iOS 홈 화면 앱은 일반 판정을 따른다", () => {
    expect(
      getPushSupportState({
        ...desktopChrome,
        isIOS: true,
        isStandalone: true,
      }),
    ).toBe("available");
  });
});

describe("urlBase64ToUint8Array", () => {
  it("base64를 바이트로 바꾼다", () => {
    expect(Array.from(urlBase64ToUint8Array("AQID"))).toEqual([1, 2, 3]);
  });

  it("URL-safe 문자와 패딩 생략을 처리한다", () => {
    // "-_8" → "+/8=" → [0xfb, 0xff]
    expect(Array.from(urlBase64ToUint8Array("-_8"))).toEqual([251, 255]);
  });
});
```

- [ ] **Step 2: 테스트 실패 확인**

Run: `cd /Users/jun2/develop/2k-jii-money/apps/web && pnpm test:run src/lib/push/support.test.ts`
Expected: FAIL — `Failed to resolve import "./support"`

- [ ] **Step 3: 구현**

`apps/web/src/lib/push/support.ts`:

```ts
export type PushEnv = {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  isIOS: boolean;
  /** 홈 화면에 추가한 앱으로 실행 중인지 */
  isStandalone: boolean;
  permission: NotificationPermission | "unsupported";
};

export type PushSupportState =
  "ios-needs-install" | "unsupported" | "denied" | "available";

/**
 * iOS 판정이 먼저다. iOS 사파리 탭에는 PushManager가 아예 없어서, 순서를 바꾸면
 * "홈 화면에 추가하면 된다"는 안내 대신 "지원 안 함"이 나온다.
 */
export function getPushSupportState(env: PushEnv): PushSupportState {
  if (env.isIOS && !env.isStandalone) return "ios-needs-install";
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) {
    return "unsupported";
  }
  if (env.permission === "denied") return "denied";
  return "available";
}

/** VAPID 공개키(URL-safe base64, 패딩 없음)를 pushManager.subscribe가 받는 형태로 바꾼다. */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
```

- [ ] **Step 4: 테스트 통과 확인**

Run: `pnpm test:run src/lib/push/support.test.ts`
Expected: PASS

- [ ] **Step 5: 커밋**

```bash
cd /Users/jun2/develop/2k-jii-money
git add apps/web/src/lib/push/support.ts apps/web/src/lib/push/support.test.ts
git commit -m "feat(web): 푸시 지원 상태 판정 추가"
```

- [ ] **Step 6: service worker**

`apps/web/public/sw.js`:

```js
// 푸시 전용 최소 service worker. 오프라인 캐시는 하지 않는다.
// 페이로드: { title, body, url } — app/api/push/dispatch/route.ts 참조

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // 형식이 깨진 페이로드라도 알림은 띄운다 (iOS는 알림 없는 push를 반복하면 구독을 끊는다)
  }
  const title = data.title || "우리집 가계부";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || "새 내역이 있어요",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: data.url || "/home/transactions" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(
    (event.notification.data && event.notification.data.url) ||
      "/home/transactions",
    self.location.origin,
  ).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          if ("navigate" in client) await client.navigate(url);
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
```

- [ ] **Step 7: proxy matcher에서 sw.js 제외**

`apps/web/proxy.ts`의 matcher 주석 목록에 한 줄을 추가하고 정규식에 `sw.js`를 넣는다:

```ts
     * - sw.js — service worker 스크립트. 브라우저가 백그라운드에서 갱신 확인할 때도 받아야 하고,
     *   가드를 타면 /welcome HTML이 내려가 등록이 실패한다
     */
    "/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
```

- [ ] **Step 8: queries.ts에 함수 추가** (파일 끝)

```ts
// ─── 푸시 구독 ───────────────────────────────────────────────────────────────

/** 같은 endpoint가 다른 계정 소유면 RPC가 호출자 소유로 옮긴다 */
export async function savePushSubscription(sub: {
  endpoint: string;
  p256dh: string;
  auth: string;
}): Promise<void> {
  const supabase = createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("save_push_subscription", {
    p_endpoint: sub.endpoint,
    p_p256dh: sub.p256dh,
    p_auth: sub.auth,
  });
  if (error) throw error;
}

/** RLS가 본인 행만 허용하므로 endpoint만으로 지운다 */
export async function deletePushSubscription(endpoint: string): Promise<void> {
  const supabase = createClient();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any)
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", endpoint);
  if (error) throw error;
}
```

- [ ] **Step 9: 브라우저 쪽 모듈**

`apps/web/src/lib/push/client.ts`:

```ts
import {
  deletePushSubscription,
  savePushSubscription,
} from "@/src/lib/supabase/queries";
import { urlBase64ToUint8Array, type PushEnv } from "./support";

export function readPushEnv(): PushEnv {
  const ua = navigator.userAgent;
  // iPadOS 13+는 데스크톱 맥 UA를 쓰므로 터치 지원으로 구분한다
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const hasNotification = "Notification" in window;
  return {
    hasServiceWorker: "serviceWorker" in navigator,
    hasPushManager: "PushManager" in window,
    hasNotification,
    isIOS,
    isStandalone,
    permission: hasNotification ? Notification.permission : "unsupported",
  };
}

export async function getExistingSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

/**
 * 반드시 사용자 클릭 핸들러에서 바로 부른다. iOS는 사용자 동작 안에서만 권한 요청을 띄우므로
 * requestPermission 앞에 다른 await를 두지 않는다.
 */
export async function enablePush(): Promise<"enabled" | "denied"> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";

  const vapidKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!vapidKey) throw new Error("알림 설정이 아직 준비되지 않았어요");

  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidKey),
    }));

  const { keys } = sub.toJSON();
  try {
    await savePushSubscription({
      endpoint: sub.endpoint,
      p256dh: keys?.p256dh ?? "",
      auth: keys?.auth ?? "",
    });
  } catch (err) {
    // DB에 없는데 브라우저만 구독된 상태로 남으면 토글이 "켜짐"으로 보이지만 알림은 안 온다
    await sub.unsubscribe().catch(() => {});
    throw err;
  }
  return "enabled";
}

/** 이 기기의 구독을 해제한다. 로그아웃 전에도 부른다(세션이 있어야 DB 행을 지울 수 있다). */
export async function disablePush(): Promise<void> {
  const sub = await getExistingSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await deletePushSubscription(endpoint);
}
```

- [ ] **Step 10: 설정 섹션 컴포넌트**

`apps/web/src/components/settings/PushNotificationSection.tsx`:

```tsx
"use client";

import { useEffect, useState } from "react";
import {
  disablePush,
  enablePush,
  getExistingSubscription,
  readPushEnv,
} from "@/src/lib/push/client";
import {
  getPushSupportState,
  type PushSupportState,
} from "@/src/lib/push/support";

const NOTICE: Record<Exclude<PushSupportState, "available">, string> = {
  "ios-needs-install":
    "홈 화면에 추가한 앱에서 켤 수 있어요. 사파리 공유 버튼 → '홈 화면에 추가'",
  unsupported: "이 브라우저는 알림을 지원하지 않아요",
  denied:
    "알림이 차단되어 있어요. 브라우저 설정에서 이 사이트의 알림을 허용해 주세요",
};

// 이 기기에서만 켜고 끈다. 가족이 내역을 추가하면 입력이 멈춘 뒤 묶어서 알림이 온다.
export function PushNotificationSection() {
  // navigator는 SSR에 없으므로 마운트 후에 판정한다 (hydration 불일치 방지)
  const [support, setSupport] = useState<PushSupportState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // effect 본문에서 동기로 setState하면 연쇄 렌더가 생겨 마이크로태스크로 미룬다
    queueMicrotask(() => {
      const state = getPushSupportState(readPushEnv());
      setSupport(state);
      if (state !== "available") return;
      getExistingSubscription()
        .then((sub) => setEnabled(!!sub))
        .catch(() => setEnabled(false));
    });
  }, []);

  async function handleToggle() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (enabled) {
        await disablePush();
        setEnabled(false);
      } else {
        const result = await enablePush();
        if (result === "denied") {
          setSupport(getPushSupportState(readPushEnv()));
        } else {
          setEnabled(true);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "알림 설정을 바꾸지 못했어요",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white mt-2 px-5 py-4 space-y-2">
      <p className="text-xs font-semibold text-gray-500 uppercase">알림</p>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-gray-900">새 내역 알림</p>
          <p className="text-xs text-gray-400">
            가족이 내역을 추가하면 이 기기로 알려드려요
          </p>
        </div>
        <button
          role="switch"
          aria-checked={enabled}
          aria-label="새 내역 알림"
          onClick={handleToggle}
          disabled={support !== "available" || busy}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
            enabled ? "bg-teal-400" : "bg-gray-300"
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
              enabled ? "translate-x-5" : ""
            }`}
          />
        </button>
      </div>
      {support && support !== "available" && (
        <p className="text-xs text-gray-500">{NOTICE[support]}</p>
      )}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}
```

- [ ] **Step 11: 설정 화면에 배치 + 로그아웃 시 해제**

`apps/web/app/home/settings/page.tsx`:

import 추가 (`StartupTimingSection` import 아래):

```ts
import { PushNotificationSection } from "@/src/components/settings/PushNotificationSection";
import { disablePush } from "@/src/lib/push/client";
```

`<StartupTimingSection />` 바로 위에:

```tsx
<PushNotificationSection />
```

`handleSignOut`을 다음으로 교체:

```ts
async function handleSignOut() {
  // 세션이 있어야 DB 구독 행을 지울 수 있으므로 signOut 전에 한다.
  // 실패해도 로그아웃은 막지 않는다 — 남은 행은 다음 발송 때 다른 계정 소유로 옮겨지거나 만료로 지워진다.
  await disablePush().catch(() => {});
  const supabase = createClient();
  await supabase.auth.signOut();
  clear();
  qc.clear();
  router.replace("/welcome");
  router.refresh();
}
```

- [ ] **Step 12: 타입·린트·테스트**

Run: `cd /Users/jun2/develop/2k-jii-money/apps/web && pnpm exec tsc --noEmit && pnpm lint && pnpm test:run`
Expected: 오류 없음, 전체 PASS

- [ ] **Step 13: 브라우저 확인 (환경변수 없이 가능한 범위)**

`pnpm dev` 후 크롬에서 `/home/settings`:

- "알림" 섹션과 토글이 보이고, `/sw.js` 요청이 200으로 JS를 돌려준다(HTML 리다이렉트가 아님)
- `NEXT_PUBLIC_VAPID_PUBLIC_KEY`가 없으면 토글을 켤 때 권한 허용 후 "알림 설정이 아직 준비되지 않았어요"가 표시되고 토글은 꺼진 상태로 남는다
- 로그아웃이 정상 동작한다

- [ ] **Step 14: 문서**

`.claude/rules/supabase.md`의 "푸시 발송 경로" 소절(Task 2) 아래에 추가:

```markdown
### 푸시 구독 (클라이언트)

- 설정 화면 `PushNotificationSection` → `src/lib/push/client.ts`의 `enablePush`/`disablePush`. 판정 로직은 `support.ts`(순수, 테스트 있음)
- `enablePush`는 클릭 핸들러에서 바로 부른다. `Notification.requestPermission()` 앞에 다른 `await`를 두면 iOS에서 권한 창이 뜨지 않는다
- iOS는 홈 화면에 추가한 앱(16.4+)에서만 푸시가 된다. 사파리 탭에서는 `PushManager`가 없다
- `public/sw.js`는 푸시 전용이다. `proxy.ts` matcher에서 제외해 둔다 — 가드를 타면 `/welcome` HTML이 내려가 등록이 깨진다
- 로그아웃 시 `disablePush()`를 `signOut()` **전에** 부른다. 세션이 있어야 본인 구독 행을 지울 수 있다
```

- [ ] **Step 15: 커밋**

```bash
cd /Users/jun2/develop/2k-jii-money
git add apps/web/public/sw.js apps/web/proxy.ts apps/web/src/lib/supabase/queries.ts apps/web/src/lib/push/client.ts apps/web/src/components/settings/PushNotificationSection.tsx apps/web/app/home/settings/page.tsx .claude/rules/supabase.md
git commit -m "feat(web): 설정 화면에 새 내역 알림 토글 추가"
```

---

### Task 4: Realtime 화면 갱신

**Files:**

- Create: `apps/web/src/lib/constants/queryKeys.ts`
- Create: `apps/web/src/lib/realtime/useTransactionsRealtime.ts`
- Modify: `apps/web/app/home/layout.tsx`
- Modify: `apps/web/app/home/settings/page.tsx` (약 111-119행, 초기화 후 무효화 루프)
- Modify: `.claude/rules/supabase.md`

**Interfaces:**

- Consumes: `createClient()` (`src/lib/supabase/client.ts`), `membership.family.id` (`app/home/layout.tsx`)
- Produces:
  - `TRANSACTION_DERIVED_QUERY_KEYS: readonly ["transactions", "summary", "transactionHistory", "savingsHistory"]`
  - `useTransactionsRealtime(familyId: string | undefined): void`

- [ ] **Step 1: 쿼리 키 상수**

`apps/web/src/lib/constants/queryKeys.ts`:

```ts
/**
 * 거래가 바뀌면 다시 읽어야 하는 쿼리 키의 첫 요소. 모두 `[key, familyId, ...]` 형태라
 * `invalidateQueries({ queryKey: [key, familyId] })`로 월·기간 상관없이 무효화된다.
 * 새 화면이 거래에서 파생된 쿼리를 만들면 여기에 추가한다.
 */
export const TRANSACTION_DERIVED_QUERY_KEYS = [
  "transactions",
  "summary",
  "transactionHistory",
  "savingsHistory",
] as const;
```

- [ ] **Step 2: 설정 화면 초기화 루프가 상수를 쓰게 변경**

`apps/web/app/home/settings/page.tsx`의 다음 부분을

```ts
      for (const key of [
        "transactions",
        "summary",
        "transactionHistory",
        "savingsHistory",
        "budgets",
      ]) {
```

다음으로 바꾸고 import를 추가한다(`import { TRANSACTION_DERIVED_QUERY_KEYS } from "@/src/lib/constants/queryKeys";`):

```ts
      for (const key of [...TRANSACTION_DERIVED_QUERY_KEYS, "budgets"]) {
```

- [ ] **Step 3: 훅**

`apps/web/src/lib/realtime/useTransactionsRealtime.ts`:

```ts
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
```

- [ ] **Step 4: 레이아웃에서 호출**

`apps/web/app/home/layout.tsx`:

import 추가:

```ts
import { useTransactionsRealtime } from "@/src/lib/realtime/useTransactionsRealtime";
```

`useQuery({ queryKey: ["membership"], ... })` 호출 바로 아래(early return보다 위)에:

```ts
// 앱을 열어 둔 동안 다른 가족의 거래 변경을 바로 반영한다
useTransactionsRealtime(membership?.family.id);
```

- [ ] **Step 5: 타입·린트·테스트**

Run: `cd /Users/jun2/develop/2k-jii-money/apps/web && pnpm exec tsc --noEmit && pnpm lint && pnpm test:run`
Expected: 오류 없음, 전체 PASS

- [ ] **Step 6: 브라우저 확인**

`pnpm dev`, 같은 가족 계정 두 개를 크롬 일반 창과 시크릿 창에서 각각 로그인해 `/home/transactions`를 연다.

- 한쪽에서 추가 → 다른 쪽 목록이 새로고침 없이 바뀐다
- 수정·삭제도 같은 방식으로 반영된다
- DevTools Network → WS에 `realtime` 연결이 하나만 있다(탭 전환으로 늘지 않는다)

`transactions`가 운영 DB publication에 아직 없다면 006 적용 전에는 반영되지 않는다 — 그 경우 이 단계는 Task 5로 미룬다고 기록한다.

- [ ] **Step 7: 문서**

`.claude/rules/supabase.md`의 "## 인증과 RLS" 섹션 앞에 추가:

```markdown
## Realtime

`app/home/layout.tsx`가 `useTransactionsRealtime(familyId)`(`src/lib/realtime/`)로 `transactions` 변경을 구독하고,
`TRANSACTION_DERIVED_QUERY_KEYS`(`src/lib/constants/queryKeys.ts`)를 무효화한다. 페이로드는 쓰지 않는다.

- DELETE 이벤트는 Supabase가 필터·RLS를 적용하지 않고 기본 키만 보낸다. 다른 가족의 삭제에도 무효화가 일어나지만 무해하다. 페이로드 내용을 화면에 쓰지 말 것
- 거래에서 파생된 쿼리를 새로 만들면 `TRANSACTION_DERIVED_QUERY_KEYS`에 추가한다 — 설정의 데이터 초기화도 이 목록을 쓴다
```

- [ ] **Step 8: 커밋**

```bash
cd /Users/jun2/develop/2k-jii-money
git add apps/web/src/lib/constants/queryKeys.ts apps/web/src/lib/realtime/useTransactionsRealtime.ts apps/web/app/home/layout.tsx apps/web/app/home/settings/page.tsx .claude/rules/supabase.md
git commit -m "feat(web): 다른 가족의 거래 변경을 Realtime으로 즉시 반영"
```

---

### Task 5: 운영 적용과 실기기 확인 (사용자와 함께)

코드 작업이 아니라 체크리스트다. 작업자는 이 단계를 사용자에게 안내하고 결과를 기록한다.

- [ ] **Step 1:** 사용자가 README "푸시 알림 설정" 1~3을 수행 (VAPID 키, 환경변수, Vault)
- [ ] **Step 2:** 사용자가 SQL Editor에서 `006_push_notifications.sql` 적용. 확인: `select jobname, schedule from cron.job;`에 `push-dispatch | * * * * *`
- [ ] **Step 3:** `.claude/rules/schema.md`의 "묶음 발송 수동 검증" SQL을 실행해 세 가지 기대 결과 확인
- [ ] **Step 4:** 배포 후 데스크톱 크롬 두 프로필(같은 가족 두 계정)에서 양쪽 알림 켜기 → A가 2건 추가 → 약 2~3분 뒤 B에게 "A님이 내역 2건을 추가했어요", A에게는 없음. 알림 클릭 시 `/home/transactions`
- [ ] **Step 5:** `select * from net._http_response order by created desc limit 5;`로 dispatch 응답이 200인지 확인
- [ ] **Step 6:** iOS 홈 화면 PWA에서 알림 켜기 → 수신·클릭 이동 확인
- [ ] **Step 7:** 앱을 열어 둔 상태에서 상대방이 추가·수정·삭제 → 목록 즉시 갱신 (Task 4 Step 6을 미뤘다면 여기서)

```

```

# 가족 내역 추가 알림 (Web Push + Realtime) 설계

## 목표

가족 중 누군가 가계부에 내역을 추가하면 나머지 가족에게 알린다.

- **A. Web Push**: 앱이 닫혀 있어도 휴대폰·데스크톱 OS 알림으로 받는다
- **B. Realtime**: 앱을 열어 둔 동안에는 다른 가족의 변경이 목록에 바로 반영된다

### 범위

- **포함**: 거래 **추가** 푸시 알림(입력이 멈춘 뒤 묶어서), 거래 추가·수정·삭제의 Realtime 화면 갱신, 설정 화면의 기기별 알림 토글
- **제외**: 수정·삭제 푸시, 토스트, 알림 내역 화면, 오프라인 캐시, 멤버별 세부 알림 설정

### 성공 기준

- 가족 A가 내역을 추가하고 2분간 더 추가하지 않으면, 알림을 켠 다른 가족의 기기에 약 2~3분 안에 "A님이 내역 N건을 추가했어요" 알림이 한 번 온다
- 입력한 본인에게는 알림이 가지 않는다
- 알림을 누르면 앱의 `/home/transactions`가 열린다
- 앱을 열어 둔 상태에서 다른 가족이 추가·수정·삭제하면 새로고침 없이 목록·요약이 갱신된다
- 알림 내용에 금액·메모·카테고리가 들어가지 않는다
- 추가 비용이 없다 (Supabase·Vercel 무료 플랜 범위)

## 접근 방식

**언제 보낼지는 DB가, 무엇을 누구에게 보낼지는 Next.js가 정한다.**

```
transactions INSERT (클라이언트 → Supabase 직접)
        │
pg_cron (1분마다) → collect_push_batches()
        │  2분 이상 조용한 입력자별 묶음을 찾고 커서를 옮긴다
        │  묶음이 있을 때만
        ▼
pg_net.http_post → POST /api/push/dispatch (공유 시크릿)
        │
        ▼
service role로 받는 사람 구독 조회 → web-push 발송 → 410/404 구독 삭제
```

거래 쓰기는 브라우저가 Supabase에 직접 보내므로(`queries.ts`) 서버에 끼어들 지점이 없다. 그래서 발송 시점은 DB에서 잡는다. Vercel Hobby cron은 하루 1회만 가능해 "2분 조용하면 발송"을 할 수 없다.

검토했지만 고르지 않은 안:

- **Supabase Edge Function에서 발송**: 비밀 값이 Supabase에 모이는 장점이 있지만, 저장소에 없던 Deno 런타임과 배포 경로가 생긴다
- **클라이언트가 저장 후 Route Handler 호출, 함수가 기다렸다 발송**: 서버리스 함수가 2분 살아 있어야 하고, 묶으려면 어차피 DB 상태가 필요하며, 앱을 닫으면 누락될 수 있다

## 구성

### 1. DB — `supabase/migrations/006_push_notifications.sql`

#### `push_subscriptions`

기기별 푸시 구독. 한 멤버가 여러 기기를 가질 수 있다(1:N).

| 컬럼         | 타입          | 비고                                 |
| ------------ | ------------- | ------------------------------------ |
| `id`         | `UUID PK`     | `gen_random_uuid()`                  |
| `member_id`  | `UUID FK`     | `members` 참조, `ON DELETE CASCADE`  |
| `family_id`  | `UUID FK`     | `families` 참조, `ON DELETE CASCADE` |
| `endpoint`   | `TEXT UNIQUE` | 브라우저 푸시 서비스 URL             |
| `p256dh`     | `TEXT`        | 브라우저 공개키                      |
| `auth`       | `TEXT`        | 인증 시크릿                          |
| `created_at` | `TIMESTAMPTZ` | 기본 `now()`                         |

- **RLS는 가족 단위가 아니라 본인 단위다.** endpoint와 키를 알면 그 기기로 푸시를 보낼 수 있으므로 같은 가족에게도 보이지 않게 한다
  - `SELECT`·`DELETE`: `member_id IN (SELECT id FROM members WHERE user_id = auth.uid())`
  - `INSERT`·`UPDATE` 정책은 두지 않는다. 저장은 아래 RPC로만 한다
  - `GRANT SELECT, DELETE ON push_subscriptions TO authenticated`
- **저장은 RPC `save_push_subscription(p_endpoint, p_p256dh, p_auth)`** (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, `authenticated`에만 `GRANT EXECUTE`)
  - 호출자의 member를 `auth.uid()`로 찾고, 없으면 예외
  - 같은 `endpoint` 행이 있으면 지우고 호출자 소유로 새로 넣는다
  - RPC가 필요한 이유: 같은 브라우저에서 계정을 바꿔 구독하면 endpoint가 같다. 클라이언트 upsert는 기존 행이 남의 것이라 RLS `USING`에 막혀 소유자를 옮길 수 없다

#### `push_notify_cursor`

| 컬럼               | 타입          | 비고                                |
| ------------------ | ------------- | ----------------------------------- |
| `member_id`        | `UUID PK FK`  | `members` 참조, `ON DELETE CASCADE` |
| `last_notified_at` | `TIMESTAMPTZ` | 이 시각까지 추가된 거래는 알림 완료 |

- 입력자별로 "어디까지 알렸는지"만 기록한다. 대기열 테이블·트리거는 두지 않는다 — 추가만 알리고, `transactions.member_id`가 곧 입력자라(`AddTransactionModal`이 현재 멤버를 넣는다) 거래 테이블만으로 묶음을 계산할 수 있다
- RLS를 켜고 정책·GRANT를 두지 않는다. 아래 함수만 접근한다

#### `collect_push_batches()`

`SECURITY DEFINER`, `SET search_path = public, pg_temp`. `PUBLIC`·`authenticated`에서 `EXECUTE`를 회수한다(pg_cron 작업만 호출).

1. 커서가 없는 멤버는 `last_notified_at = now()`로 커서를 만든다 — 기능 도입 직후 과거 거래가 한꺼번에 알림으로 나가지 않게 한다. 새로 가입한 멤버도 같은 방식으로 처리된다
2. 멤버별로 `created_at > last_notified_at`인 거래를 모아 `count`, `max(created_at)`을 구한다
3. `max(created_at) <= now() - interval '2 minutes'`인 묶음만 고른다
4. 고른 멤버의 커서를 그 `max(created_at)`으로 옮긴다
5. `(family_id, member_id, nickname, count)` 목록을 돌려준다

- 2분 이상 묵은 거래만 다루므로 커서를 옮기는 순간에 같은 멤버가 새로 추가하는 거래와 겹치지 않는다
- `created_at`은 `DEFAULT NOW()`(트랜잭션 시작 시각)라 커밋이 늦은 거래가 커서보다 이른 시각을 가질 수 있지만, 2분 여유가 이를 덮는다
- `member_id`가 없는 거래는 대상이 아니다(`transactions.member_id`는 `NOT NULL`)

#### pg_cron 작업

- 확장: `pg_cron`, `pg_net` (Supabase 대시보드에서 활성화)
- 1분마다 `dispatch_push_batches()`를 실행한다. 이 함수는 `collect_push_batches()` 결과가 비어 있지 않을 때만 `net.http_post`로 `{ "batches": [...] }`를 보낸다
  - URL: Vault의 `push_dispatch_url` (예: `https://<도메인>/api/push/dispatch`)
  - 헤더: `x-push-secret: <Vault의 push_dispatch_secret>`
- 도메인과 시크릿은 마이그레이션에 적지 않고 **Supabase Vault**에서 읽는다. 저장소가 공개될 수 있기 때문이다
- **재시도하지 않는다.** 커서는 발송 요청 전에 이미 옮겨지므로 발송이 실패하면 그 알림은 빠진다. 가계부 알림에서는 중복보다 누락이 낫다고 판단했다

#### Realtime

- `transactions`가 `supabase_realtime` publication에 없으면 추가한다 (`schema.sql`로 만든 프로젝트에는 이미 있어 멱등하게 처리)
- `postgres_changes`의 INSERT·UPDATE 이벤트는 RLS를 따르므로 다른 가족의 거래는 전달되지 않는다
- DELETE 이벤트는 RLS 필터 없이 기본 키만 담겨 전달된다. 받는 쪽은 페이로드 내용을 쓰지 않고 캐시 무효화만 한다

### 2. 발송 — `app/api/push/dispatch/route.ts`

- `POST`만 받는다. `x-push-secret`이 `PUSH_DISPATCH_SECRET`과 다르면 401
- `src/lib/supabase/admin.ts`(신규): `SUPABASE_SERVICE_ROLE_KEY`로 만든 service role 클라이언트. **이 라우트에서만 import한다.** 클라이언트 번들에 들어가면 안 된다(`server-only` import)
- 묶음마다:
  1. `push_subscriptions`에서 `family_id = 묶음.family_id AND member_id <> 묶음.member_id`인 구독을 조회
  2. 페이로드 `{ title: "우리집 가계부", body: "{nickname}님이 내역 {count}건을 추가했어요", url: "/home/transactions" }`로 `web-push.sendNotification`
  3. endpoint가 주요 푸시 서비스 호스트(`fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`)가 아니면 보내지 않는다 — 클라이언트가 저장한 값이라 그대로 POST하면 SSRF가 된다
  4. 응답이 `404`·`410`이면 그 구독을 삭제, 그 밖의 오류는 `console.error`만
- 순수 함수로 분리해 단위 테스트한다 (`src/lib/push/` 아래)
  - `buildPushPayload(batch)` — 문구 생성, 금액 등이 들어가지 않음
  - `isExpiredSubscriptionError(err)` — 404/410 판정
- 의존성: `web-push` (+ `@types/web-push`)

### 3. Service worker — `public/sw.js`

푸시만 처리하는 최소 SW. 오프라인 캐시는 넣지 않는다. `serwist` 등 PWA 라이브러리는 쓰지 않는다.

- `push`: `event.data.json()`으로 `showNotification(title, { body, icon, data: { url } })`
- `notificationclick`: 알림을 닫고, 열린 앱 창이 있으면 `focus()` 후 `navigate(url)`, 없으면 `clients.openWindow(url)`
- `proxy.ts` matcher에서 `sw.js`를 제외한다. 가드를 타면 `/welcome` HTML이 내려가 등록이 깨진다
- 등록은 알림을 켤 때 한다 (`navigator.serviceWorker.register("/sw.js")`). 이미 등록돼 있으면 재사용

### 4. 설정 화면 토글 — "새 내역 알림"

`app/home/settings/page.tsx`에 기기별 토글을 둔다. 상태 판정은 순수 함수 `getPushSupportState(env)`로 분리해 테스트한다.

| 상태                                  | 표시                                              |
| ------------------------------------- | ------------------------------------------------- |
| `PushManager`·SW 미지원               | "이 브라우저는 알림을 지원하지 않아요" (비활성)   |
| iOS이고 홈 화면 앱(standalone)이 아님 | "홈 화면에 추가한 뒤 켤 수 있어요" (비활성)       |
| 권한 `denied`                         | "브라우저 설정에서 알림을 허용해 주세요" (비활성) |
| 그 외                                 | 토글 활성. 현재 구독 여부로 켜짐/꺼짐 표시        |

- **켜기** (사용자 클릭 핸들러 안에서): SW 등록 → `Notification.requestPermission()` → `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: NEXT_PUBLIC_VAPID_PUBLIC_KEY })` → `save_push_subscription` RPC
- **끄기**: `subscription.unsubscribe()` → `push_subscriptions`에서 그 `endpoint` 행 삭제
- **로그아웃 시** 이 기기의 구독도 같은 방식으로 해제·삭제한다. 실패해도 로그아웃은 계속한다
- DB 함수(`savePushSubscription`, `deletePushSubscription`)는 `queries.ts`에 둔다

### 5. Realtime 구독 — `app/home/layout.tsx`

- membership으로 `familyId`가 생긴 뒤 `supabase.channel(...)`로 `transactions`의 `postgres_changes`를 구독한다. INSERT·UPDATE는 `filter: family_id=eq.{familyId}`, DELETE는 Supabase가 필터를 지원하지 않아 필터 없이 받는다(다른 가족 삭제에도 무해한 재조회가 한 번 일어남). 언마운트, 언마운트·`familyId` 변경 시 `removeChannel`
- 이벤트가 오면 거래에서 파생된 쿼리 키를 접두어로 무효화한다 (`["transactions", familyId]` 등 — 정확한 목록은 구현 계획에서 코드 기준으로 정리)
- 본인이 일으킨 이벤트도 거르지 않는다. 무효화가 한 번 더 일어날 뿐이다
- 백그라운드 복귀 시 재연결은 Supabase 클라이언트가 하고, 끊긴 사이의 변경은 React Query `refetchOnWindowFocus`가 메운다
- 토스트는 없다 — 화면이 바뀌는 것으로 충분하고, 앱에 토스트 체계가 없다

## 운영 설정 (사용자가 직접)

1. VAPID 키 생성: `pnpm dlx web-push generate-vapid-keys`
2. Vercel·로컬 `.env.local` 환경변수
   - `NEXT_PUBLIC_VAPID_PUBLIC_KEY`
   - `VAPID_PRIVATE_KEY`
   - `VAPID_SUBJECT` (`mailto:...`)
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `PUSH_DISPATCH_SECRET` (임의의 긴 문자열)
3. Supabase 대시보드에서 `pg_cron`·`pg_net` 활성화, Vault에 `push_dispatch_url`·`push_dispatch_secret` 등록 (시크릿은 2의 `PUSH_DISPATCH_SECRET`과 같은 값)
4. 마이그레이션 `006` 적용

## 오류 처리

| 상황                          | 동작                                                 |
| ----------------------------- | ---------------------------------------------------- |
| dispatch 라우트 실패·타임아웃 | 해당 알림 누락. 재시도 없음                          |
| 구독 만료(404/410)            | 구독 행 삭제                                         |
| 그 밖의 푸시 오류             | 로그만 남기고 다음 구독 계속                         |
| 시크릿 불일치                 | 401, 아무것도 보내지 않음                            |
| 알림 켜기 중 권한 거부        | 토글은 꺼진 상태로, "브라우저 설정에서 허용" 안내    |
| `save_push_subscription` 실패 | 브라우저 구독을 `unsubscribe()`로 되돌리고 오류 표시 |

## 테스트

- **단위 (vitest)**: `buildPushPayload`, `isExpiredSubscriptionError`, `getPushSupportState`, 받는 사람 선택(입력자 제외)
- **SQL (SQL Editor 수동 확인)** — 절차를 `.claude/rules/`에 남긴다
  - 커서가 없는 멤버: 첫 호출에서 과거 거래가 나오지 않는다
  - 마지막 추가가 2분 미만인 묶음은 나오지 않는다
  - 2분이 지난 묶음은 한 번만 나오고, 다음 호출에서는 나오지 않는다
- **실기기**
  - 데스크톱 크롬 두 프로필(가족 두 계정): 한쪽에서 추가 → 2~3분 뒤 다른 쪽에 알림, 본인에게는 없음
  - iOS 홈 화면 PWA에서 알림 수신과 클릭 이동
  - 앱을 열어 둔 상태에서 상대방이 추가·수정·삭제 → 목록 즉시 갱신

## 문서 갱신

- `.claude/rules/schema.md`: 새 테이블 2개, RPC, 마이그레이션 006
- `.claude/rules/supabase.md`: service role 클라이언트 사용 범위, push 구독 RLS가 본인 단위인 이유, Realtime 구독 위치
- `supabase/schema.sql`: 단일 진실 공급원이므로 006의 테이블·함수·publication 변경을 함께 반영
- `README.md`: 환경변수 목록과 Supabase 설정 단계(확장·Vault)에 푸시 관련 항목 추가

## 변경 이력

### 2026-12-02 — 즉시 발송 + 분류·금액 표시

- 사용자 요청으로 2분 묶음(cron)을 `transactions` INSERT 문 단위 트리거로 교체했다 (007).
- 1건이면 `닉네임 · 지출 12,000원 · 식비 > 함께외식`처럼 분류·금액을 보여주고, 메모는 제외한다.
- 여러 건이 한 문장으로 들어오면(샘플 데이터 등) 입력자별로 건수만 표시한다.
- 원래 "푸시 서버를 거치므로 금액 제외"라던 근거는 틀렸다. Web Push는 종단간 암호화(RFC 8291)라 푸시 서비스는 내용을 보지 못한다. 실제 고려점은 잠금 화면 노출이고, 그래서 메모를 뺐다.

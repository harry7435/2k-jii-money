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

function safeHostname(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "invalid url";
  }
}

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
          // endpoint는 그 자체로 발송 권한을 가진 URL이라 로그에는 호스트만 남긴다
          deps.logError(
            `blocked endpoint for subscription ${sub.id}`,
            safeHostname(sub.endpoint),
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

import { timingSafeEqual } from "node:crypto";
import { formatCurrency } from "@/src/lib/utils/formatters";

export type PushItem = {
  type: "income" | "expense" | "savings";
  amount: number;
  /** "중분류 > 소분류" 또는 "중분류". 카테고리를 못 찾으면 null */
  category: string | null;
};

/** notify_push_on_transaction_insert() 트리거가 INSERT 문 하나당 입력자별로 보내는 한 건 */
export type PushEvent = {
  family_id: string;
  member_id: string;
  nickname: string;
  count: number;
  /** count가 1일 때만 있다 */
  item: PushItem | null;
};

export type PushSubscriptionRow = {
  id: string;
  member_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

export type PushPayload = { title: string; body: string; url: string };

function itemLabel(item: PushItem): string {
  if (item.type === "income") return "수입";
  if (item.type === "expense") return "지출";
  return item.amount < 0 ? "저축 인출" : "저축";
}

/**
 * Web Push 페이로드는 종단간 암호화(RFC 8291)라 푸시 서비스는 내용을 못 본다.
 * 다만 잠금 화면에는 그대로 뜨므로 분류·금액까지만 넣고 메모는 넣지 않는다.
 */
export function buildPushPayload(event: PushEvent): PushPayload {
  const { item } = event;
  const body =
    event.count === 1 && item
      ? `${event.nickname} · ${itemLabel(item)} ${formatCurrency(Math.abs(item.amount))}${item.category ? ` · ${item.category}` : ""}`
      : `${event.nickname}님이 내역 ${event.count}건을 추가했어요`;
  return { title: "우리집 가계부", body, url: "/home/transactions" };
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

const ITEM_TYPES = ["income", "expense", "savings"];

function parseItem(item: unknown): PushItem | null | undefined {
  if (item === null || item === undefined) return null;
  if (typeof item !== "object") return undefined;
  const i = item as Record<string, unknown>;
  if (
    typeof i.type !== "string" ||
    !ITEM_TYPES.includes(i.type) ||
    typeof i.amount !== "number" ||
    !Number.isFinite(i.amount) ||
    !(i.category === null || typeof i.category === "string")
  ) {
    return undefined;
  }
  return {
    type: i.type as PushItem["type"],
    amount: i.amount,
    category: i.category,
  };
}

export function parseEvents(body: unknown): PushEvent[] | null {
  if (typeof body !== "object" || body === null) return null;
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events)) return null;
  const parsed: PushEvent[] = [];
  for (const e of events) {
    if (
      typeof e !== "object" ||
      e === null ||
      typeof e.family_id !== "string" ||
      typeof e.member_id !== "string" ||
      typeof e.nickname !== "string" ||
      typeof e.count !== "number"
    ) {
      return null;
    }
    const item = parseItem(e.item);
    if (item === undefined) return null;
    parsed.push({
      family_id: e.family_id,
      member_id: e.member_id,
      nickname: e.nickname,
      count: e.count,
      item,
    });
  }
  return parsed;
}

export type DispatchDeps = {
  /** 같은 가족에서 입력자를 뺀 멤버의 구독 */
  fetchRecipients(event: PushEvent): Promise<PushSubscriptionRow[]>;
  send(sub: PushSubscriptionRow, payload: PushPayload): Promise<void>;
  deleteSubscription(id: string): Promise<void>;
  logError(message: string, err: unknown): void;
};

export type DispatchResult = { sent: number; removed: number; failed: number };

/**
 * 재시도하지 않는다 — pg_net은 응답과 무관하게 한 번만 보낸다. 한 구독·한 이벤트의 실패가
 * 나머지 발송을 막지 않게 각각 따로 잡는다.
 */
export async function dispatchEvents(
  events: PushEvent[],
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const result: DispatchResult = { sent: 0, removed: 0, failed: 0 };

  for (const event of events) {
    let recipients: PushSubscriptionRow[];
    try {
      recipients = await deps.fetchRecipients(event);
    } catch (err) {
      deps.logError(
        `recipients query failed for family ${event.family_id}`,
        err,
      );
      continue;
    }

    const payload = buildPushPayload(event);
    // 쿼리에서도 거르지만, 입력자 본인에게 가는 일은 여기서 한 번 더 막는다
    const targets = recipients.filter((s) => s.member_id !== event.member_id);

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

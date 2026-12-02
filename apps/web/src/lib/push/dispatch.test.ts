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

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
  hasVapidKey: true,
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
        hasVapidKey: true,
      }),
    ).toBe("ios-needs-install");
  });

  it("VAPID 공개키가 없으면 not-configured", () => {
    expect(
      getPushSupportState({ ...desktopChrome, hasVapidKey: false }),
    ).toBe("not-configured");
  });

  it("iOS 사파리 탭은 키가 없어도 설치 안내가 먼저다", () => {
    expect(
      getPushSupportState({
        ...desktopChrome,
        isIOS: true,
        hasVapidKey: false,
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

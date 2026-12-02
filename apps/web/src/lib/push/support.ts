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

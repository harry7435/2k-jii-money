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

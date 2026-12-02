// 푸시 전용 최소 service worker. 오프라인 캐시는 하지 않는다.
// 페이로드: { title, body, url } — app/api/push/dispatch/route.ts 참조

// 등록 직후 이 SW가 이미 열린 창을 제어하도록 한다. 아니면 그 창은 navigate()가 거부된다.
// 갱신된 SW가 열린 PWA 창이 모두 닫힐 때까지 기다리지 않고 바로 교체되게 한다.
self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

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
          try {
            await client.navigate(url);
            return;
          } catch {
            // 이 SW가 제어하지 않는 창은 navigate가 거부된다 — 새 창으로 연다
            break;
          }
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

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

// 通知を受け取るためだけの Service Worker。画面やデータは保存しない。
self.addEventListener("push", (event) => {
  let m = { title: "発注アシスト", body: "" };
  try {
    m = { ...m, ...event.data.json() };
  } catch {
    // 本文が読めないときは題名だけ出す
  }
  event.waitUntil(self.registration.showNotification(m.title, { body: m.body, icon: "/icon-192.png", badge: "/icon-192.png", lang: "ja" }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => "focus" in c);
      return open ? open.navigate("/").then((c) => (c ?? open).focus()) : self.clients.openWindow("/");
    }),
  );
});

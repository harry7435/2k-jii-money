import { NextResponse } from "next/server";
import * as webpush from "web-push";
import { createAdminClient } from "@/src/lib/supabase/admin";
import {
  dispatchBatches,
  isAuthorizedDispatch,
  parseBatches,
  type PushSubscriptionRow,
} from "@/src/lib/push/dispatch";

/**
 * Supabase pg_cron → dispatch_push_batches() → pg_net이 1분마다(묶음이 있을 때만) 호출한다.
 * proxy.ts matcher가 /api/*를 제외하므로 인가는 여기서 공유 시크릿으로 한다.
 */
export async function POST(request: Request) {
  if (
    !isAuthorizedDispatch(
      request.headers.get("x-push-secret"),
      process.env.PUSH_DISPATCH_SECRET,
    )
  ) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const batches = parseBatches(await request.json().catch(() => null));
  if (!batches) {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    console.error("[push] VAPID env is not set");
    return NextResponse.json({ error: "push not configured" }, { status: 500 });
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);

  const supabase = createAdminClient();

  const result = await dispatchBatches(batches, {
    async fetchRecipients(batch) {
      const { data, error } = await supabase
        .from("push_subscriptions")
        .select("id, member_id, endpoint, p256dh, auth")
        .eq("family_id", batch.family_id)
        .neq("member_id", batch.member_id);
      if (error) throw error;
      return (data ?? []) as PushSubscriptionRow[];
    },
    async send(sub, payload) {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        JSON.stringify(payload),
        { TTL: 60 * 60 * 12 },
      );
    },
    async deleteSubscription(id) {
      const { error } = await supabase
        .from("push_subscriptions")
        .delete()
        .eq("id", id);
      if (error) throw error;
    },
    logError: (message, err) => console.error(`[push] ${message}`, err),
  });

  return NextResponse.json(result);
}

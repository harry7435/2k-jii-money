"use client";

import { useEffect, useState } from "react";
import {
  disablePush,
  enablePush,
  getExistingSubscription,
  readPushEnv,
} from "@/src/lib/push/client";
import {
  getPushSupportState,
  type PushSupportState,
} from "@/src/lib/push/support";

const NOTICE: Record<Exclude<PushSupportState, "available">, string> = {
  "ios-needs-install":
    "홈 화면에 추가한 앱에서 켤 수 있어요. 사파리 공유 버튼 → '홈 화면에 추가'",
  "not-configured": "알림 기능이 아직 준비되지 않았어요",
  unsupported: "이 브라우저는 알림을 지원하지 않아요",
  denied:
    "알림이 차단되어 있어요. 브라우저 설정에서 이 사이트의 알림을 허용해 주세요",
};

// 이 기기에서만 켜고 끈다. 가족이 내역을 추가하면 입력이 멈춘 뒤 묶어서 알림이 온다.
export function PushNotificationSection() {
  // navigator는 SSR에 없으므로 마운트 후에 판정한다 (hydration 불일치 방지)
  const [support, setSupport] = useState<PushSupportState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // effect 본문에서 동기로 setState하면 연쇄 렌더가 생겨 마이크로태스크로 미룬다
    queueMicrotask(() => {
      const state = getPushSupportState(readPushEnv());
      setSupport(state);
      if (state !== "available") return;
      getExistingSubscription()
        .then((sub) => setEnabled(!!sub))
        .catch(() => setEnabled(false));
    });
  }, []);

  async function handleToggle() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (enabled) {
        await disablePush();
        setEnabled(false);
      } else {
        const result = await enablePush();
        if (result === "denied") {
          setSupport(getPushSupportState(readPushEnv()));
        } else {
          setEnabled(true);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "알림 설정을 바꾸지 못했어요",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white mt-2 px-5 py-4 space-y-2">
      <p className="text-xs font-semibold text-gray-500 uppercase">알림</p>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-gray-900">새 내역 알림</p>
          <p className="text-xs text-gray-400">
            가족이 내역을 추가하면 이 기기로 알려드려요
          </p>
        </div>
        <button
          role="switch"
          aria-checked={enabled}
          aria-label="새 내역 알림"
          onClick={handleToggle}
          disabled={support !== "available" || busy}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
            enabled ? "bg-teal-400" : "bg-gray-300"
          }`}
        >
          <span
            className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
              enabled ? "translate-x-5" : ""
            }`}
          />
        </button>
      </div>
      {support && support !== "available" && (
        <p className="text-xs text-gray-500">{NOTICE[support]}</p>
      )}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

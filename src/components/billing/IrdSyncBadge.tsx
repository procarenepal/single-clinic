import { useState } from "react";

import { addToast } from "@/components/ui/toast";
import { describeCbmsResponseCode } from "@/utils/cbmsResponseCodes";
import { IrdSyncHistoryModal } from "@/components/billing/IrdSyncHistoryModal";

/**
 * Shared IRD sync status pill (Synced / Failed + Retry / N/A) — used by
 * every billing list/detail view (appointment, pathology, pharmacy) so the
 * same state always renders with the same colors and copy, instead of four
 * independently hand-styled copies.
 *
 * `attempted` must reflect whether a real IRD sync call was ever made for
 * this record — NOT the record's own draft/finalized/paid workflow status.
 * The Java backend syncs synchronously at invoice CREATION time, entirely
 * independent of any later local status change, so gating this on
 * "finalized" or "paid" hides real Synced/Failed results behind an
 * unrelated step (and for a while, pharmacy's caller literally passed
 * `paymentStatus === "paid"` here, making the badge look payment-gated).
 * Pass `Boolean(record.cbmsResponseCode)` — set only when IRD sync was
 * actually attempted (irrespective of success) — never a workflow status.
 */
export function IrdSyncBadge({
  attempted,
  synced,
  recordId,
  invoiceType,
  onSynced,
  /** The record's own cbmsResponseCode, when it has one — the backend mirrors
   * this onto the record from every sync attempt. Shown directly under a
   * Failed badge (no click required) instead of making staff retry just to
   * learn why it's already failing. */
  responseCode,
  /** Set by the Java backend after its own automatic retry schedule (1m,
   * 5m, 30m, 2h, 12h) exhausts without success — the billing-help page
   * already documents this state and tells staff to click Retry Sync,
   * but until now nothing anywhere actually rendered it, so every
   * manual-review invoice looked identical to a plain, first-attempt
   * "Failed". */
  needsManualReview,
}: {
  attempted: boolean;
  synced: boolean;
  recordId: string;
  invoiceType: "appointment" | "pathology" | "pharmacy";
  onSynced?: () => void;
  responseCode?: string | null;
  needsManualReview?: boolean;
}) {
  const [liveReason, setLiveReason] = useState<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);

  if (!attempted) {
    return (
      <span className="text-[10px] text-text-muted/60">➖ N/A</span>
    );
  }

  // Shared across the Synced and Failed branches below — a synced invoice
  // can still be worth checking (e.g. it succeeded only on the 3rd try),
  // and seeing the full history is how staff tell a one-off blip apart
  // from a persistent problem worth escalating.
  const historyModal = (
    <IrdSyncHistoryModal
      invoiceType={invoiceType}
      isOpen={isHistoryOpen}
      recordId={recordId}
      onClose={() => setIsHistoryOpen(false)}
    />
  );

  if (synced) {
    return (
      <div className="flex flex-col gap-1 items-start">
        <span className="text-[10px] bg-success-50 text-success-600 px-1.5 py-0.5 rounded font-medium border border-success-200">
          ✅ Synced
        </span>
        <button
          className="text-[10px] text-primary hover:underline"
          type="button"
          onClick={() => setIsHistoryOpen(true)}
        >
          History
        </button>
        {historyModal}
      </div>
    );
  }

  const handleRetry = async () => {
    if (isRetrying) return;
    setIsRetrying(true);
    try {
      const { retryIrdSync } = await import("@/services/irdCbmsService");
      const res = await retryIrdSync(recordId, invoiceType);

      if (res.success) {
        addToast({ title: "IRD Sync successful!", color: "success" });
        onSynced?.();
      } else {
        setLiveReason(res.message || null);
        addToast({
          title: "IRD Sync failed",
          description: res.message,
          color: "danger",
        });
      }
    } catch (e) {
      addToast({ title: "Error during retry sync", color: "danger" });
    } finally {
      setIsRetrying(false);
    }
  };

  // Prefer what this attempt just said (liveReason) over the record's own
  // stored code, so a second failure explains itself without a page reload.
  const reason = liveReason || describeCbmsResponseCode(responseCode);

  return (
    <div className="flex flex-col gap-1 items-start max-w-[220px]">
      {needsManualReview ? (
        <span
          className="text-[10px] bg-orange-50 text-orange-700 px-1.5 py-0.5 rounded font-medium border border-orange-200"
          title="The automatic retry schedule has been exhausted — click Retry Sync once the underlying issue is resolved."
        >
          🔶 Needs Manual Review
        </span>
      ) : (
        <span className="text-[10px] bg-danger-50 text-danger-600 px-1.5 py-0.5 rounded font-medium border border-danger-200">
          ⚠️ Failed
        </span>
      )}
      {reason && (
        <p className="text-[10px] text-text-muted leading-snug">{reason}</p>
      )}
      <div className="flex items-center gap-2">
        <button
          className="text-[10px] text-primary hover:underline"
          type="button"
          onClick={handleRetry}
        >
          Retry Sync
        </button>
        <button
          className="text-[10px] text-primary hover:underline"
          type="button"
          onClick={() => setIsHistoryOpen(true)}
        >
          History
        </button>
      </div>
      {historyModal}
    </div>
  );
}

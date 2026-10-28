import { useEffect, useState } from "react";

import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
} from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { describeCbmsResponseCode } from "@/utils/cbmsResponseCodes";

interface IrdSyncHistoryModalProps {
  isOpen: boolean;
  recordId: string;
  invoiceType: "appointment" | "pathology" | "pharmacy";
  onClose: () => void;
}

const formatAttemptTime = (iso: string) => {
  const d = new Date(iso);

  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
};

/**
 * Every IRD sync attempt for one invoice, not just the latest code the
 * record itself carries (all IrdSyncBadge's "Failed" pill has ever shown).
 * Answers the question staff actually have when something keeps failing:
 * is this the SAME error every time (a real, persistent problem worth
 * escalating), or did it fail once and recover on its own.
 */
export function IrdSyncHistoryModal({
  isOpen,
  recordId,
  invoiceType,
  onClose,
}: IrdSyncHistoryModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<
    Array<{ attemptAt: string; responseCode: string | null; success: boolean }>
  >([]);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;

    setLoading(true);
    setError(null);

    (async () => {
      try {
        const { getIrdSyncHistory } = await import("@/services/irdCbmsService");
        const history = await getIrdSyncHistory(recordId, invoiceType);

        if (!cancelled) setEntries(history);
      } catch (e: any) {
        if (!cancelled) setError(e.message || "Could not load sync history.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, recordId, invoiceType]);

  return (
    <Modal isOpen={isOpen} size="lg" onClose={onClose}>
      <ModalContent>
        <ModalHeader>IRD Sync History</ModalHeader>
        <ModalBody>
          {loading && (
            <p className="text-[13px] text-text-muted">Loading sync history...</p>
          )}

          {!loading && error && (
            <p className="text-[13px] text-danger">{error}</p>
          )}

          {!loading && !error && entries.length === 0 && (
            <p className="text-[13px] text-text-muted">
              No sync attempts recorded for this invoice yet.
            </p>
          )}

          {!loading && !error && entries.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-[12px] text-text-muted">
                {entries.length} attempt{entries.length === 1 ? "" : "s"}, newest first.
              </p>
              <div className="border border-border-base rounded divide-y divide-border-base max-h-[400px] overflow-y-auto">
                {entries.map((entry, i) => (
                  <div key={i} className="flex flex-col gap-1 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-text">
                        {formatAttemptTime(entry.attemptAt)}
                      </span>
                      {entry.success ? (
                        <span className="text-[10px] bg-success-50 text-success-600 px-1.5 py-0.5 rounded font-medium border border-success-200 shrink-0">
                          ✅ Success
                        </span>
                      ) : (
                        <span className="text-[10px] bg-danger-50 text-danger-600 px-1.5 py-0.5 rounded font-medium border border-danger-200 shrink-0">
                          ⚠️ Failed
                        </span>
                      )}
                    </div>
                    {entry.responseCode && (
                      <p className="text-[11px] text-text-muted">
                        Code: <span className="font-mono">{entry.responseCode}</span>
                      </p>
                    )}
                    {!entry.success && (
                      <p className="text-[11px] text-text-muted leading-snug">
                        {describeCbmsResponseCode(entry.responseCode) ||
                          "No further detail recorded for this attempt."}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button color="default" variant="light" onPress={onClose}>
            Close
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

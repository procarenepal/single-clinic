import type React from "react";
import { useState } from "react";
import { Button } from "@heroui/button";
import { Card, CardBody, CardHeader } from "@heroui/card";
import { IoShieldCheckmarkOutline, IoWarningOutline } from "react-icons/io5";

import { useAuthContext } from "@/context/AuthContext";
import { addToast } from "@/components/ui/toast";
import { appointmentBillingService } from "@/services/appointmentBillingService";

/**
 * ONE-TIME admin utility — not linked from any nav, reachable only by
 * direct URL. Issues the credit note that should have been filed for a
 * specific package refund (Acne Scar Treatment, patient
 * xo2XWGzpl3612OTipJPk, original invoice WSNjMnfo5Qb8Tf5F5bPz) but never
 * was, because the billing backend happened to be down (SIGTERM'd,
 * confirmed via nginx's error log) at the exact second the refund ran —
 * issuePartialCreditNote's own best-effort try/catch swallowed the
 * failure with no visible symptom. The wallet refund itself (NPR 12,500,
 * cash, for 2 of 4 unused sessions) already completed correctly; only
 * the IRD-facing paperwork offsetting it was missed.
 *
 * Every value below is hardcoded to this ONE case, read fresh from
 * production immediately before writing this file — not a general
 * "retry any credit note" tool, so it can't be pointed at the wrong
 * record. Delete this file (and its App.tsx route) once used.
 */

const ORIGINAL_BILLING_ID = "WSNjMnfo5Qb8Tf5F5bPz";
const ORIGINAL_INVOICE_NUMBER = "INV-2083.084-0128";
const PACKAGE_NAME = "Acne Scar Treatment - 4 Sessions";
const UNUSED_SESSIONS = 2;
const TOTAL_SESSIONS = 4;
const RATIO = UNUSED_SESSIONS / TOTAL_SESSIONS; // 0.5
const REFUND_METHOD = "cash";
const ORIGINAL_REFUND_REASON = "test";
const REASON = `Refund for ${UNUSED_SESSIONS} unused session(s) of ${PACKAGE_NAME}. Reason: ${ORIGINAL_REFUND_REASON}`;

export default function FixMissingCreditNotePage() {
  const { currentUser, isClinicAdmin, isLoading: isAuthLoading } =
    useAuthContext();
  const [armed, setArmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<
    { ok: true; invoiceNumber: string | null } | { ok: false; error: string } | null
  >(null);

  if (!isAuthLoading && !isClinicAdmin()) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center gap-3">
        <IoShieldCheckmarkOutline className="text-text-muted" size={48} />
        <h2 className="text-xl font-semibold">Access Denied</h2>
        <p className="text-text-muted max-w-md">
          You need clinic administrator privileges to use this tool.
        </p>
      </div>
    );
  }

  const handleIssue = async () => {
    setSubmitting(true);
    try {
      const newCreditNoteId = await appointmentBillingService.issuePartialCreditNote(
        ORIGINAL_BILLING_ID,
        RATIO,
        REASON,
        currentUser?.uid || "system",
        { refundWallet: false, refundMethod: REFUND_METHOD },
      );

      if (newCreditNoteId) {
        setResult({ ok: true, invoiceNumber: newCreditNoteId });
        addToast({
          title: "Credit Note Issued",
          description: "The missing credit note has been filed.",
          color: "success",
        });
      } else {
        setResult({
          ok: false,
          error:
            "The function returned no credit note id — it may have been skipped (e.g. already exists, or the original invoice was never IRD-synced). Check the browser console for the exact reason it logged.",
        });
      }
    } catch (err) {
      setResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  let resultBanner: React.ReactNode = null;

  if (result) {
    if (result.ok) {
      const success = result;

      resultBanner = (
        <div className="rounded-lg border border-success-300 bg-success-50 p-4 text-success-800">
          Credit note issued successfully
          {success.invoiceNumber ? ` (id: ${success.invoiceNumber})` : ""}.
          You can verify it from the Appointment Billing list. This page
          can now be deleted.
        </div>
      );
    } else {
      // Same cast appointmentBillingService.resolveItemFieldsFromAppointmentType
      // and billing-counter.tsx's resolveServiceFields use for the identical
      // issue — this union's discriminant doesn't narrow cleanly here.
      const failure = result as { ok: false; error: string };

      resultBanner = (
        <div className="rounded-lg border border-danger-300 bg-danger-50 p-4 text-danger-800">
          Failed: {failure.error}
        </div>
      );
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-6">
      <Card>
        <CardHeader className="flex-col items-start gap-1">
          <h1 className="text-lg font-semibold">
            One-Time Fix: Missing Credit Note
          </h1>
          <p className="text-sm text-default-500">
            Issues the credit note that should have been filed for one
            specific refund, but wasn't because the billing backend was
            briefly down at that exact moment.
          </p>
        </CardHeader>
        <CardBody className="space-y-4 text-sm">
          <div className="rounded-lg border border-default-200 p-4 space-y-1.5">
            <p>
              <strong>Original invoice:</strong> {ORIGINAL_INVOICE_NUMBER}
            </p>
            <p>
              <strong>Package:</strong> {PACKAGE_NAME}
            </p>
            <p>
              <strong>Unused sessions being reversed:</strong>{" "}
              {UNUSED_SESSIONS} of {TOTAL_SESSIONS} ({Math.round(RATIO * 100)}%)
            </p>
            <p>
              <strong>Refund method:</strong> {REFUND_METHOD} (already paid
              out — this will NOT refund the wallet again, only file the
              matching IRD paperwork)
            </p>
            <p>
              <strong>Reason recorded on the credit note:</strong> "{REASON}"
            </p>
          </div>

          {!result && (
            <div className="rounded-lg border border-warning-300 bg-warning-50 p-4 flex gap-2">
              <IoWarningOutline className="text-warning-600 shrink-0 mt-0.5" />
              <p className="text-warning-800">
                This creates a real, negative-amount invoice and files it
                with IRD. It is safe to click more than once by accident —
                the underlying function refuses to issue a second credit
                note for the same original invoice — but it is not
                reversible once it succeeds. Confirm the details above match
                before proceeding.
              </p>
            </div>
          )}

          {resultBanner}

          {!result?.ok && (
            <div className="flex items-center gap-3">
              {!armed ? (
                <Button color="warning" variant="flat" onPress={() => setArmed(true)}>
                  I've checked the details above
                </Button>
              ) : (
                <Button
                  color="danger"
                  isLoading={submitting}
                  onPress={handleIssue}
                >
                  Issue Credit Note Now
                </Button>
              )}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

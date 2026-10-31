import { useState } from "react";

import { PatientPackage } from "@/types/models";
import { patientPackageService } from "@/services/patientPackageService";
import { clinicService } from "@/services/clinicService";
import { useAuthContext } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { addToast } from "@/components/ui/toast";
import { printHtmlViaIframe } from "@/utils/printHtmlViaIframe";
import { generateNextVisitSlipHTML } from "@/utils/nextVisitSlipPrinting";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";

/**
 * Set (or clear) a PatientPackage's next-session visit date, with a
 * one-click printable slip offered right after saving — shared between the
 * Patient Wallet tab's always-available "Schedule Next Visit" action and
 * the front-office checkout flow's post-session-consumed toast, so both
 * surfaces behave identically rather than carrying two parallel versions
 * of the same form.
 */
export default function ScheduleNextVisitModal({
  pkg,
  patient,
  clinicId,
  onClose,
  onScheduled,
}: {
  pkg: PatientPackage;
  patient: { name: string; regNumber?: string; mobile?: string };
  /** Falls back to pkg.clinicId when the host page doesn't have one in context. */
  clinicId?: string;
  onClose: () => void;
  /** Called after a successful save, before the modal closes — lets the host refresh its own package/appointment state. */
  onScheduled?: () => void;
}) {
  const { currentUser } = useAuthContext();
  // toISOString() reads the UTC date, which is the PREVIOUS day once past
  // local midnight minus the UTC offset (e.g. any time before 5:45 AM in
  // Nepal) — formatLocalDate reads the Date's own local y/m/d instead, so
  // reopening this modal shows the date that was actually set, not one day
  // earlier.
  const [dateValue, setDateValue] = useState(
    pkg.nextVisitDate ? formatLocalDate(new Date(pkg.nextVisitDate)) : "",
  );
  const [submitting, setSubmitting] = useState(false);

  const printSlip = async (dateStr: string) => {
    try {
      const resolvedClinicId = clinicId || pkg.clinicId;
      const [clinic, layoutConfig] = await Promise.all([
        clinicService.getClinicById(resolvedClinicId),
        clinicService.getPrintLayoutConfig(resolvedClinicId),
      ]);
      const nextSessionNumber = pkg.usedSessions + 1;
      const lastCompleted = [...(pkg.sessions || [])]
        .reverse()
        .find((s) => s.status === "completed");

      const html = generateNextVisitSlipHTML(
        {
          slipNo: pkg.id.slice(0, 8).toUpperCase(),
          issuedAt: new Date(),
          patient,
          packageName: pkg.packageName,
          completedSessionNumber: pkg.usedSessions > 0 ? pkg.usedSessions : undefined,
          nextSessionNumber,
          totalSessions: pkg.totalSessions,
          // dateStr is a bare "YYYY-MM-DD" from the <input type="date">
          // picker — new Date() parses that as UTC midnight, which rolls
          // back to the PREVIOUS day once rendered in a timezone ahead of
          // UTC (e.g. Nepal, UTC+5:45): picking Nov 1 printed/saved as Oct
          // 31. parseLocalDate reads it as local midnight instead.
          nextVisitDate: parseLocalDate(dateStr),
          performedBy: lastCompleted?.clinicianName,
          issuedBy: currentUser?.displayName || undefined,
        },
        clinic,
        layoutConfig,
      );

      printHtmlViaIframe(html);
    } catch (error) {
      console.error("Error printing next visit slip:", error);
      addToast({
        title: "Could Not Print Slip",
        description:
          error instanceof Error ? error.message : "Failed to print the next visit slip.",
        color: "danger",
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;

    try {
      setSubmitting(true);
      await patientPackageService.setNextVisitDate(
        pkg.id,
        // Same UTC-midnight pitfall as printSlip above — parse the
        // "YYYY-MM-DD" input value as local time, not UTC.
        dateValue ? parseLocalDate(dateValue) : null,
        currentUser.uid,
      );

      addToast({
        title: dateValue ? "Next Visit Scheduled" : "Next Visit Date Cleared",
        description: dateValue
          ? `Next session for ${pkg.packageName} set for ${parseLocalDate(dateValue).toLocaleDateString()}.`
          : undefined,
        color: "success",
        action: dateValue
          ? { label: "Print Slip", onClick: () => void printSlip(dateValue) }
          : undefined,
      });
      onScheduled?.();
      onClose();
    } catch (error) {
      addToast({
        title: "Could Not Schedule Next Visit",
        description:
          error instanceof Error ? error.message : "Failed to update the next visit date.",
        color: "danger",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
      onClick={onClose}
    >
      <div
        className="bg-surface border border-border-base rounded shadow-2xl max-w-sm w-full overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-border-base bg-surface-2 flex justify-between items-center">
          <h3 className="text-[14px] font-semibold text-text-main">
            Schedule Next Visit
          </h3>
        </div>
        <form className="p-4 space-y-4" onSubmit={handleSubmit}>
          <p className="text-[12.5px] text-text-muted">
            {pkg.packageName} — session{" "}
            <span className="font-semibold text-text-main">
              {pkg.usedSessions + 1} of {pkg.totalSessions}
            </span>
          </p>
          <div>
            <label className="text-[12px] font-medium text-text-muted mb-1 block">
              Next Visit Date
            </label>
            <input
              className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary bg-white"
              min={formatLocalDate()}
              type="date"
              value={dateValue}
              onChange={(e) => setDateValue(e.target.value)}
            />
            <p className="text-[10.5px] text-text-muted mt-1">
              Leave blank and save to clear the current date.
            </p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              color="default"
              disabled={submitting}
              variant="bordered"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button color="primary" isLoading={submitting} type="submit">
              {dateValue ? "Save" : "Clear Date"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

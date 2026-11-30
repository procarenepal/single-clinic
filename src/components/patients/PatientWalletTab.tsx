import { useState, useEffect, useRef } from "react";
import {
  IoWalletOutline,
  IoAddOutline,
  IoTimeOutline,
  IoArrowForwardOutline,
  IoCashOutline,
  IoCheckmarkCircleOutline,
  IoCalendarOutline,
  IoPrintOutline,
} from "react-icons/io5";
import { Link } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";

import {
  Patient,
  WalletTransaction,
  PatientPackage,
  AppointmentBillingSettings,
} from "@/types/models";
import { walletService } from "@/services/walletService";
import { patientPackageService } from "@/services/patientPackageService";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { clinicService } from "@/services/clinicService";
import { appointmentBillingService } from "@/services/appointmentBillingService";
import { useAuthContext } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { addToast } from "@/components/ui/toast";
import { db } from "@/config/firebase";
import { REFUND_METHOD_OPTIONS } from "@/components/billing/ItemizedCreditNoteModal";
import {
  PaymentCapture,
  initialPaymentCapture,
  paymentCaptureProblem,
  type PaymentCaptureValue,
} from "@/components/billing/PaymentCapture";
import { printHtmlViaIframe } from "@/utils/printHtmlViaIframe";
import { generateNextVisitSlipHTML } from "@/utils/nextVisitSlipPrinting";
import {
  generateSessionReceiptHTML,
  sessionTicketFromWalletNote,
} from "@/utils/sessionReceiptPrinting";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";
import ScheduleNextVisitModal from "@/components/packages/ScheduleNextVisitModal";

/**
 * How many sessions of a package can actually be refunded right now.
 *
 * Mirrors refundUnusedSessions exactly: already-used and already-refunded
 * sessions are gone, and a ticket reserved for a booked visit
 * ("in-progress") is spoken for until that visit is cancelled. Suggest a
 * number the server would reject and staff hit an error they cannot act on.
 */
const refundableSessions = (pkg: PatientPackage): number =>
  Math.max(
    (pkg.totalSessions || 0) -
      (pkg.usedSessions || 0) -
      (pkg.refundedSessions || 0) -
      (pkg.sessions || []).filter((t) => t.status === "in-progress").length,
    0,
  );

export default function PatientWalletTab({ patient }: { patient: Patient }) {
  const { clinicId, currentUser } = useAuthContext();
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [amount, setAmount] = useState("");
  // Previously a hardcoded <select> (cash/card/eSewa/Khalti) that never
  // even fetched billingSettings, unlike every other screen that captures
  // a payment — a clinic-disabled method still showed here, and a
  // clinic-added custom method never did.
  const [billingSettings, setBillingSettings] =
    useState<AppointmentBillingSettings | null>(null);
  const [capture, setCapture] = useState<PaymentCaptureValue>({
    method: "cash",
    reference: "",
  });
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [currentBalance, setCurrentBalance] = useState(
    patient.walletBalance || 0,
  );

  const [activePackages, setActivePackages] = useState<PatientPackage[]>([]);
  const [loadingPackages, setLoadingPackages] = useState(true);

  const [refundPkg, setRefundPkg] = useState<PatientPackage | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  // How many of the still-unused sessions are being given up. Separate from
  // the amount so a partial refund leaves the rest of the package usable.
  const [refundSessions, setRefundSessions] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundMethod, setRefundMethod] = useState("cash");
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const [loadingSuggestedAmount, setLoadingSuggestedAmount] = useState(false);

  // "Log Session" — records a visit against an already-paid package
  // directly from this tab, skipping the full front-office check-in flow
  // (see logStandaloneSession in patientPackageService.ts).
  const [logSessionPkg, setLogSessionPkg] = useState<PatientPackage | null>(
    null,
  );
  const [clinicians, setClinicians] = useState<
    {
      id: string;
      name: string;
      type: "doctor" | "expert";
      defaultCommission?: number;
    }[]
  >([]);
  const [logClinicianKey, setLogClinicianKey] = useState("");
  const [logSubmitting, setLogSubmitting] = useState(false);
  // Synchronous reentrancy guards for handleAddFunds/handleLogSession — a
  // same-tick double-click lands before React flushes the submitting
  // state's re-render, so the button's disabled attribute alone doesn't
  // block it. Same pattern as front-office-desk.tsx's runGuarded.
  const addFundsSubmittingRef = useRef(false);
  const logSessionSubmittingRef = useRef(false);
  // Optional — set alongside Log Session, or left blank and set later from
  // the Session Checklist's "Schedule Next Visit" action.
  const [logNextVisitDate, setLogNextVisitDate] = useState("");

  // "Schedule Next Visit" — set/edit when the package's next pending
  // session is expected, independent of logging a session (works for the
  // normal front-office checkout flow too, where staff didn't use Log
  // Session at all). The modal itself is ScheduleNextVisitModal, shared
  // with front-office-desk.tsx's post-checkout toast action.
  const [nextVisitPkg, setNextVisitPkg] = useState<PatientPackage | null>(
    null,
  );

  useEffect(() => {
    loadTransactions();
    loadPackages();
    loadClinicians();
    if (clinicId) {
      appointmentBillingService
        .getBillingSettings(clinicId)
        .then((settings) => {
          setBillingSettings(settings);
          setCapture((prev) =>
            prev.reference ? prev : initialPaymentCapture(settings),
          );
        })
        .catch((err) =>
          console.error("Error loading billing settings for wallet tab:", err),
        );
    }
  }, [patient.id, clinicId]);

  const loadClinicians = async () => {
    if (!clinicId) return;
    try {
      const [doctors, experts] = await Promise.all([
        doctorService.getDoctors(clinicId),
        expertService.getExperts(clinicId),
      ]);

      setClinicians([
        ...doctors
          .filter((d: any) => d.isActive !== false)
          .map((d) => ({
            id: d.id,
            name: d.name,
            type: "doctor" as const,
            defaultCommission: (d as any).defaultCommission,
          })),
        ...experts
          .filter((e: any) => e.isActive !== false)
          .map((e) => ({
            id: e.id,
            name: e.name,
            type: "expert" as const,
            defaultCommission: (e as any).defaultCommission,
          })),
      ]);
    } catch (error) {
      console.error("Error loading clinicians for session log:", error);
    }
  };

  const handleLogSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logSessionPkg || !currentUser || !logClinicianKey) return;
    if (logSessionSubmittingRef.current) return;

    const clinician = clinicians.find(
      (c) => `${c.type}:${c.id}` === logClinicianKey,
    );

    if (!clinician) return;

    try {
      logSessionSubmittingRef.current = true;
      setLogSubmitting(true);
      await patientPackageService.logStandaloneSession(
        logSessionPkg,
        patient.name,
        clinician,
        currentUser.uid,
      );

      // Best-effort, same reasoning as the commission step inside
      // logStandaloneSession itself — the session is already recorded and
      // must not be rolled back just because this optional follow-up write
      // failed.
      if (logNextVisitDate) {
        try {
          await patientPackageService.setNextVisitDate(
            logSessionPkg.id,
            // logNextVisitDate is a bare "YYYY-MM-DD" from the date picker
            // — new Date() parses that as UTC midnight, which rolls back to
            // the previous day once rendered in a timezone ahead of UTC
            // (Nepal is UTC+5:45). parseLocalDate reads it as local
            // midnight instead — same fix as ScheduleNextVisitModal.
            parseLocalDate(logNextVisitDate),
            currentUser.uid,
          );
        } catch (nextVisitError) {
          console.error(
            "Error setting next visit date after logging session:",
            nextVisitError,
          );
        }
      }

      addToast({
        title: "Session Logged",
        description: `1 session of ${logSessionPkg.packageName} recorded for ${clinician.name}.`,
        color: "success",
      });
      // Print immediately — "this just happened, hand over proof" — same
      // reasoning as why the Advance Receipt prints right after a deposit.
      handlePrintSessionReceipt(
        logSessionPkg,
        clinician.name,
        logSessionPkg.usedSessions + 1,
      ).catch((receiptError) =>
        console.error("Error printing session receipt:", receiptError),
      );
      setLogSessionPkg(null);
      setLogClinicianKey("");
      setLogNextVisitDate("");
      loadPackages();
      loadTransactions();
    } catch (error) {
      addToast({
        title: "Could Not Log Session",
        description:
          error instanceof Error ? error.message : "Failed to log session.",
        color: "danger",
      });
    } finally {
      logSessionSubmittingRef.current = false;
      setLogSubmitting(false);
    }
  };

  const handlePrintSessionReceipt = async (
    pkg: PatientPackage,
    performedBy: string,
    sessionNumber: number,
  ) => {
    const resolvedClinicId = clinicId || pkg.clinicId;
    const [clinic, layoutConfig] = await Promise.all([
      clinicService.getClinicById(resolvedClinicId),
      clinicService.getPrintLayoutConfig(resolvedClinicId),
    ]);

    const html = generateSessionReceiptHTML(
      {
        receiptNo: pkg.id.slice(0, 8).toUpperCase(),
        date: new Date(),
        patient: {
          name: patient.name,
          regNumber: patient.regNumber,
          mobile: patient.mobile,
        },
        packageName: pkg.packageName,
        sessionNumber,
        totalSessions: pkg.totalSessions,
        performedBy,
        loggedBy: currentUser?.displayName || undefined,
      },
      clinic,
      layoutConfig,
    );

    printHtmlViaIframe(html);
  };

  /**
   * Reprint the receipt for a session already in Transaction History.
   *
   * Distinct from handlePrintSessionReceipt above, which stamps "now"
   * because it fires the moment the session is logged. A reprint has to
   * carry the date the session was actually performed and the clinician
   * who actually performed it — reading those off the package's own
   * ticket — or the reissued copy quietly disagrees with the original.
   */
  const handleReprintSessionReceipt = async (t: WalletTransaction) => {
    const ticket = sessionTicketFromWalletNote(t.notes);
    const pkg = activePackages.find((p) => p.id === t.referenceId);

    if (!ticket || !pkg) return;

    const fromTicket = (pkg.sessions || []).find(
      (s) => s.sessionNumber === ticket,
    );
    const fromHistory = (pkg.sessionHistory || [])[ticket - 1];

    try {
      const resolvedClinicId = clinicId || pkg.clinicId;
      const [clinic, layoutConfig] = await Promise.all([
        clinicService.getClinicById(resolvedClinicId),
        clinicService.getPrintLayoutConfig(resolvedClinicId),
      ]);

      const html = generateSessionReceiptHTML(
        {
          receiptNo: pkg.id.slice(0, 8).toUpperCase(),
          // The wallet row's own timestamp is the fallback: it is written
          // in the same operation as the ticket, so it is the session's
          // moment even when an older package has no consumedAt recorded.
          date:
            fromTicket?.consumedAt ||
            fromHistory?.consumedAt ||
            new Date(t.createdAt),
          patient: {
            name: patient.name,
            regNumber: patient.regNumber,
            mobile: patient.mobile,
          },
          packageName: pkg.packageName,
          sessionNumber: ticket,
          totalSessions: pkg.totalSessions,
          performedBy:
            fromTicket?.clinicianName || fromHistory?.clinicianName || "—",
          loggedBy: currentUser?.displayName || undefined,
        },
        clinic,
        layoutConfig,
      );

      printHtmlViaIframe(html);
    } catch (err) {
      console.error("Error reprinting session receipt:", err);
      addToast({
        title: "Could not print the receipt",
        description: "The session record was found but the receipt could not be generated.",
        color: "danger",
      });
    }
  };

  const handlePrintNextVisitSlip = async (pkg: PatientPackage) => {
    if (!pkg.nextVisitDate) return;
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
          patient: {
            name: patient.name,
            regNumber: patient.regNumber,
            mobile: patient.mobile,
          },
          packageName: pkg.packageName,
          completedSessionNumber: pkg.usedSessions > 0 ? pkg.usedSessions : undefined,
          nextSessionNumber,
          totalSessions: pkg.totalSessions,
          nextVisitDate: new Date(pkg.nextVisitDate),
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

  const loadPackages = async () => {
    if (!clinicId) return;
    try {
      setLoadingPackages(true);
      const data = await patientPackageService.getPatientPackages(
        patient.id,
        clinicId,
      );

      setActivePackages(data.filter((p) => p.status !== "expired"));
    } catch (error) {
      console.error("Error loading patient packages:", error);
    } finally {
      setLoadingPackages(false);
    }
  };

  const openRefundModal = async (pkg: PatientPackage) => {
    setRefundPkg(pkg);
    setRefundReason("");
    setRefundAmount("");
    setRefundMethod("cash");
    setLoadingSuggestedAmount(true);
    try {
      const pkgSnap = await getDoc(doc(db, "treatmentPackages", pkg.packageId));
      const walletCreditAmount = pkgSnap.exists()
        ? pkgSnap.data().walletCreditAmount || 0
        : 0;
      const unusedSessions = refundableSessions(pkg);

      setRefundSessions(String(unusedSessions));
      // Must match refundUnusedSessions's own cap EXACTLY, including which
      // per-session figure it uses: the sale-time perSessionValue when the
      // package has one, the catalogue only as the legacy fallback. Suggest
      // the other one and the very next submit is rejected for exceeding a
      // cap the user never saw.
      //
      // Rounding order matters too — rounding per session and then
      // multiplying is not the same as multiplying and rounding once
      // (50,000 over 6: round(50000/6)*3 = 24,999, round(50000*3/6) =
      // 25,000), so this mirrors the server's order as well as its inputs.
      const sessionCost =
        typeof pkg.perSessionValue === "number"
          ? pkg.perSessionValue
          : pkg.totalSessions > 0
            ? Math.round((walletCreditAmount / pkg.totalSessions) * 100) / 100
            : 0;
      const suggested = Math.round(sessionCost * unusedSessions * 100) / 100;

      setRefundAmount(String(suggested));
    } catch (error) {
      console.error("Error computing suggested refund amount:", error);
    } finally {
      setLoadingSuggestedAmount(false);
    }
  };

  const handleRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundPkg || !currentUser) return;

    const amountNum = parseFloat(refundAmount);

    if (isNaN(amountNum) || amountNum <= 0) {
      addToast({
        title: "Invalid amount",
        description: "Please enter a valid refund amount",
        color: "warning",
      });

      return;
    }
    const unusedNow = refundableSessions(refundPkg);
    const sessionsNum = parseInt(refundSessions, 10);

    if (!Number.isInteger(sessionsNum) || sessionsNum < 1 || sessionsNum > unusedNow) {
      addToast({
        title: "Invalid session count",
        description: `Choose between 1 and ${unusedNow} session(s) to refund.`,
        color: "warning",
      });

      return;
    }
    if (!refundReason.trim()) {
      addToast({
        title: "Reason required",
        description: "Please enter a reason for this refund",
        color: "warning",
      });

      return;
    }

    try {
      setRefundSubmitting(true);
      const { walletAdjustmentFailed, creditNoteFiled } =
        await patientPackageService.refundUnusedSessions(
          refundPkg.id,
          amountNum,
          refundReason.trim(),
          currentUser.uid,
          refundMethod,
          sessionsNum,
        );

      const methodLabel =
        REFUND_METHOD_OPTIONS.find((o) => o.key === refundMethod)?.label ||
        refundMethod;

      addToast({
        title: "Refund Processed",
        description:
          refundMethod === "wallet"
            ? `${sessionsNum} session(s) refunded — NPR ${amountNum.toLocaleString()} stays as wallet credit (already there from the original purchase).${sessionsNum < unusedNow ? ` ${unusedNow - sessionsNum} session(s) still usable.` : " Package closed."}`
            : `${sessionsNum} session(s) refunded — NPR ${amountNum.toLocaleString()} returned (${methodLabel}), matching wallet credit removed.${sessionsNum < unusedNow ? ` ${unusedNow - sessionsNum} session(s) still usable.` : " Package closed."}`,
        color: "success",
      });

      // The money has gone back either way. If IRD did not see the
      // reversal, that is an accounting problem staff have to resolve
      // outside the app — it must not be a line in a log nobody reads.
      if (!creditNoteFiled) {
        addToast({
          title: "Refund done — but NOT filed with IRD",
          description:
            "This invoice already has a credit note, and only one is allowed per invoice. The refund is recorded, but the filed revenue has not been reduced. Tell your accountant to reverse this manually.",
          color: "danger",
          duration: 20000,
        });
      }

      // The full package value was credited to the wallet at purchase, so
      // the unused portion being refunded is already sitting in the
      // balance — "wallet" method is a no-op here (nothing to add); any
      // other method needs that matching credit removed, which the
      // service already did server-side (unless walletAdjustmentFailed).
      // No local balance patch needed here — loadTransactions() below
      // always re-reads the real stored balance fresh (AUDIT-020).

      if (walletAdjustmentFailed) {
        addToast({
          title: "Wallet Balance Not Fully Corrected",
          description: `Could not remove the matching NPR ${amountNum.toLocaleString()} wallet credit — the patient's balance may be too low (they may have already spent some of it elsewhere). Please review their wallet manually.`,
          color: "warning",
          duration: 10000,
        });
      }

      setRefundPkg(null);
      loadTransactions();
      loadPackages();
    } catch (error) {
      addToast({
        title: "Refund Failed",
        description:
          error instanceof Error ? error.message : "Failed to process refund.",
        color: "danger",
      });
    } finally {
      setRefundSubmitting(false);
    }
  };

  const loadTransactions = async () => {
    if (!clinicId) return;
    try {
      setLoading(true);
      const [data, patientSnap] = await Promise.all([
        walletService.getPatientTransactions(patient.id, clinicId),
        getDoc(doc(db, "patients", patient.id)),
      ]);

      setTransactions(data);
      // Always a fresh read of the stored balance, never a locally-mutated
      // guess — AUDIT-020. The old code seeded currentBalance once from the
      // patient prop at mount and then hand-patched it in handleAddFunds/
      // handleRefund only, so any other path that moves this patient's
      // wallet (another tab, another staff member, a future call site that
      // forgets to call setCurrentBalance — e.g. handleLogSession already
      // doesn't) left the number shown here silently wrong, sometimes
      // contradicting the transaction list rendered right below it.
      if (patientSnap.exists()) {
        setCurrentBalance(patientSnap.data()?.walletBalance || 0);
      }
    } catch (error) {
      console.error("Error loading wallet transactions:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleAddFunds = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !currentUser) return;
    if (addFundsSubmittingRef.current) return;

    const depositAmount = parseFloat(amount);

    if (isNaN(depositAmount) || depositAmount <= 0) {
      addToast({
        title: "Invalid amount",
        description: "Please enter a valid amount",
        color: "warning",
      });

      return;
    }

    const captureProblem = paymentCaptureProblem(billingSettings, capture);

    if (captureProblem) {
      addToast({
        title: "Invalid payment method",
        description: captureProblem,
        color: "warning",
      });

      return;
    }

    try {
      addFundsSubmittingRef.current = true;
      setSubmitting(true);
      await walletService.addFunds(
        patient.id,
        clinicId,
        depositAmount,
        capture.method,
        notes,
        currentUser.uid,
        undefined,
        undefined,
        capture.reference || undefined,
      );

      addToast({
        title: "Funds Added",
        description: `Successfully added NPR ${depositAmount} to wallet.`,
        color: "success",
      });
      setAmount("");
      setNotes("");
      setShowAddModal(false);
      // No local balance patch needed here — loadTransactions() below
      // always re-reads the real stored balance fresh (AUDIT-020).
      loadTransactions();
    } catch (error) {
      addToast({
        title: "Error",
        description: "Failed to add funds",
        color: "danger",
      });
    } finally {
      addFundsSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Header & Balance Card */}
      <div className="bg-surface border border-border-base rounded-[10px] p-6 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
            <IoWalletOutline className="w-6 h-6 text-primary" />
          </div>
          <div>
            <h3 className="text-[13px] text-text-muted font-medium uppercase tracking-wide">
              Available Balance
            </h3>
            <p className="text-[28px] font-bold text-text-main leading-tight">
              NPR {currentBalance.toLocaleString()}
            </p>
          </div>
        </div>
        <Button
          color="primary"
          startContent={<IoAddOutline className="w-4 h-4" />}
          onClick={() => setShowAddModal(true)}
        >
          Add Funds
        </Button>
      </div>

      {/* Active Packages (Visual Session Tracking) */}
      {!loadingPackages && activePackages.length > 0 && (
        <div className="bg-surface border border-border-base rounded-[10px] overflow-hidden">
          <div className="px-5 py-4 border-b border-border-base bg-surface-2 flex items-center gap-2">
            <h3 className="text-[14px] font-semibold text-text-main">
              Active Packages & Sessions
            </h3>
          </div>
          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            {activePackages.map((pkg) => (
              <div
                key={pkg.id}
                className="border border-border-base rounded-lg p-4 bg-surface-2/30 flex flex-col gap-3"
              >
                <div className="flex justify-between items-start">
                  <div>
                    <h4 className="text-[14px] font-bold text-text-main">
                      {pkg.packageName}
                    </h4>
                    <p className="text-[12px] text-text-muted mt-0.5">
                      Purchased: {pkg.createdAt.toLocaleDateString()}
                    </p>
                    {pkg.expiresAt && (
                      <p
                        className={`text-[11px] font-medium mt-1 ${
                          pkg.expiresAt < new Date()
                            ? "text-red-500"
                            : pkg.expiresAt <
                                new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
                              ? "text-orange-500"
                              : "text-text-muted"
                        }`}
                      >
                        {pkg.expiresAt < new Date()
                          ? "Expired on: "
                          : "Expires: "}{" "}
                        {pkg.expiresAt.toLocaleDateString()}
                      </p>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-bold uppercase px-2 py-0.5 rounded border ${
                      pkg.status === "completed"
                        ? "bg-emerald-50 text-emerald-600 border-emerald-200"
                        : pkg.status === "expired"
                          ? "bg-red-50 text-red-600 border-red-200"
                          : pkg.status === "refunded"
                            ? "bg-surface-3 text-text-muted border-border-base"
                            : "bg-primary/10 text-primary border-primary/20"
                    }`}
                  >
                    {pkg.status}
                  </span>
                </div>

                {pkg.status === "refunded" ? (
                  <p className="text-[11px] text-text-muted italic">
                    Refunded NPR {(pkg.refundedAmount || 0).toLocaleString()}{" "}
                    for {pkg.refundedSessions} unused session(s)
                    {pkg.refundReason ? ` — "${pkg.refundReason}"` : ""}
                  </p>
                ) : (
                  pkg.totalSessions - pkg.usedSessions > 0 && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        color="primary"
                        size="sm"
                        startContent={
                          <IoCheckmarkCircleOutline className="w-3.5 h-3.5" />
                        }
                        onClick={() => {
                          setLogSessionPkg(pkg);
                          setLogClinicianKey("");
                          setLogNextVisitDate("");
                        }}
                      >
                        Log Session
                      </Button>
                      <Button
                        size="sm"
                        startContent={
                          <IoCashOutline className="w-3.5 h-3.5" />
                        }
                        variant="bordered"
                        onClick={() => openRefundModal(pkg)}
                      >
                        Refund Unused Sessions
                      </Button>
                    </div>
                  )
                )}

                <div>
                  <div className="flex justify-between items-center mb-1.5">
                    <span className="text-[12px] font-medium text-text-main">
                      Sessions Progress
                    </span>
                    <span className="text-[12px] font-bold text-primary">
                      {pkg.usedSessions} / {pkg.totalSessions} Used
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {pkg.sessions && pkg.sessions.length > 0
                      ? pkg.sessions.map((session, i) => (
                          <div
                            key={i}
                            className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold border-2 transition-all ${
                              session.status === "completed"
                                ? "bg-primary border-primary text-white"
                                : session.status === "in-progress"
                                  ? "bg-orange-100 border-orange-400 text-orange-600 animate-pulse"
                                  : "bg-surface border-border-base text-text-muted"
                            }`}
                            title={`Ticket ${i + 1}: ${session.status.toUpperCase()}`}
                          >
                            {i + 1}
                          </div>
                        ))
                      : // Fallback for legacy packages without explicit tickets
                        Array.from({ length: pkg.totalSessions }).map(
                          (_, i) => (
                            <div
                              key={i}
                              className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold border-2 transition-all ${
                                i < pkg.usedSessions
                                  ? "bg-primary border-primary text-white"
                                  : "bg-surface border-border-base text-text-muted"
                              }`}
                              title={
                                i < pkg.usedSessions
                                  ? `Session ${i + 1} Used`
                                  : `Session ${i + 1} Available`
                              }
                            >
                              {i + 1}
                            </div>
                          ),
                        )}
                  </div>
                  {pkg.sessions && pkg.sessions.length > 0 ? (
                    <div className="mt-4 pt-3 border-t border-border-base/50">
                      <span className="text-[11.5px] font-semibold text-text-muted mb-2 block tracking-wide uppercase">
                        Session Checklist
                      </span>
                      <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1 custom-scrollbar">
                        {pkg.sessions.map((session, idx) => {
                          const isNextUp =
                            session.status === "pending" &&
                            idx === pkg.usedSessions;

                          return (
                            <div
                              key={idx}
                              className={`rounded px-2.5 py-1.5 border text-[11px] ${
                                isNextUp
                                  ? "bg-primary/5 border-primary/30"
                                  : "bg-surface/80 border-border-base/30"
                              }`}
                            >
                              <div className="flex justify-between items-center">
                                <div className="flex items-center gap-2">
                                  <span className="text-text-main font-semibold">
                                    Ticket #{session.sessionNumber}
                                  </span>
                                  <span
                                    className={`text-[9px] uppercase px-1.5 py-0.5 rounded border ${
                                      session.status === "completed"
                                        ? "bg-primary/10 text-primary border-primary/20"
                                        : session.status === "in-progress"
                                          ? "bg-orange-50 text-orange-600 border-orange-200"
                                          : "bg-surface text-text-muted border-border-base"
                                    }`}
                                  >
                                    {session.status}
                                  </span>
                                </div>
                                {session.status === "completed" &&
                                  session.consumedAt && (
                                    <span className="text-text-muted flex items-center gap-1.5">
                                      <IoTimeOutline className="w-3 h-3" />
                                      {new Date(
                                        session.consumedAt,
                                      ).toLocaleDateString()}
                                      {session.clinicianName && (
                                        <>
                                          <span className="w-1 h-1 rounded-full bg-border-base mx-0.5" />
                                          {session.clinicianName}
                                        </>
                                      )}
                                    </span>
                                  )}
                                {session.status === "in-progress" && (
                                  <span className="text-orange-500 flex items-center gap-1.5 italic">
                                    Currently with Doctor/Expert
                                  </span>
                                )}
                              </div>
                              {isNextUp && (
                                <div className="flex justify-between items-center mt-1.5 pt-1.5 border-t border-primary/20">
                                  {pkg.nextVisitDate ? (
                                    <span className="text-primary font-semibold flex items-center gap-1.5">
                                      <IoCalendarOutline className="w-3 h-3" />
                                      Next visit:{" "}
                                      {new Date(
                                        pkg.nextVisitDate,
                                      ).toLocaleDateString()}
                                    </span>
                                  ) : (
                                    <span className="text-text-muted italic">
                                      No next visit date set
                                    </span>
                                  )}
                                  <div className="flex items-center gap-2">
                                    <button
                                      className="text-primary font-semibold underline-offset-2 hover:underline"
                                      type="button"
                                      onClick={() => setNextVisitPkg(pkg)}
                                    >
                                      {pkg.nextVisitDate ? "Edit" : "Schedule"}
                                    </button>
                                    {pkg.nextVisitDate && (
                                      <button
                                        className="text-primary flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                                        title="Print next visit slip"
                                        type="button"
                                        onClick={() =>
                                          handlePrintNextVisitSlip(pkg)
                                        }
                                      >
                                        <IoPrintOutline className="w-3 h-3" />
                                        Print
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    pkg.sessionHistory &&
                    pkg.sessionHistory.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-border-base/50">
                        <span className="text-[11.5px] font-semibold text-text-muted mb-2 block tracking-wide uppercase">
                          Usage History
                        </span>
                        <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1 custom-scrollbar">
                          {pkg.sessionHistory.map((history, idx) => (
                            <div
                              key={idx}
                              className="flex justify-between items-center text-[11px] bg-surface/80 rounded px-2.5 py-1.5 border border-border-base/30"
                            >
                              <span className="text-text-main font-semibold">
                                Session {idx + 1}
                              </span>
                              <span className="text-text-muted flex items-center gap-1.5">
                                <IoTimeOutline className="w-3 h-3" />
                                {history.consumedAt.toLocaleDateString()}
                                <span className="w-1 h-1 rounded-full bg-border-base mx-0.5" />
                                {history.clinicianName || "Unknown"}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Transactions List */}
      <div className="bg-surface border border-border-base rounded-[10px] overflow-hidden">
        <div className="px-5 py-4 border-b border-border-base bg-surface-2 flex items-center gap-2">
          <IoTimeOutline className="w-4 h-4 text-primary" />
          <h3 className="text-[14px] font-semibold text-text-main">
            Transaction History
          </h3>
        </div>
        <div className="p-0">
          {loading ? (
            <div className="p-8 text-center text-text-muted text-[13px]">
              Loading transactions...
            </div>
          ) : transactions.length === 0 ? (
            <div className="p-8 text-center text-text-muted text-[13px]">
              No wallet transactions found.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[600px]">
                <thead>
                  <tr className="bg-surface-2/50 border-b border-border-base text-[11px] uppercase tracking-wider text-text-muted">
                    <th className="px-5 py-3 font-medium">Date</th>
                    <th className="px-5 py-3 font-medium">Type</th>
                    <th className="px-5 py-3 font-medium">Amount</th>
                    <th className="px-5 py-3 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((t) => (
                    <tr
                      key={t.id}
                      className="border-b border-border-base last:border-0 hover:bg-surface-2/30 transition-colors"
                    >
                      <td className="px-5 py-3 text-[13px] text-text-main">
                        {new Date(t.createdAt).toLocaleDateString()}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold uppercase ${
                            t.type === "deposit" || t.type === "refund"
                              ? "bg-emerald-50 text-emerald-600 border border-emerald-200"
                              : "bg-rose-50 text-rose-600 border border-rose-200"
                          }`}
                        >
                          {t.type}
                        </span>
                      </td>
                      <td
                        className={`px-5 py-3 text-[13.5px] font-semibold ${t.type === "deposit" || t.type === "refund" ? "text-emerald-600" : "text-rose-600"}`}
                      >
                        {t.type === "deposit" || t.type === "refund"
                          ? "+"
                          : "-"}{" "}
                        NPR {t.amount.toLocaleString()}
                      </td>
                      <td className="px-5 py-3 text-[12px] text-text-muted">
                        {t.type === "deposit" ? (
                          <>
                            Paid via{" "}
                            <span className="capitalize">
                              {t.paymentMethod}
                            </span>
                            {t.paymentReference && (
                              <span className="text-text-muted/80">
                                {" "}
                                · Ref {t.paymentReference}
                              </span>
                            )}
                          </>
                        ) : t.type === "refund" ? (
                          // A refund references what it reverses: a package
                          // (unused sessions) or an invoice (cancel / credit
                          // note). Every refund used to be captioned
                          // "Package refund".
                          t.referenceType === "package" ? (
                            "Package refund"
                          ) : (
                            "Invoice refund"
                          )
                        ) : t.referenceType === "package" ? (
                          // Package-session deductions reference a
                          // patientPackage id, not an invoice — there's no
                          // invoice to link to (no charge was made), so
                          // don't render a broken "Used on Invoice" link.
                          "Package session used"
                        ) : t.referenceType === "appointment" ? (
                          // Standing credit claimed at check-in references
                          // the appointment it was earmarked to, not an
                          // invoice yet — the visit isn't billed until
                          // checkout, so there's no invoice to link to.
                          "Used as visit deposit"
                        ) : (
                          <div className="flex items-center gap-1 flex-wrap">
                            Used on Invoice
                            {t.referenceId ? (
                              <Link
                                className="text-primary hover:underline font-medium inline-flex items-center gap-0.5"
                                title={t.referenceId}
                                to={`/dashboard/appointments-billing/${t.referenceId}`}
                              >
                                {t.referenceId.substring(0, 8)}...
                                <IoArrowForwardOutline className="w-3 h-3" />
                              </Link>
                            ) : (
                              "Unknown"
                            )}
                          </div>
                        )}
                        {t.notes && (
                          <div className="mt-0.5 text-[11px] italic">
                            "{t.notes}"
                          </div>
                        )}
                        {/* Reprinting a session receipt belongs here: this
                            is the only per-session record staff can find
                            after the fact — the package card above shows
                            the package, not its individual visits. Hidden
                            when the package can no longer be resolved (an
                            expired one is filtered out of the list), since
                            the receipt needs its name and session count. */}
                        {sessionTicketFromWalletNote(t.notes) !== null &&
                          activePackages.some((p) => p.id === t.referenceId) && (
                            <button
                              className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                              type="button"
                              onClick={() => handleReprintSessionReceipt(t)}
                            >
                              <IoPrintOutline className="w-3 h-3" />
                              Print receipt
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Add Funds Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="bg-surface border border-border-base rounded shadow-2xl max-w-sm w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-border-base bg-surface-2 flex justify-between items-center">
              <h3 className="text-[14px] font-semibold text-text-main">
                Add Funds to Wallet
              </h3>
            </div>
            <form className="p-4 space-y-4" onSubmit={handleAddFunds}>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Amount (NPR)
                </label>
                <input
                  required
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary"
                  min="1"
                  placeholder="e.g. 50000"
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </div>
              <PaymentCapture
                idPrefix="wallet-add-funds"
                settings={billingSettings}
                value={capture}
                onChange={setCapture}
              />
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Notes (Optional)
                </label>
                <input
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary"
                  placeholder="e.g. Deposit for laser package"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  color="default"
                  disabled={submitting}
                  variant="bordered"
                  onClick={() => setShowAddModal(false)}
                >
                  Cancel
                </Button>
                <Button color="primary" isLoading={submitting} type="submit">
                  Add Funds
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Log Session Modal */}
      {logSessionPkg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
          onClick={() => setLogSessionPkg(null)}
        >
          <div
            className="bg-surface border border-border-base rounded shadow-2xl max-w-sm w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-border-base bg-surface-2 flex justify-between items-center">
              <h3 className="text-[14px] font-semibold text-text-main">
                Log Session
              </h3>
            </div>
            <form className="p-4 space-y-4" onSubmit={handleLogSession}>
              <p className="text-[12.5px] text-text-muted">
                {logSessionPkg.packageName} —{" "}
                <span className="font-semibold text-text-main">
                  {logSessionPkg.usedSessions + 1} of{" "}
                  {logSessionPkg.totalSessions}
                </span>{" "}
                will be marked used. No new charge — this session is already
                paid for.
              </p>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Clinician <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary bg-white"
                  value={logClinicianKey}
                  onChange={(e) => setLogClinicianKey(e.target.value)}
                >
                  <option value="">-- Select Clinician --</option>
                  <optgroup label="Doctors">
                    {clinicians
                      .filter((c) => c.type === "doctor")
                      .map((c) => (
                        <option key={`doctor:${c.id}`} value={`doctor:${c.id}`}>
                          {c.name}
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Experts">
                    {clinicians
                      .filter((c) => c.type === "expert")
                      .map((c) => (
                        <option key={`expert:${c.id}`} value={`expert:${c.id}`}>
                          {c.name}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </div>
              {logSessionPkg.usedSessions + 1 < logSessionPkg.totalSessions && (
                <div>
                  <label className="text-[12px] font-medium text-text-muted mb-1 block">
                    Next Visit Date (optional)
                  </label>
                  <input
                    className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary bg-white"
                    min={formatLocalDate()}
                    type="date"
                    value={logNextVisitDate}
                    onChange={(e) => setLogNextVisitDate(e.target.value)}
                  />
                  <p className="text-[10.5px] text-text-muted mt-1">
                    When the patient should come back for session{" "}
                    {logSessionPkg.usedSessions + 2} of{" "}
                    {logSessionPkg.totalSessions}. Can also be set later from
                    the Session Checklist.
                  </p>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  color="default"
                  disabled={logSubmitting}
                  variant="bordered"
                  onClick={() => setLogSessionPkg(null)}
                >
                  Cancel
                </Button>
                <Button
                  color="primary"
                  disabled={!logClinicianKey}
                  isLoading={logSubmitting}
                  type="submit"
                >
                  Log Session
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Schedule Next Visit Modal */}
      {nextVisitPkg && (
        <ScheduleNextVisitModal
          clinicId={clinicId}
          patient={{
            name: patient.name,
            regNumber: patient.regNumber,
            mobile: patient.mobile,
          }}
          pkg={nextVisitPkg}
          onClose={() => setNextVisitPkg(null)}
          onScheduled={loadPackages}
        />
      )}

      {/* Refund Unused Sessions Modal */}
      {refundPkg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm px-4"
          onClick={() => setRefundPkg(null)}
        >
          <div
            className="bg-surface border border-border-base rounded shadow-2xl max-w-sm w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-border-base bg-surface-2 flex justify-between items-center">
              <h3 className="text-[14px] font-semibold text-text-main">
                Refund Unused Sessions
              </h3>
            </div>
            <form className="p-4 space-y-4" onSubmit={handleRefund}>
              <p className="text-[12.5px] text-text-muted">
                {refundPkg.packageName} —{" "}
                <span className="font-semibold text-text-main">
                  {refundPkg.totalSessions - refundPkg.usedSessions}
                </span>{" "}
                unused session(s) of {refundPkg.totalSessions}.
              </p>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Sessions to refund
                </label>
                <input
                  required
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary"
                  max={refundableSessions(refundPkg)}
                  min="1"
                  step="1"
                  type="number"
                  value={refundSessions}
                  onChange={(e) => setRefundSessions(e.target.value)}
                />
                <p className="text-[11px] text-text-muted mt-1">
                  Refund fewer than all of them and the rest stay usable — the
                  package only closes once none are left.
                </p>
              </div>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Refund Amount (NPR)
                </label>
                <input
                  required
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary"
                  disabled={loadingSuggestedAmount}
                  min="1"
                  placeholder={loadingSuggestedAmount ? "Calculating..." : ""}
                  type="number"
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                />
                <p className="text-[11px] text-text-muted mt-1">
                  Suggested amount based on unused sessions — editable for a
                  partial/negotiated refund.
                </p>
              </div>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Refund Method <span className="text-red-500">*</span>
                </label>
                <select
                  className="w-full h-9 px-3 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary bg-surface"
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value)}
                >
                  {REFUND_METHOD_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-text-muted mt-1">
                  How the amount is actually being given back. Choose
                  "Wallet credit" to leave it as spendable credit at this
                  clinic instead of handing back cash/card.
                </p>
              </div>
              <div>
                <label className="text-[12px] font-medium text-text-muted mb-1 block">
                  Reason <span className="text-red-500">*</span>
                </label>
                <textarea
                  required
                  className="w-full px-3 py-2 text-[13px] border border-border-base rounded focus:outline-none focus:border-primary resize-none"
                  placeholder="e.g. Patient relocating, unable to complete sessions"
                  rows={2}
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  color="default"
                  disabled={refundSubmitting}
                  variant="bordered"
                  onClick={() => setRefundPkg(null)}
                >
                  Cancel
                </Button>
                <Button color="danger" isLoading={refundSubmitting} type="submit">
                  Confirm Refund
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

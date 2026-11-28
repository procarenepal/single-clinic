import React, { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  format,
  parseISO,
  isToday,
  isFuture,
  isPast,
  startOfDay,
  startOfMonth,
} from "date-fns";
import { parseLocalDate, formatLocalDate } from "@/utils/localDate";
import { useUrlState } from "@/hooks/useUrlState";
import {
  IoSearchOutline,
  IoCloseOutline,
  IoChevronBack,
  IoChevronForward,
  IoRefreshOutline,
  IoEllipsisVertical,
  IoListOutline,
  IoGridOutline,
  IoAddOutline,
  IoTrashOutline,
  IoWarningOutline,
  IoDownloadOutline,
  IoCalendarOutline,
  IoEyeOutline,
  IoPencilOutline,
  IoPersonOutline,
} from "react-icons/io5";

import { title } from "@/components/primitives";
import { Button } from "@/components/ui/button";
import { TableSkeleton, Spinner } from "@/components/ui";
import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@/components/ui/dropdown";
import { useAuthContext } from "@/context/AuthContext";
import { addToast } from "@/components/ui/toast";
import { appointmentService } from "@/services/appointmentService";
import { appointmentBillingService } from "@/services/appointmentBillingService";
import { patientPackageService } from "@/services/patientPackageService";
import { auditLogService } from "@/services/auditLogService";
import { walletService } from "@/services/walletService";
import {
  reverseVisitPlan,
  canCompleteCheckout,
} from "@/services/core/visitLifecycleCore";
import { patientService } from "@/services/patientService";
import { doctorService } from "@/services/doctorService";
import { expertService } from "@/services/expertService";
import { appointmentTypeService } from "@/services/appointmentTypeService";
import { sendConfirmedSMS } from "@/services/sendMessageService";
import {
  Appointment,
  Patient,
  Doctor,
  Expert,
  AppointmentType,
} from "@/types/models";
import {
  getBlinkingCssClass,
  getAppointmentColorById,
} from "@/utils/appointmentColors";
import { withDoctorPrefix } from "@/utils/clinicianName";

/**
 * A package's scheduled next-visit date, shaped to fit this page's existing
 * Appointment-driven filtering/sorting/rendering so it needs no parallel
 * pipeline — never written to Firestore, built fresh from PatientPackage on
 * load. Carries just enough of Appointment's shape for getTodayAppointments/
 * getUpcomingAppointments/getPastAppointments and both render paths to treat
 * it like a normal row; isPackageFollowUp is what they branch on to skip the
 * actions a synthetic entry can't actually support (status change, edit,
 * cancel — there's no real appointment underneath to apply those to).
 */
interface PackageFollowUpAppointment extends Appointment {
  isPackageFollowUp: true;
  packageId: string;
  packageName: string;
  /** Denormalized from the package's last completed session, if any. */
  lastClinicianName?: string;
}

// Status color helper
const getStatusColorCls = (status: string) => {
  switch (status?.toLowerCase()) {
    case "confirmed":
      return "bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/20";
    case "scheduled":
      return "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20";
    case "in-progress":
      return "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20";
    case "completed":
      return "bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20";
    case "cancelled":
    case "no-show":
      return "bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20";
    default:
      return "bg-surface-2 text-text-muted border-border-base";
  }
};

const Avatar = ({ name }: { name: string }) => {
  const initials =
    name
      .replace(/[^A-Za-z ]/g, "")
      .split(" ")
      .filter((x) => x)
      .map((n) => n[0])
      .join("")
      .substring(0, 2)
      .toUpperCase() || "?";

  return (
    <div className="w-8 h-8 rounded border border-border-base bg-surface text-text-muted flex items-center justify-center text-[11px] font-bold shrink-0">
      {initials}
    </div>
  );
};

function Pagination({
  total,
  page,
  onChange,
}: {
  total: number;
  page: number;
  onChange: (p: number) => void;
}) {
  if (total <= 1) return null;

  return (
    <div className="flex items-center gap-1.5">
      <button
        aria-label="Previous page"
        className="w-9 h-9 flex items-center justify-center rounded border border-border-base text-text-muted hover:bg-surface-2 hover:text-primary hover:border-primary/50 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
        disabled={page === 1}
        onClick={() => onChange(Math.max(1, page - 1))}
      >
        <IoChevronBack className="w-5 h-5" />
      </button>
      <span className="text-[13px] font-medium text-text-main px-3">
        Page {page} of {total}
      </span>
      <button
        aria-label="Next page"
        className="w-9 h-9 flex items-center justify-center rounded border border-border-base text-text-muted hover:bg-surface-2 hover:text-primary hover:border-primary/50 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
        disabled={page === total}
        onClick={() => onChange(Math.min(total, page + 1))}
      >
        <IoChevronForward className="w-5 h-5" />
      </button>
    </div>
  );
}

function CustomModal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  isDanger = false,
}: any) {
  if (!isOpen) return null;
  const bodyEl =
    document.getElementById("dashboard-scroll-container") || document.body;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="bg-surface rounded border border-border-base shadow-xl max-w-md w-full mx-4 relative z-10 animate-in fade-in zoom-in-95 duration-200">
        <div
          className={`px-5 py-4 border-b border-border-base flex justify-between items-center ${isDanger ? "bg-red-500/5" : "bg-surface-2"}`}
        >
          <h3
            className={`font-semibold text-[15px] flex items-center gap-2 ${isDanger ? "text-red-500" : "text-text-main"}`}
          >
            {isDanger ? <IoWarningOutline className="w-5 h-5" /> : null}
            {title}
          </h3>
          <button
            className="text-text-muted hover:text-text-main"
            onClick={onClose}
          >
            <IoCloseOutline className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 text-[14px] text-text-muted text-left">
          {children}
        </div>
        {footer && (
          <div className="px-5 py-3 border-t border-border-base bg-surface-2 flex justify-end gap-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    bodyEl,
  );
}

export default function AppointmentsPage() {
  const navigate = useNavigate();

  const { clinicId, userData, currentUser, isClinicAdmin: checkAdmin, isSystemOwner: checkOwner } = useAuthContext();
  // URL-backed, like every sibling list page — this was the one holdout
  // still using plain useState, so every filter reset on navigate-away-
  // and-back (opening a patient/appointment and hitting Back).
  const [searchQuery, setSearchQuery] = useUrlState("q", "");
  const [selectedStatus, setSelectedStatus] = useUrlState("status", "all");
  const [selectedDoctor, setSelectedDoctor] = useUrlState("doctorId", "all");
  // useUrlState only handles strings; selectedDate stays a Date | null at
  // every call site below, converted at this one boundary.
  const [selectedDateStr, setSelectedDateStr] = useUrlState("date", "");
  const selectedDate = selectedDateStr ? parseLocalDate(selectedDateStr) : null;
  const setSelectedDate = (d: Date | null) =>
    setSelectedDateStr(d ? formatLocalDate(d) : "");
  const [selectedTab, setSelectedTab] = useUrlState("tab", "today");
  // The tabbed view's Today/Upcoming/Past split IS its date semantics —
  // it never consults selectedDate (see the matchesDate filter below) by
  // design. A ?date= deep link needs the table layout to actually show
  // that date, or landing here would silently ignore it — handled as a
  // one-time mount effect below (not a dynamic default) so later
  // clearing the date filter doesn't snap the layout back on its own.
  const [layoutType, setLayoutType] = useUrlState<"tabbed" | "table">(
    "layout",
    "tabbed",
  );

  // Pagination cursor, deliberately NOT URL-backed (see useUrlState's own
  // doc comment) — losing "page 3" on return is acceptable; it always
  // resets to 1.
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [currentDoctorId, setCurrentDoctorId] = useState<string | null>(null);
  const [isExpertUser, setIsExpertUser] = useState(false);
  const [isDoctorResolved, setIsDoctorResolved] = useState(false);

  // Hover and status change state
  const [hoveredAppointment, setHoveredAppointment] = useState<string | null>(
    null,
  );
  const [updatingStatus, setUpdatingStatus] = useState<string | null>(null);

  useEffect(() => {
    if (selectedDateStr && layoutType === "tabbed") {
      setLayoutType("table");
    }
    // Mount-only: a deep link's date should pick the layout once, not
    // every time selectedDateStr/layoutType happen to change afterward.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Data state
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<Expert[]>([]);
  const [appointmentTypes, setAppointmentTypes] = useState<AppointmentType[]>(
    [],
  );
  // A package's "Next Visit Date" (set from the Wallet tab / front-office
  // checkout) is a plain reminder field on the PatientPackage — no real
  // Appointment is ever booked for it, so it was invisible here, which made
  // it easy for staff to lose track of a scheduled follow-up. These are
  // synthetic, Appointment-shaped rows (never written to Firestore) merged
  // into the same list purely for visibility — see PackageFollowUpAppointment.
  const [packageFollowUps, setPackageFollowUps] = useState<
    PackageFollowUpAppointment[]
  >([]);
  const itemsPerPage = 6;

  const isClinicAdmin = checkAdmin() || checkOwner();

  // Load static supporting data
  useEffect(() => {
    let cancelled = false;
    const loadData = async () => {
      if (!clinicId || !userData) return;
      setError(null);
      try {
        const userRole = userData.role;
        const isAdmin = userRole === "clinic-admin";
        let doctorId: string | null = null;
        let isLocalExpert = false;

        const userEmail = currentUser?.email || userData?.email;

        if (!isAdmin && userEmail) {
          try {
            const [matchingDoctor, matchingExpert] = await Promise.all([
              doctorService.getDoctorByEmail(userEmail, clinicId),
              expertService.getExpertByEmail(userEmail, clinicId),
            ]);

            const matchingProvider = matchingDoctor || matchingExpert;

            if (matchingProvider) {
              doctorId = matchingProvider.id;
              isLocalExpert = !!matchingExpert;
              setCurrentDoctorId(doctorId);
              setIsExpertUser(isLocalExpert);
            }
          } catch (error) {
            console.error("Error checking provider linkage:", error);
          }
        } else {
          setCurrentDoctorId(null);
        }

        const [
          patientsData,
          doctorsData,
          expertsData,
          appointmentTypesData,
          packagesData,
        ] = await Promise.all([
          patientService.getPatients(clinicId),
          doctorService.getDoctors(clinicId),
          expertService.getExpertsByClinic(clinicId).catch(() => []),
          appointmentTypeService.getAppointmentTypesByClinic(clinicId),
          patientPackageService
            .getPatientPackagesByClinic(clinicId)
            .catch(() => []),
        ]);

        if (!cancelled) {
          setPatients(patientsData);
          setDoctors(doctorsData);
          setExperts(expertsData);
          setAppointmentTypes(appointmentTypesData);
          setPackageFollowUps(
            packagesData
              .filter((pkg) => pkg.status === "active" && pkg.nextVisitDate)
              .map((pkg): PackageFollowUpAppointment => {
                const lastCompleted = [...(pkg.sessions || [])]
                  .reverse()
                  .find((s) => s.status === "completed");

                return {
                  id: `pkgvisit:${pkg.id}`,
                  patientId: pkg.patientId,
                  clinicId: pkg.clinicId,
                  branchId: pkg.branchId || pkg.clinicId,
                  doctorId: "unknown",
                  appointmentDate: pkg.nextVisitDate as Date,
                  appointmentTypeId: "unknown",
                  appointmentType: "followup",
                  status: "scheduled",
                  reason: `Package Follow-up — ${pkg.packageName} (session ${pkg.usedSessions + 1} of ${pkg.totalSessions})`,
                  registrationDate: pkg.nextVisitDate as Date,
                  createdAt: pkg.updatedAt || pkg.createdAt,
                  updatedAt: pkg.updatedAt || pkg.createdAt,
                  createdBy: "system",
                  isPackageFollowUp: true,
                  packageId: pkg.id,
                  packageName: pkg.packageName,
                  lastClinicianName: lastCompleted?.clinicianName,
                };
              }),
          );
        }
      } catch (err) {
        console.error("Error loading appointments data:", err);
        setError("Failed to load appointments data. Please try again.");
        if (!cancelled) setLoading(false);
      } finally {
        setIsDoctorResolved(true);
      }
    };

    loadData();

    return () => {
      cancelled = true;
    };
  }, [clinicId, userData?.email]);

  // Live sync
  useEffect(() => {
    if (!clinicId) return;
    if (!isClinicAdmin && !isDoctorResolved) return;

    let isActive = true;

    setLoading(true);

    const handleSnapshot = (data: Appointment[]) => {
      if (!isActive) return;
      setAppointments(data);
      setError(null);
      setLoading(false);
    };
    const handleError = (err: Error) => {
      if (!isActive) return;
      console.error("Appointment subscription error:", err);
      setError("Failed to load live appointments.");
      setLoading(false);
    };

    const unsubscribe = currentDoctorId
      ? isExpertUser
        ? appointmentService.subscribeToExpertAppointments(
          currentDoctorId,
          clinicId,
          handleSnapshot,
          handleError,
        )
        : appointmentService.subscribeToDoctorAppointments(
          currentDoctorId,
          clinicId,
          handleSnapshot,
          handleError,
        )
      : appointmentService.subscribeToClinicAppointments(
        clinicId,
        handleSnapshot,
        handleError,
      );

    return () => {
      isActive = false;
      unsubscribe?.();
    };
  }, [clinicId, currentDoctorId, isClinicAdmin, isDoctorResolved]);

  // Refetch patients if a new appointment comes in with an unknown patient ID
  const [attemptedMissingPatientIds, setAttemptedMissingPatientIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!clinicId || patients.length === 0 || appointments.length === 0) return;
    
    const missingPatientIds = appointments
      .map(appt => appt.patientId)
      .filter(id => !patients.some(p => p.id === id))
      .filter(id => !attemptedMissingPatientIds.has(id));

    if (missingPatientIds.length > 0) {
      // Mark as attempted to prevent infinite loops if patient is actually deleted
      setAttemptedMissingPatientIds(prev => new Set([...prev, ...missingPatientIds]));
      
      // Fetch specifically the missing patients to bypass local list caches
      Promise.all(missingPatientIds.map(id => patientService.getPatientById(id)))
        .then(newPatients => {
          const validNewPatients = newPatients.filter(Boolean) as Patient[];
          if (validNewPatients.length > 0) {
            setPatients(prev => [...prev, ...validNewPatients]);
          }
        })
        .catch(err => console.error("Error fetching missing patients:", err));
    }
  }, [appointments, clinicId, patients, attemptedMissingPatientIds]);

  const getPatientNameById = (patientId: string) =>
    patients.find((p) => p.id === patientId)?.name || "Unknown Patient";
  const getPatientRegNumberById = (patientId: string) =>
    patients.find((p) => p.id === patientId)?.regNumber || "N/A";
  const getDoctorNameById = (
    doctorId: string,
    assignedExpertId?: string | null,
  ) => {
    if (doctorId && doctorId !== "unknown" && doctorId !== "unassigned") {
      const doctor = doctors.find((d) => d.id === doctorId);

      if (doctor) return doctor.name;
    }
    // A visit assigned to an Expert rather than a Doctor otherwise showed
    // "Unknown Doctor" even though the clinician was known and correctly
    // recorded, just not a doctor.
    if (assignedExpertId) {
      const expert = experts.find((e) => e.id === assignedExpertId);

      if (expert) return `${expert.name} (Expert)`;
    }
    if (!doctorId || doctorId === "unknown" || doctorId === "unassigned")
      return "Unassigned";

    return "Unknown Doctor";
  };
  const getDoctorSpecialityById = (
    doctorId: string,
    assignedExpertId?: string | null,
  ) => {
    if (doctorId && doctorId !== "unknown" && doctorId !== "unassigned") {
      const doctor = doctors.find((d) => d.id === doctorId);

      if (doctor) return doctor.speciality || "Unknown Speciality";
    }
    // Same gap as getDoctorNameById: a visit assigned to an Expert has its
    // own speciality field, never consulted here before.
    if (assignedExpertId) {
      const expert = experts.find((e) => e.id === assignedExpertId);

      if (expert) return expert.speciality || "Unknown Speciality";
    }
    if (!doctorId || doctorId === "unknown" || doctorId === "unassigned")
      return "Pending Assignment";

    return "Unknown Speciality";
  };
  const getAppointmentTypeNameById = (appointmentTypeId: string) => {
    if (!appointmentTypeId || appointmentTypeId === "unknown") return "General Consultation";
    return appointmentTypes.find((at) => at.id === appointmentTypeId)?.name || "General";
  };

  const formatTimeTo12Hour = (time24: string): string => {
    if (!time24) return "Time not set";
    const [hours, minutes] = time24.split(":");
    const hour = parseInt(hours, 10);
    const ampm = hour >= 12 ? "PM" : "AM";
    const hour12 = hour % 12 || 12;

    return `${hour12}:${minutes} ${ampm}`;
  };

  const statusOptions = [
    { id: "all", name: "All Status" },
    { id: "scheduled", name: "Scheduled" },
    { id: "confirmed", name: "Confirmed" },
    { id: "in-progress", name: "In Progress" },
    { id: "completed", name: "Completed" },
    { id: "cancelled", name: "Cancelled" },
    { id: "no-show", name: "No Show" },
  ];

  // Real appointments plus the synthetic package-follow-up rows — every
  // date-based view (tab counts, the lists themselves) reads from this
  // combined list so a scheduled next-visit shows up right alongside real
  // appointments on its date, instead of needing its own parallel UI.
  const allAppointments: Appointment[] = [...appointments, ...packageFollowUps];

  const getTodayAppointments = () =>
    allAppointments.filter((appt) => isToday(appt.appointmentDate));
  const getUpcomingAppointments = () =>
    allAppointments.filter((appt) => isFuture(startOfDay(appt.appointmentDate)));
  const getPastAppointments = () => {
    const monthStart = startOfMonth(new Date());

    return allAppointments.filter((appt) => {
      const d = startOfDay(appt.appointmentDate);

      return isPast(d) && !isToday(d) && d >= monthStart;
    });
  };

  const formatAppointmentTime = (appointment: Appointment) => {
    const date = format(appointment.appointmentDate, "MMM dd, yyyy");
    let time = "Time not set";

    if (appointment.startTime && appointment.endTime) {
      time = `${formatTimeTo12Hour(appointment.startTime)} - ${formatTimeTo12Hour(appointment.endTime)}`;
    } else if (appointment.startTime) {
      time = formatTimeTo12Hour(appointment.startTime);
    }

    return { date, time };
  };

  /**
   * Every status change here used to be a bare field write with no gate
   * at all — any status could be set on any visit, regardless of whether
   * an invoice was already filed or money already collected. Cancel and
   * no-show now go through reverseVisitPlan, the single definition of
   * "may this visit go backwards" the front desk's own cancel/no-show
   * actions use: it refuses once an invoice is filed, clears the visit's
   * pending charges/deposit correctly (rather than leaving them
   * stranded as untouchable "ghost" money), and releases a reserved
   * package session ticket. Completing now goes through the same
   * canCompleteCheckout balance/clinical gate the front desk's checkout
   * button enforces, so this page can no longer close a visit that
   * still owes money or has an undecided recommended procedure.
   * Forward/lateral moves (scheduled, confirmed, in-progress) are left
   * as plain writes — there is no teardown to get wrong there.
   */
  const applyStatusChange = async (
    appt: Appointment,
    newStatus: string,
    reason?: string,
  ): Promise<{ ok: boolean; reason?: string }> => {
    if (newStatus === "cancelled" || newStatus === "no-show") {
      const plan = reverseVisitPlan(
        newStatus === "cancelled" ? "cancel" : "no-show",
        appt as any,
        { by: currentUser?.uid || "system", now: new Date(), reason },
      );

      if (!plan.allowed) return { ok: false, reason: plan.reason };

      const priorNotes = appt.notes || "";

      // The credit share of the deposit was taken OUT of the wallet at
      // check-in; clearing the visit's deposit record below without paying
      // it back made it vanish. Refunded first, the way the desk's no-show
      // already does, so a failure here leaves the visit's record intact.
      // claimVisitReversal guards against a retry (after a dropped
      // response, or a double-click) re-issuing the same refund a second
      // time — see its doc comment in appointmentService.ts.
      if (plan.walletCreditToReturn > 0) {
        const claim = await appointmentService.claimVisitReversal(appt.id);

        if (!claim.claimed) {
          return { ok: false, reason: claim.reason };
        }

        await walletService.refundFunds(
          appt.patientId,
          appt.clinicId || clinicId || "",
          plan.walletCreditToReturn,
          appt.id,
          `Visit credit returned — ${newStatus === "cancelled" ? "cancelled" : "marked no-show"}`,
          currentUser?.uid || "system",
        );
      }

      await appointmentService.updateAppointment(appt.id, {
        ...plan.patch,
        ...(plan.note
          ? { notes: priorNotes ? `${priorNotes}\n${plan.note}` : plan.note }
          : {}),
        updatedAt: new Date(),
      } as any);

      if (plan.releasesSession && appt.patientPackageId) {
        await patientPackageService
          .releaseSession(appt.patientPackageId, appt.id)
          .catch((err) =>
            console.error(
              "Failed to release the visit's package session:",
              err,
            ),
          );
      }

      // A cancel/no-show that releases a collected deposit as standing
      // wallet credit is a money event with no trace otherwise — the
      // notes marker is free text any clinic member can edit away.
      if (appt.clinicId || clinicId) {
        auditLogService
          .logEvent(
            newStatus === "cancelled" ? "visit_cancelled" : "visit_marked_no_show",
            appt.clinicId || clinicId || "",
            {
              appointmentId: appt.id,
              patientId: appt.patientId,
              depositReleasedAsCredit: plan.walletCreditRetained,
              creditReturnedToWallet: plan.walletCreditToReturn,
              reason,
            },
          )
          .catch((auditErr) =>
            console.error("Failed to audit-log the status change:", auditErr),
          );
      }

      return { ok: true };
    }

    if (newStatus === "completed") {
      // canCompleteCheckout's outstanding-balance check only fires when
      // it's actually given the filed invoice — an empty context here
      // silently skipped it, letting this page close a visit that still
      // owed money (the front desk's own checkout always passes its
      // invoice in, which is why this page's own comment above claiming
      // that guarantee didn't actually match what it did).
      const invoice = appt.billingId
        ? await appointmentBillingService.getBillingById(appt.billingId)
        : null;
      const eligibility = canCompleteCheckout(appt as any, { invoice });

      if (!eligibility.allowed) {
        return { ok: false, reason: eligibility.reason };
      }
    }

    await appointmentService.updateAppointmentStatus(
      appt.id,
      newStatus as any,
    );

    return { ok: true };
  };

  const handleStatusChange = async (appointmentId: string, newStatus: any) => {
    const appt = appointments.find((a) => a.id === appointmentId);

    if (!appt) return;

    setUpdatingStatus(appointmentId);
    try {
      const result = await applyStatusChange(appt, newStatus);

      if (!result.ok) {
        addToast({
          title: "Cannot Change Status",
          description:
            result.reason || "This status change is not allowed right now.",
          color: "danger",
          duration: 10000,
        });

        return;
      }
      setAppointments((prev) =>
        prev.map((a) =>
          a.id === appointmentId ? { ...a, status: newStatus } : a,
        ),
      );

      if (newStatus === "confirmed") {
        sendConfirmedSMS(
          appt.patientId,
          appt.clinicId || clinicId || "standalone",
          appointmentId,
        ).catch((err) => console.error("Auto confirmation SMS failed:", err));
      }

      addToast({
        title: "Status Updated",
        description: `Appointment has been ${newStatus.toLowerCase()}.`,
        color: "success",
      });
    } catch (err) {
      console.error("Error updating appointment status:", err);
      addToast({
        title: "Error",
        description: "Failed to update appointment status. Please try again.",
        color: "danger",
      });
    } finally {
      setUpdatingStatus(null);
    }
  };

  const getStatusOptions = (currentStatus: string) =>
    statusOptions.filter(
      (s) => s.id !== "all" && s.id !== currentStatus.toLowerCase(),
    );

  const getBaseAppointments = () => {
    if (layoutType === "tabbed") {
      switch (selectedTab) {
        case "today":
          return getTodayAppointments();
        case "upcoming":
          return getUpcomingAppointments();
        case "past":
          return getPastAppointments();
        default:
          return allAppointments;
      }
    }

    return allAppointments;
  };

  const filteredAppointments = getBaseAppointments().filter((appt) => {
    const patientName = getPatientNameById(appt.patientId);
    const doctorName = getDoctorNameById(appt.doctorId, appt.assignedExpertId);
    const matchesSearch =
      patientName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      doctorName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (appt.reason &&
        appt.reason.toLowerCase().includes(searchQuery.toLowerCase())) ||
      (appt.appointmentTypeId &&
        getAppointmentTypeNameById(appt.appointmentTypeId)
          .toLowerCase()
          .includes(searchQuery.toLowerCase()));
    const matchesStatus =
      selectedStatus === "all" ||
      appt.status.toLowerCase() === selectedStatus.toLowerCase();
    const matchesDoctor =
      selectedDoctor === "all" || appt.doctorId === selectedDoctor;
    const matchesDate =
      layoutType === "tabbed" ||
      !selectedDate ||
      format(appt.appointmentDate, "yyyy-MM-dd") ===
      format(selectedDate, "yyyy-MM-dd");

    return matchesSearch && matchesStatus && matchesDoctor && matchesDate;
  });

  const sortedAppointments = [...filteredAppointments].sort((a, b) => {
    const dateA = new Date(a.appointmentDate);
    const dateB = new Date(b.appointmentDate);

    if (dateA.getTime() === dateB.getTime()) {
      if (a.startTime && b.startTime)
        return a.startTime.localeCompare(b.startTime);
    }

    return dateA.getTime() - dateB.getTime();
  });

  const totalPages = Math.ceil(sortedAppointments.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = Math.min(
    startIndex + itemsPerPage,
    sortedAppointments.length,
  );
  const currentAppointments = sortedAppointments.slice(startIndex, endIndex);

  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [selectedAppointment, setSelectedAppointment] =
    useState<Appointment | null>(null);

  const handleCancelAppointment = async () => {
    if (!selectedAppointment) return;
    setIsCancelling(true);
    try {
      const result = await applyStatusChange(selectedAppointment, "cancelled");

      if (!result.ok) {
        addToast({
          title: "Cannot Cancel",
          description:
            result.reason || "This visit cannot be cancelled right now.",
          color: "danger",
          duration: 10000,
        });

        return;
      }
      setAppointments((prev) =>
        prev.map((appt) =>
          appt.id === selectedAppointment.id
            ? { ...appt, status: "cancelled" }
            : appt,
        ),
      );
      addToast({
        title: "Appointment Cancelled",
        description: `The appointment has been cancelled.`,
        color: "success",
      });
    } catch (err) {
      console.error("Error cancelling appointment:", err);
      addToast({
        title: "Error",
        description: "Failed to cancel the appointment.",
        color: "danger",
      });
    } finally {
      setIsCancelling(false);
      setSelectedAppointment(null);
      setIsCancelModalOpen(false);
    }
  };

  const renderAppointmentsList = (appointmentsToRender: Appointment[]) => {
    if (appointmentsToRender.length === 0) {
      return (
        <div className="py-12 text-center flex flex-col items-center">
          <IoCalendarOutline className="w-12 h-12 text-text-muted/20 mb-3" />
          <p className="mt-2 text-[14.5px] font-medium text-text-main">
            No appointments found
          </p>
          <p className="text-[13px] text-text-muted mb-4">
            You have no appointments scheduled for this period.
          </p>
          {userData?.role !== "doctor" && userData?.role !== "expert" && (
            <Link to="/dashboard/appointments/new">
              <Button color="primary" startContent={<IoAddOutline />}>
                Schedule Appointment
              </Button>
            </Link>
          )}
        </div>
      );
    }

    if (layoutType === "tabbed") {
      return (
        <div className="space-y-3">
          {appointmentsToRender.map((appointment) => {
            const isPkgFollowUp = Boolean(
              (appointment as PackageFollowUpAppointment).isPackageFollowUp,
            );
            const patientName = getPatientNameById(appointment.patientId);
            const doctorName = getDoctorNameById(
              appointment.doctorId,
              appointment.assignedExpertId,
            );
            const { date, time } = formatAppointmentTime(appointment);
            const apptTypeColor = appointmentTypes.find(
              (at) => at.id === appointment.appointmentTypeId,
            )?.color;

            return (
              <div
                key={appointment.id}
                className={`flex flex-col md:flex-row md:items-center justify-between p-4 bg-surface border rounded shadow-none hover:border-primary transition-colors relative group ${isPkgFollowUp ? "border-violet-200 bg-violet-50/30" : "border-border-base"} ${getBlinkingCssClass(apptTypeColor)}`}
                onMouseEnter={() => setHoveredAppointment(appointment.id)}
                onMouseLeave={() => setHoveredAppointment(null)}
              >
                <div className="flex items-start md:items-center flex-1 gap-4">
                  <Avatar name={patientName} />
                  <div className="flex-1 grid grid-cols-1 md:grid-cols-4 gap-3 md:gap-4 w-full">
                    <div>
                      <p className="text-[13.5px] font-semibold text-text-main leading-none mb-1">
                        {patientName}
                      </p>
                      <p className="text-[11.5px] font-medium text-text-muted">
                        Reg #{getPatientRegNumberById(appointment.patientId)}
                      </p>
                    </div>
                    <div>
                      {isPkgFollowUp ? (
                        <>
                          <p className="text-[13px] font-medium text-text-main leading-none mb-1">
                            {(appointment as PackageFollowUpAppointment)
                              .lastClinicianName || "Unassigned"}
                          </p>
                          <p className="text-[11.5px] text-text-muted">
                            Last seen by
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="text-[13px] font-medium text-text-main leading-none mb-1">
                            {doctorName === "Unassigned"
                              ? "Unassigned"
                              : withDoctorPrefix(doctorName)}
                          </p>
                          <p className="text-[11.5px] text-text-muted">
                            {getDoctorSpecialityById(
                              appointment.doctorId,
                              appointment.assignedExpertId,
                            )}
                          </p>
                        </>
                      )}
                    </div>
                    <div>
                      <p className="text-[13px] font-medium text-text-main leading-none mb-1">
                        {date}
                      </p>
                      <p className="text-[11.5px] text-text-muted">
                        {isPkgFollowUp ? "Any time" : time}
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 mb-1">
                        {isPkgFollowUp ? (
                          <div className="w-2.5 h-2.5 rounded-full border border-border-base shrink-0 bg-violet-400" />
                        ) : (
                          apptTypeColor &&
                          apptTypeColor !== "none" && (
                            <div
                              className="w-2.5 h-2.5 rounded-full border border-border-base shrink-0"
                              style={{
                                backgroundColor:
                                  getAppointmentColorById(apptTypeColor)
                                    .lightColor,
                              }}
                            />
                          )
                        )}
                        <p className="text-[13px] font-medium text-text-main leading-none truncate">
                          {isPkgFollowUp
                            ? "Package Follow-up"
                            : getAppointmentTypeNameById(
                                appointment.appointmentTypeId,
                              )}
                        </p>
                      </div>
                      <p className="text-[11.5px] text-text-muted truncate">
                        {isPkgFollowUp
                          ? (appointment as PackageFollowUpAppointment)
                              .packageName
                          : appointment.reason ||
                            appointment.notes ||
                            "No reason"}
                      </p>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3 mt-4 md:mt-0 ml-0 md:ml-4 self-end md:self-auto border-t md:border-t-0 border-border-base pt-3 md:pt-0 w-full md:w-auto">
                  {isPkgFollowUp ? (
                    <span className="text-[11px] font-medium px-2 py-1 rounded border flex items-center gap-1 bg-violet-500/10 text-violet-700 border-violet-500/20">
                      Scheduled
                    </span>
                  ) : (
                    <Dropdown placement="bottom-end">
                      <DropdownTrigger>
                        <button
                          className={`text-[11px] font-medium px-2 py-1 rounded border flex items-center gap-1 transition-colors ${getStatusColorCls(appointment.status)} outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-1`}
                          disabled={updatingStatus === appointment.id}
                          type="button"
                        >
                          {updatingStatus === appointment.id ? (
                            <Spinner size="sm" />
                          ) : (
                            <IoRefreshOutline className="w-3.5 h-3.5" />
                          )}
                          {appointment.status || "Change"}
                        </button>
                      </DropdownTrigger>
                      <DropdownMenu>
                        {getStatusOptions(appointment.status).map((status) => (
                          <DropdownItem
                            key={status.id}
                            onClick={() =>
                              handleStatusChange(appointment.id, status.id)
                            }
                          >
                            <span className="capitalize text-[13px]">
                              {status.name}
                            </span>
                          </DropdownItem>
                        ))}
                      </DropdownMenu>
                    </Dropdown>
                  )}

                  {isPkgFollowUp ? (
                    <button
                      className="p-1.5 text-text-muted hover:text-text-main border border-transparent hover:border-border-base rounded transition flex items-center justify-center"
                      title="Patient Profile"
                      type="button"
                      onClick={() =>
                        navigate(`/dashboard/patients/${appointment.patientId}`)
                      }
                    >
                      <IoPersonOutline className="w-4 h-4" />
                    </button>
                  ) : (
                    <Dropdown placement="bottom-end">
                      <DropdownTrigger>
                        <button className="p-1.5 text-text-muted hover:text-text-main border border-transparent hover:border-border-base rounded transition flex items-center justify-center">
                          <IoEllipsisVertical className="w-4 h-4" />
                        </button>
                      </DropdownTrigger>
                      <DropdownMenu>
                        <DropdownItem
                          key="view"
                          onClick={() =>
                            navigate(`/dashboard/appointments/${appointment.id}`)
                          }
                        >
                          <span className="flex items-center gap-2">
                            <IoEyeOutline className="text-text-muted/50" /> View
                            Details
                          </span>
                        </DropdownItem>
                        {appointment.status.toLowerCase() !== "cancelled" &&
                          appointment.status.toLowerCase() !== "completed" ? (
                          <DropdownItem
                            key="edit"
                            onClick={() =>
                              navigate(
                                `/dashboard/appointments/${appointment.id}/edit`,
                              )
                            }
                          >
                            <span className="flex items-center gap-2">
                              <IoPencilOutline className="text-text-muted/50" />{" "}
                              Edit
                            </span>
                          </DropdownItem>
                        ) : null}
                        <DropdownItem
                          key="patient"
                          onClick={() =>
                            navigate(
                              `/dashboard/patients/${appointment.patientId}`,
                            )
                          }
                        >
                          <span className="flex items-center gap-2">
                            <IoPersonOutline className="text-text-muted/50" />{" "}
                            Patient Profile
                          </span>
                        </DropdownItem>
                        {appointment.status.toLowerCase() !== "cancelled" &&
                          appointment.status.toLowerCase() !== "completed" ? (
                          <DropdownItem
                            key="cancel"
                            onClick={() => {
                              setSelectedAppointment(appointment);
                              setIsCancelModalOpen(true);
                            }}
                          >
                            <span className="flex items-center gap-2 text-red-600">
                              <IoTrashOutline className="text-red-500" /> Cancel
                              Appt
                            </span>
                          </DropdownItem>
                        ) : null}
                      </DropdownMenu>
                    </Dropdown>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    return null;
  };

  return (
    <div className="flex flex-col gap-6 pb-12 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className={`${title({ size: "lg" })} text-primary`}>
            Appointments
            {currentDoctorId && (
              <span className="ml-3 text-[11px] font-semibold tracking-wider text-teal-700 bg-teal-100 uppercase px-2 py-0.5 rounded border border-teal-200">
                Doctor View
              </span>
            )}
          </h1>
          <p className="text-[13.5px] text-text-muted mt-1">
            {currentDoctorId
              ? "Manage your assigned appointments"
              : "Manage patient appointments"}
          </p>
        </div>
        <div className="flex gap-3 items-center">
          <div className="flex p-0.5 bg-surface-2 rounded border border-border-base shadow-none">
            <button
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium transition ${layoutType === "tabbed" ? "bg-surface text-primary shadow-sm" : "text-text-muted hover:text-text-main"}`}
              type="button"
              onClick={() => setLayoutType("tabbed")}
            >
              <IoListOutline className="w-4 h-4" /> Tabs
            </button>
            <button
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium transition ${layoutType === "table" ? "bg-surface text-primary shadow-sm" : "text-text-muted hover:text-text-main"}`}
              type="button"
              onClick={() => setLayoutType("table")}
            >
              <IoGridOutline className="w-4 h-4" /> Table
            </button>
          </div>
          {userData?.role !== "doctor" && userData?.role !== "expert" && (
            <Link to="/dashboard/appointments/new">
              <Button
                color="primary"
                startContent={<IoAddOutline className="w-4 h-4" />}
              >
                New
              </Button>
            </Link>
          )}
        </div>
      </div>

      <div className="bg-surface border border-border-base rounded shadow-none">
        <div className="p-4 border-b border-border-base flex flex-col md:flex-row gap-4 items-center justify-between">
          <div className="w-full md:flex-1 relative">
            <IoSearchOutline className="w-4 h-4 text-text-muted/50 absolute top-1/2 left-3 -translate-y-1/2" />
            <input
              className="w-full pl-9 pr-3 py-1.5 h-[34px] border border-border-base rounded bg-surface-2 text-[13px] text-text-main placeholder:text-text-muted/50 focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 transition-shadow"
              placeholder="Search appointments..."
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
            />
            {searchQuery && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-main"
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setCurrentPage(1);
                }}
              >
                <IoCloseOutline className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2 w-full md:w-auto mt-2 md:mt-0">
            <select
              className="h-[34px] bg-surface-2 border border-border-base text-text-main text-[12.5px] rounded px-3 py-1 outline-none focus:border-primary cursor-pointer min-w-[130px]"
              value={selectedStatus}
              onChange={(e) => {
                setSelectedStatus(e.target.value);
                setCurrentPage(1);
              }}
            >
              {statusOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              className="h-[34px] bg-surface-2 border border-border-base text-text-main text-[12.5px] rounded px-3 py-1 outline-none focus:border-primary cursor-pointer max-w-[160px]"
              value={selectedDoctor}
              onChange={(e) => {
                setSelectedDoctor(e.target.value);
                setCurrentPage(1);
              }}
            >
              <option value="all">All Doctors</option>
              {doctors
                .filter((_d: any) => _d.isActive !== false)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
            {layoutType === "table" && (
              <input
                className="h-[34px] bg-surface-2 border border-border-base text-text-main text-[12.5px] rounded px-3 py-1 outline-none focus:border-primary cursor-pointer"
                type="date"
                value={selectedDate ? format(selectedDate, "yyyy-MM-dd") : ""}
                onChange={(e) => {
                  setSelectedDate(
                    e.target.value ? parseISO(e.target.value) : null,
                  );
                  setCurrentPage(1);
                }}
              />
            )}
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <button
                  className="h-[34px] px-3 bg-surface-2 border border-border-base text-text-main text-[12.5px] font-medium rounded hover:bg-surface transition-colors flex items-center gap-1.5 outline-none focus:ring-2 ring-primary/50 ring-offset-1"
                  type="button"
                >
                  <IoDownloadOutline className="w-4 h-4" /> Export
                </button>
              </DropdownTrigger>
              <DropdownMenu>
                <DropdownItem key="csv">Export CSV</DropdownItem>
                <DropdownItem key="pdf">Export PDF</DropdownItem>
                <DropdownItem key="print">Print</DropdownItem>
              </DropdownMenu>
            </Dropdown>
          </div>
        </div>

        <div className="p-4">
          {loading ? (
            <div className="py-8">
              <TableSkeleton
                cols={layoutType === "table" ? 6 : 4}
                rows={itemsPerPage}
              />
            </div>
          ) : error ? (
            <div className="py-12 text-center flex flex-col items-center">
              <IoWarningOutline className="w-12 h-12 text-red-500/50 mb-3" />
              <p className="text-red-500 font-medium mb-1">
                Error loading appointments
              </p>
              <p className="text-text-muted text-[13px]">{error}</p>
              <Button className="mt-4" onClick={() => window.location.reload()}>
                Try Again
              </Button>
            </div>
          ) : layoutType === "tabbed" ? (
            <div className="flex flex-col w-full">
              <div className="flex gap-4 border-b border-border-base w-full mb-4 px-1">
                {[
                  {
                    id: "today",
                    name: "Today",
                    count: getTodayAppointments().length,
                    color: "text-primary bg-primary/10 border-primary/20",
                  },
                  {
                    id: "upcoming",
                    name: "Upcoming",
                    count: getUpcomingAppointments().length,
                    color: "text-amber-600 bg-amber-500/10 border-amber-500/20",
                  },
                  {
                    id: "past",
                    name: "Past",
                    count: getPastAppointments().length,
                    color: "text-text-muted bg-surface-2 border-border-base",
                  },
                ].map((t) => (
                  <button
                    key={t.id}
                    className={`pb-2.5 px-2 relative text-[13.5px] font-medium transition-colors flex items-center gap-2 outline-none ${selectedTab === t.id ? "text-primary" : "text-text-muted hover:text-text-main"}`}
                    onClick={() => {
                      setSelectedTab(t.id);
                      setCurrentPage(1);
                    }}
                  >
                    {t.name}
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${t.color}`}
                    >
                      {t.count}
                    </span>
                    {selectedTab === t.id && (
                      <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-t-full" />
                    )}
                  </button>
                ))}
              </div>
              {renderAppointmentsList(currentAppointments)}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-surface-2 border-b border-border-base text-[12px] uppercase font-semibold text-primary tracking-wider">
                    <th className="py-2.5 px-4 font-semibold">Patient</th>
                    <th className="py-2.5 px-4 font-semibold">Doctor</th>
                    <th className="py-2.5 px-4 font-semibold">Date & Time</th>
                    <th className="py-2.5 px-4 font-semibold">Status</th>
                    <th className="py-2.5 px-4 font-semibold">Type</th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-base">
                  {currentAppointments.map((app) => {
                    const isPkgFollowUp = Boolean(
                      (app as PackageFollowUpAppointment).isPackageFollowUp,
                    );
                    const { date, time } = formatAppointmentTime(app);
                    const patName = getPatientNameById(app.patientId);
                    const dName = getDoctorNameById(
                      app.doctorId,
                      app.assignedExpertId,
                    );
                    const typeColor = appointmentTypes.find(
                      (at) => at.id === app.appointmentTypeId,
                    )?.color;

                    return (
                      <tr
                        key={app.id}
                        className={`hover:bg-surface-2 transition-colors ${isPkgFollowUp ? "bg-violet-50/30" : ""}`}
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-3">
                            <Avatar name={patName} />
                            <span className="text-[13.5px] font-medium text-text-main">
                              {patName}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {isPkgFollowUp ? (
                            <>
                              <div className="text-[13px] text-text-main font-medium">
                                {(app as PackageFollowUpAppointment)
                                  .lastClinicianName || "Unassigned"}
                              </div>
                              <div className="text-[11.5px] text-text-muted">
                                Last seen by
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="text-[13px] text-text-main font-medium">
                                {dName}
                              </div>
                              <div className="text-[11.5px] text-text-muted">
                                {getDoctorSpecialityById(
                                  app.doctorId,
                                  app.assignedExpertId,
                                )}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-[13px] text-text-main">
                          <div>{date}</div>
                          <div className="text-[11.5px] text-text-muted">
                            {isPkgFollowUp ? "Any time" : time}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {isPkgFollowUp ? (
                            <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded border flex items-center gap-1 w-fit bg-violet-500/10 text-violet-700 border-violet-500/20">
                              Scheduled
                            </span>
                          ) : (
                            <Dropdown placement="bottom-start">
                              <DropdownTrigger>
                                <button
                                  className={`text-[10.5px] font-semibold px-2 py-0.5 rounded border flex items-center gap-1 transition-colors ${getStatusColorCls(app.status)} outline-none`}
                                >
                                  {app.status || "Change"}
                                </button>
                              </DropdownTrigger>
                              <DropdownMenu>
                                {getStatusOptions(app.status).map((s) => (
                                  <DropdownItem
                                    key={s.id}
                                    onClick={() =>
                                      handleStatusChange(app.id, s.id)
                                    }
                                  >
                                    {s.name}
                                  </DropdownItem>
                                ))}
                              </DropdownMenu>
                            </Dropdown>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap text-[13px] text-text-main">
                          {isPkgFollowUp ? (
                            <div className="flex items-center gap-1.5">
                              <div className="w-2.5 h-2.5 rounded-full border border-border-base bg-violet-400" />
                              <span>Package Follow-up</span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              {typeColor && typeColor !== "none" && (
                                <div
                                  className="w-2.5 h-2.5 rounded-full border border-border-base"
                                  style={{
                                    backgroundColor:
                                      getAppointmentColorById(typeColor)
                                        .lightColor,
                                  }}
                                />
                              )}
                              {getAppointmentTypeNameById(app.appointmentTypeId)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {isPkgFollowUp ? (
                            <button
                              className="p-1.5 text-text-muted/50 hover:text-text-main rounded outline-none border border-transparent hover:border-border-base transition"
                              title="Patient Profile"
                              type="button"
                              onClick={() =>
                                navigate(`/dashboard/patients/${app.patientId}`)
                              }
                            >
                              <IoPersonOutline className="w-4 h-4" />
                            </button>
                          ) : (
                            <Dropdown placement="bottom-end">
                              <DropdownTrigger>
                                <button className="p-1.5 text-text-muted/50 hover:text-text-main rounded outline-none border border-transparent hover:border-border-base transition">
                                  <IoEllipsisVertical className="w-4 h-4" />
                                </button>
                              </DropdownTrigger>
                              <DropdownMenu>
                                <DropdownItem
                                  key="view"
                                  onClick={() =>
                                    navigate(`/dashboard/appointments/${app.id}`)
                                  }
                                >
                                  View Details
                                </DropdownItem>
                                {app.status.toLowerCase() !== "cancelled" &&
                                  app.status.toLowerCase() !== "completed" ? (
                                  <DropdownItem
                                    key="edit"
                                    onClick={() =>
                                      navigate(
                                        `/dashboard/appointments/${app.id}/edit`,
                                      )
                                    }
                                  >
                                    Edit
                                  </DropdownItem>
                                ) : null}
                                {app.status.toLowerCase() !== "cancelled" &&
                                  app.status.toLowerCase() !== "completed" ? (
                                  <DropdownItem
                                    key="cancel"
                                    onClick={() => {
                                      setSelectedAppointment(app);
                                      setIsCancelModalOpen(true);
                                    }}
                                  >
                                    <span className="text-red-500">
                                      Cancel Appt
                                    </span>
                                  </DropdownItem>
                                ) : null}
                              </DropdownMenu>
                            </Dropdown>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {currentAppointments.length === 0 && (
                <div className="py-8 text-center text-text-muted text-[13px]">
                  No appointments match filters.
                </div>
              )}
            </div>
          )}
        </div>

        {filteredAppointments.length > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between p-4 border-t border-border-base bg-surface-2">
            <p className="text-[12.5px] text-text-muted mb-4 sm:mb-0">
              Showing {startIndex + 1} to {endIndex} of{" "}
              {filteredAppointments.length} appointments
            </p>
            <Pagination
              page={currentPage}
              total={totalPages}
              onChange={setCurrentPage}
            />
          </div>
        )}
      </div>

      <CustomModal
        isDanger
        footer={
          <>
            <Button
              disabled={isCancelling}
              variant="bordered"
              onClick={() => setIsCancelModalOpen(false)}
            >
              Keep It
            </Button>
            <Button
              color="danger"
              disabled={isCancelling}
              isLoading={isCancelling}
              onClick={handleCancelAppointment}
            >
              {isCancelling ? "Cancelling..." : "Confirm Cancel"}
            </Button>
          </>
        }
        isOpen={isCancelModalOpen}
        title="Cancel Appointment"
        onClose={() => !isCancelling && setIsCancelModalOpen(false)}
      >
        <div className="space-y-4">
          <p>
            Are you sure you want to cancel the appointment with{" "}
            <span className="font-semibold text-text-main">
              {selectedAppointment
                ? getPatientNameById(selectedAppointment.patientId)
                : ""}
            </span>
            ?
          </p>
          <div className="p-3 bg-red-500/5 border border-red-500/10 rounded text-red-500 text-[13px] flex items-start gap-2">
            <IoWarningOutline className="w-5 h-5 shrink-0" />
            <p>
              This action cannot be undone. The patient will no longer appear in
              the active schedule.
            </p>
          </div>
        </div>
      </CustomModal>
    </div>
  );
}

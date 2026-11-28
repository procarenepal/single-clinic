import type { QueryDocumentSnapshot } from "firebase/firestore";

import { useState, useEffect, useCallback } from "react";
import { Link, useLocation } from "react-router-dom";

import { useUrlState } from "@/hooks/useUrlState";
// xlsx's open CVEs are parse-side only and unreachable here — see the
// full note in src/utils/reportExports.ts (AUDIT-036).
import * as XLSX from "xlsx";

// Auth & context
import {
  IoPersonAddOutline,
  IoSearchOutline,
  IoFilterOutline,
  IoChevronForwardOutline,
  IoChevronBackOutline,
  IoDownloadOutline,
  IoPrintOutline,
  IoEllipsisVerticalOutline,
  IoCloseOutline,
  IoPersonOutline,
  IoAlertCircleOutline,
} from "react-icons/io5";

import { useAuthContext } from "@/context/AuthContext";
// Services
import { patientService } from "@/services/patientService";
import { doctorService } from "@/services/doctorService";
import { clinicService } from "@/services/clinicService";
// Types
import { Patient } from "@/types/models";
import { PrintLayoutConfig } from "@/types/printLayout";
import {
  getPrintBrandingCSS,
  getPrintHeaderHTML,
  getPrintFooterHTML,
} from "@/utils/printBranding";
import { printHtmlViaIframe } from "@/utils/printHtmlViaIframe";
import { formatLocalDate, parseLocalDate } from "@/utils/localDate";
// Custom UI
import { title } from "@/components/primitives";
import {
  Button,
  TableSkeleton,
  Avatar,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@/components/ui";
import { addToast } from "@/components/ui/toast";
// Icons

// ── Small inline helper components ────────────────────────────────────────────

/** Clinic Clarity status badge — no HeroUI Chip */
function Badge({
  children,
  variant = "default",
}: {
  children: React.ReactNode;
  variant?: "critical" | "normal" | "primary" | "default";
}) {
  const cls = {
    critical: "bg-error/10 text-error border border-error/20",
    normal: "bg-success/10 text-success border border-success/20",
    primary: "bg-primary/10 text-primary border border-primary/20",
    default: "bg-surface-2 text-text-muted border border-border-base",
  }[variant];

  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ${cls}`}
    >
      {children}
    </span>
  );
}

/** Inline filter chip */
function FilterChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] bg-primary/10 text-primary border border-primary/20 px-2 py-0.5 rounded">
      {label}
      <button
        className="hover:text-error ml-0.5"
        type="button"
        onClick={onRemove}
      >
        <IoCloseOutline className="w-3 h-3" />
      </button>
    </span>
  );
}

/** Inline custom select — replaces HeroUI Select for simple filter dropdowns */
function NativeSelect({
  value,
  onChange,
  children,
  className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <select
      className={`h-8 px-2.5 py-0 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {children}
    </select>
  );
}

/** Custom inline modal — replaces HeroUI Modal */
function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  // This local copy (instead of the shared src/components/ui/modal.tsx)
  // had no Escape-to-close at all — a real gap on the one modal here that
  // backs an irreversible action (Delete Patient), where a keyboard user
  // couldn't back out with the instinctive Escape habit and had to Tab to
  // Cancel instead.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };

    window.addEventListener("keydown", handler);

    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      {/* Panel */}
      <div className="relative bg-surface border border-border-base rounded-md shadow-none w-full max-w-md mx-4 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-start justify-between px-4 py-3 border-b border-border-base">
          <div>
            <h3 className="text-[14px] font-semibold text-text-main">
              {title}
            </h3>
            {subtitle && (
              <p className="text-[12px] text-text-muted mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            aria-label="Close"
            className="p-1 text-text-muted hover:text-text-main rounded"
            type="button"
            onClick={onClose}
          >
            <IoCloseOutline className="w-4 h-4" />
          </button>
        </div>
        {/* Body */}
        <div className="px-4 py-3 overflow-y-auto flex-1 text-text-main">
          {children}
        </div>
        {/* Footer */}
        {footer && (
          <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border-base">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/** Custom pagination — replaces HeroUI Pagination */
function Pagination({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (p: number) => void;
}) {
  if (total <= 1) return null;
  const pages = Array.from({ length: Math.min(total, 7) }, (_, i) => {
    if (total <= 7) return i + 1;
    if (page <= 4) return i + 1;
    if (page >= total - 3) return total - 6 + i;

    return page - 3 + i;
  });

  return (
    <div className="flex items-center gap-1.5">
      <button
        aria-label="First page"
        className="w-8 h-8 flex items-center justify-center rounded border border-border-base text-text-muted disabled:opacity-30 disabled:cursor-not-allowed hover:border-primary hover:text-primary hover:bg-surface-2 transition-all font-bold text-[13px]"
        disabled={page === 1}
        onClick={() => onChange(1)}
      >
        &laquo;
      </button>
      <button
        aria-label="Previous page"
        className="w-8 h-8 flex items-center justify-center rounded border border-border-base text-text-muted disabled:opacity-30 disabled:cursor-not-allowed hover:border-primary hover:text-primary hover:bg-surface-2 transition-all"
        disabled={page === 1}
        onClick={() => onChange(page - 1)}
      >
        <IoChevronBackOutline className="w-4 h-4" />
      </button>
      {pages.map((p) => (
        <button
          key={p}
          className={`w-8 h-8 text-[12px] font-medium rounded border transition-all ${
            p === page
              ? "bg-primary text-white border-primary shadow-sm"
              : "border-border-base text-text-muted hover:border-primary hover:text-primary hover:bg-surface-2"
          }`}
          onClick={() => onChange(p)}
        >
          {p}
        </button>
      ))}
      <button
        aria-label="Next page"
        className="w-8 h-8 flex items-center justify-center rounded border border-border-base text-text-muted disabled:opacity-30 disabled:cursor-not-allowed hover:border-primary hover:text-primary hover:bg-surface-2 transition-all"
        disabled={page === total}
        onClick={() => onChange(page + 1)}
      >
        <IoChevronForwardOutline className="w-4 h-4" />
      </button>
      <button
        aria-label="Last page"
        className="w-8 h-8 flex items-center justify-center rounded border border-border-base text-text-muted disabled:opacity-30 disabled:cursor-not-allowed hover:border-primary hover:text-primary hover:bg-surface-2 transition-all font-bold text-[13px]"
        disabled={page === total}
        onClick={() => onChange(total)}
      >
        &raquo;
      </button>
    </div>
  );
}

const isDev = import.meta.env.DEV;
const debug = (msg: string, data?: object) => {
  if (isDev)
    console.log(
      `%c[PatientsSearch] ${msg}`,
      "color: #0d9488; font-weight: bold",
      data ?? "",
    );
};

// ── Main page ─────────────────────────────────────────────────────────────────
export default function PatientsPage() {
  const {
    clinicId,
    userData,
    currentUser,
    isSystemOwner: checkOwner,
    isClinicAdmin: checkAdmin,
  } = useAuthContext();

  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const location = useLocation();

  // ── Filters — URL-backed (see useUrlState) so they survive opening a
  // patient and coming back, instead of resetting to empty every time.
  const [search, setSearch] = useUrlState("q", "");
  const [genderFilter, setGenderFilter] = useUrlState("gender", "all");
  const [criticalFilter, setCriticalFilter] = useUrlState("critical", "all");
  // Default descending (newest/highest reg# first) — critical patients
  // still always sort first regardless of direction, since that's a
  // priority flag, not a data-order preference.
  const [regSortDirection, setRegSortDirection] = useUrlState<"asc" | "desc">(
    "sort",
    "desc",
  );
  const [ageMin, setAgeMin] = useUrlState("ageMin", "");
  const [ageMax, setAgeMax] = useUrlState("ageMax", "");
  const [regStart, setRegStart] = useUrlState("regStart", "");
  const [regEnd, setRegEnd] = useUrlState("regEnd", "");

  // ── Pagination
  const PER_PAGE = 10;
  const [page, setPage] = useState(1);
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [cursorByPage, setCursorByPage] = useState<
    Record<number, QueryDocumentSnapshot | null>
  >({});

  // ── Modals
  const [criticalModal, setCriticalModal] = useState(false);
  const [filtersModal, setFiltersModal] = useState(false);
  const [selectedForCritical, setSelectedForCritical] =
    useState<Patient | null>(null);
  const [criticalReason, setCriticalReason] = useState("");
  const [savingCritical, setSavingCritical] = useState(false);

  // ── Delete state
  const [deleteModal, setDeleteModal] = useState(false);
  const [selectedForDelete, setSelectedForDelete] = useState<Patient | null>(
    null,
  );
  const [isDeleting, setIsDeleting] = useState(false);

  // ── Doctor/Expert view
  const [currentDoctorId, setCurrentDoctorId] = useState<string | null>(null);
  const [currentExpertId, setCurrentExpertId] = useState<string | null>(null);
  const [isDoctorResolved, setIsDoctorResolved] = useState(false);

  const isSystemOwner = checkOwner() || checkAdmin();

  // Bypass server-side pagination only for complex filters not supported by Firestore natively
  // Also bypass for search to use client-side comprehensive filtering (mobile, email, etc.)
  const useServerPagination = false; // Disabled to allow direct page jumps (like last page)

  const fetchPatientsPaginated = useCallback(
    async (
      targetPage: number,
      cursor?: QueryDocumentSnapshot | null,
      doctorIdOverride?: string | null,
      expertIdOverride?: string | null,
    ): Promise<
      | {
          patients: Patient[];
          lastDoc: QueryDocumentSnapshot | null;
          totalCount?: number;
        }
      | undefined
    > => {
      const searchPrefix = search.trim() || undefined;

      debug("fetchPatientsPaginated called", {
        targetPage,
        searchPrefix,
        searchRaw: search,
        genderFilter,
        criticalFilter,
      });
      if (!clinicId) {
        debug("fetchPatientsPaginated skipped (no clinicId)");

        return undefined;
      }
      try {
        const isCriticalOpt =
          criticalFilter === "critical"
            ? true
            : criticalFilter === "non-critical"
              ? false
              : undefined;
        const effectiveDoctorId = doctorIdOverride ?? currentDoctorId;
        const effectiveExpertId = expertIdOverride ?? currentExpertId;
        const { patients: pagePatients, lastDoc: nextLastDoc } =
          await patientService.getPatientsByClinicPaginated(clinicId, {
            pageSize: PER_PAGE,
            lastDoc: targetPage === 1 ? undefined : (cursor ?? undefined),
            doctorId: effectiveDoctorId ?? undefined,
            expertId: effectiveExpertId ?? undefined,
            searchPrefix,
            gender: genderFilter === "all" ? undefined : genderFilter,
            isCritical: isCriticalOpt,
          });
        let totalCount: number | undefined;

        if (targetPage === 1) {
          try {
            totalCount = await patientService.getPatientsCountByClinic(
              clinicId,
              {
                doctorId: effectiveDoctorId ?? undefined,
                expertId: effectiveExpertId ?? undefined,
                searchPrefix,
                gender: genderFilter === "all" ? undefined : genderFilter,
                isCritical: isCriticalOpt,
              },
            );
          } catch (countErr) {
            console.warn(
              "Failed to fetch total patient count (likely rate limited), proceeding with data anyway.",
              countErr,
            );
            totalCount = undefined;
          }
        }
        debug("fetchPatientsPaginated resolved", {
          searchPrefix,
          returned: pagePatients.length,
          totalCount,
        });

        return { patients: pagePatients, lastDoc: nextLastDoc, totalCount };
      } catch (err) {
        debug("fetchPatientsPaginated failed", { searchPrefix, err });
        addToast({
          title: "Error",
          description: "Failed to load patients.",
          color: "danger",
        });

        return undefined;
      }
    },
    [
      clinicId,
      currentDoctorId,
      currentExpertId,
      search,
      genderFilter,
      criticalFilter,
      PER_PAGE,
    ],
  );

  const [layoutConfig, setLayoutConfig] = useState<PrintLayoutConfig | null>(
    null,
  );
  const [clinic, setClinic] = useState<any>(null);

  // ── Data load ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!clinicId) return;
    Promise.all([
      clinicService.getClinicById(clinicId),
      clinicService.getPrintLayoutConfig(clinicId),
    ])
      .then(([c, lc]) => {
        if (c) setClinic(c);
        if (lc) setLayoutConfig(lc);
      })
      .catch(console.error);
  }, [clinicId]);

  // Resolve the logged-in user's doctorId once
  useEffect(() => {
    const userEmail = userData?.email || currentUser?.email;
    console.log("isDoctorResolved effect triggered", {
      clinicId,
      hasUserData: !!userData,
      userRole: userData?.role,
      email: userEmail,
    });
    if (!clinicId || !userData) return;

    const isAdmin = userData.role === "clinic-admin";

    if (isAdmin || !userEmail) {
      console.log("isDoctorResolved: resolved instantly", {
        isAdmin,
        hasEmail: !!userEmail,
      });
      setIsDoctorResolved(true);

      return;
    }

    (async () => {
      try {
        const { expertService } = await import("@/services/expertService");
        const [matchingDoctor, matchingExpert] = await Promise.all([
          doctorService.getDoctorByEmail(userEmail, clinicId),
          expertService.getExpertByEmail(userEmail, clinicId),
        ]);

        if (matchingExpert) {
          setCurrentExpertId(matchingExpert.id);
        } else if (matchingDoctor) {
          setCurrentDoctorId(matchingDoctor.id);
        }
      } catch (err) {
        console.log("isDoctorResolved: error", err);
      } finally {
        setIsDoctorResolved(true);
      }
    })();
  }, [clinicId, userData, currentUser]);

  // Client-side path: fetch ALL patients once, let `filtered` handle search/filters in render
  useEffect(() => {
    console.log("client-side effect triggered", {
      isDoctorResolved,
      useServerPagination,
      clinicId,
      hasUserData: !!userData,
    });
    if (!isDoctorResolved) return;
    if (useServerPagination) return;
    let cancelled = false;

    if (!clinicId || !userData) return;
    debug("client-side effect: loading all patients");
    setLoading(true);
    setPage(1);

    (async () => {
      try {
        let data;

        if (currentExpertId) {
          data = await patientService.getPatientsByExpert(
            currentExpertId,
            clinicId,
          );
        } else if (currentDoctorId) {
          // A doctor's own patients: assigned to them, or treated by them
          data = await patientService.getPatients(clinicId);
        } else {
          data = await patientService.getPatients(clinicId);
        }

        if (!cancelled) {
          setPatients(data);
          debug("client-side effect: loaded", { count: data.length });
        }
      } catch {
        addToast({
          title: "Error",
          description: "Failed to load patients.",
          color: "danger",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    clinicId,
    userData?.email,
    useServerPagination,
    currentDoctorId,
    currentExpertId,
    isDoctorResolved,
  ]);

  // Server-side paginated path: re-fetch on filter/search changes
  useEffect(() => {
    console.log("server-side effect triggered", {
      isDoctorResolved,
      useServerPagination,
      clinicId,
      hasUserData: !!userData,
    });
    if (!isDoctorResolved) return;
    if (!useServerPagination) return;
    let cancelled = false;

    if (!clinicId || !userData) return;
    console.log("server effect run", { search, genderFilter, criticalFilter });
    setLoading(true);
    setPage(1);
    setCursorByPage({});

    (async () => {
      try {
        console.log("server effect: calling fetchPatientsPaginated");
        const result = await fetchPatientsPaginated(
          1,
          undefined,
          currentDoctorId,
          currentExpertId,
        );

        console.log("server effect got result", {
          cancelled,
          hasResult: !!result,
          resultLen: result?.patients?.length,
        });
        if (!cancelled && result) {
          setPatients(result.patients);
          setLastDoc(result.lastDoc);
          if (result.totalCount !== undefined) setTotalCount(result.totalCount);
          setCursorByPage((prev) => ({ ...prev, [2]: result.lastDoc }));
        }
      } catch {
        addToast({
          title: "Error",
          description: "Failed to load patients.",
          color: "danger",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    clinicId,
    userData?.email,
    useServerPagination,
    genderFilter,
    criticalFilter,
    currentDoctorId,
    currentExpertId,
    isDoctorResolved,
    search, // Trigger when search changes (relies on local state instead of fetchPatientsPaginated ref)
  ]);

  // ── Helpers ─────────────────────────────────────────────────────────────────
  const getAge = (p: Patient): string => {
    if (typeof p.age === "string" && p.age !== "") return p.age;
    if (typeof p.age === "number" && p.age > 0) return `${p.age} Years`;

    if (p.dob) {
      const b = new Date(p.dob);
      const t = new Date();
      let years = t.getFullYear() - b.getFullYear();
      let months = t.getMonth() - b.getMonth();
      let days = t.getDate() - b.getDate();

      if (days < 0) {
        months--;
        const prevMonth = new Date(t.getFullYear(), t.getMonth(), 0).getDate();

        days += prevMonth;
      }
      if (months < 0) {
        years--;
        months += 12;
      }

      if (years > 0) return `${years} Year${years > 1 ? "s" : ""}`;
      if (months > 0) return `${months} Month${months > 1 ? "s" : ""}`;
      if (days > 0) return `${days} Day${days > 1 ? "s" : ""}`;

      return "0 Days";
    }

    return "";
  };

  const fmt = (d: Date) => {
    const dt = new Date(d);

    return `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, "0")}/${String(dt.getDate()).padStart(2, "0")}`;
  };

  // ── Filtering & sorting ─────────────────────────────────────────────────────
  const filtered = patients
    .filter((p) => {
      const q = search.toLowerCase();

      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.email?.toLowerCase().includes(q) &&
        !p.mobile.includes(q) &&
        !p.phone?.includes(q)
      )
        return false;
      if (genderFilter !== "all" && p.gender?.toLowerCase() !== genderFilter)
        return false;
      if (criticalFilter === "critical" && !p.isCritical) return false;
      if (criticalFilter === "non-critical" && p.isCritical) return false;
      const ageStr = getAge(p);
      const ageVal = parseInt(ageStr, 10) || 0;

      if (ageMin && ageVal < parseInt(ageMin)) return false;
      if (ageMax && ageVal > parseInt(ageMax)) return false;
      const reg = new Date(p.createdAt);

      if (regStart && reg < parseLocalDate(regStart)) return false;
      // Exclusive upper bound, to keep the WHOLE end day inclusive —
      // parseLocalDate(regEnd) is that day's midnight, so comparing
      // reg > that excluded every registration except one at exactly
      // 00:00:00, silently hiding today's own registrations when
      // filtering "through today."
      if (regEnd) {
        const endExclusive = parseLocalDate(regEnd);

        endExclusive.setDate(endExclusive.getDate() + 1);
        if (reg >= endExclusive) return false;
      }

      return true;
    })
    .sort((a, b) => {
      // Critical patients always first
      if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
      // Then sort by regNumber numerically, direction toggle-controlled
      const aReg = parseInt(String(a.regNumber || "0"), 10) || 0;
      const bReg = parseInt(String(b.regNumber || "0"), 10) || 0;

      return regSortDirection === "asc" ? aReg - bReg : bReg - aReg;
    });

  const totalPages = useServerPagination
    ? totalCount != null
      ? Math.ceil(totalCount / PER_PAGE)
      : page + (patients.length === PER_PAGE ? 1 : 0)
    : Math.ceil(filtered.length / PER_PAGE);
  const sortByReg = (arr: typeof patients) =>
    [...arr].sort((a, b) => {
      if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
      const aReg = parseInt(String(a.regNumber || "0"), 10) || 0;
      const bReg = parseInt(String(b.regNumber || "0"), 10) || 0;

      return regSortDirection === "asc" ? aReg - bReg : bReg - aReg;
    });
  const pagePatients = useServerPagination
    ? sortByReg(patients)
    : filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);
  const activeFilters = [
    genderFilter !== "all",
    criticalFilter !== "all",
    !!(ageMin || ageMax),
    !!(regStart || regEnd),
  ].filter(Boolean).length;

  const clearFilters = () => {
    setSearch("");
    setGenderFilter("all");
    setCriticalFilter("all");
    setAgeMin("");
    setAgeMax("");
    setRegStart("");
    setRegEnd("");
    setPage(1);
  };

  // ── Critical patient handlers ───────────────────────────────────────────────
  const openMarkCritical = (p: Patient) => {
    setSelectedForCritical(p);
    setCriticalReason("");
    setCriticalModal(true);
  };

  const saveCritical = async () => {
    if (!selectedForCritical || !criticalReason.trim()) {
      addToast({
        title: "Required",
        description: "Please enter a reason.",
        color: "warning",
      });

      return;
    }
    setSavingCritical(true);
    try {
      await patientService.updatePatient(selectedForCritical.id, {
        isCritical: true,
        criticalReason: criticalReason.trim(),
        criticalDate: new Date(),
      });
      if (useServerPagination) {
        const result = await fetchPatientsPaginated(
          page,
          page === 1 ? undefined : (cursorByPage[page] ?? null),
        );

        if (result) {
          setPatients(result.patients);
          setLastDoc(result.lastDoc);
          if (result.totalCount !== undefined) setTotalCount(result.totalCount);
          setCursorByPage((prev) => ({ ...prev, [page + 1]: result.lastDoc }));
        }
      } else {
        setPatients((prev) =>
          prev.map((p) =>
            p.id === selectedForCritical.id
              ? {
                  ...p,
                  isCritical: true,
                  criticalReason: criticalReason.trim(),
                }
              : p,
          ),
        );
      }
      addToast({ title: "Marked critical", color: "success" });
      setCriticalModal(false);
    } catch {
      addToast({
        title: "Error",
        description: "Failed to update patient.",
        color: "danger",
      });
    } finally {
      setSavingCritical(false);
    }
  };

  const removeCritical = async (p: Patient) => {
    try {
      const { deleteField } = await import("firebase/firestore");

      await patientService.updatePatient(p.id, {
        isCritical: false,
        criticalReason: deleteField(),
        criticalDate: deleteField(),
      });
      if (useServerPagination) {
        const result = await fetchPatientsPaginated(
          page,
          page === 1 ? undefined : (cursorByPage[page] ?? null),
        );

        if (result) {
          setPatients(result.patients);
          setLastDoc(result.lastDoc);
          if (result.totalCount !== undefined) setTotalCount(result.totalCount);
          setCursorByPage((prev) => ({ ...prev, [page + 1]: result.lastDoc }));
        }
      } else {
        setPatients((prev) =>
          prev.map((pt) => {
            if (pt.id !== p.id) return pt;
            const updated = { ...pt, isCritical: false };

            delete (updated as any).criticalReason;
            delete (updated as any).criticalDate;

            return updated;
          }),
        );
      }
      addToast({
        title: "Status Removed",
        description: "Patient is no longer marked as critical.",
        color: "success",
      });
    } catch {
      addToast({
        title: "Error",
        description: "Failed to remove critical status.",
        color: "danger",
      });
    }
  };

  const openDeleteModal = (patient: Patient) => {
    setSelectedForDelete(patient);
    setDeleteModal(true);
  };

  const handleDeletePatient = async () => {
    if (!selectedForDelete) return;
    setIsDeleting(true);
    try {
      await patientService.deletePatient(selectedForDelete.id);

      setPatients((prev) => prev.filter((p) => p.id !== selectedForDelete.id));

      if (useServerPagination && totalCount !== null) {
        setTotalCount((prev) => (prev || 1) - 1);
      }

      addToast({
        title: "Patient Deleted",
        description: `${selectedForDelete.name} has been successfully deleted.`,
        color: "success",
      });
      setDeleteModal(false);
      setSelectedForDelete(null);
    } catch (err) {
      console.error("Error deleting patient:", err);
      // deletePatient refuses when the patient holds wallet money or owes
      // on an invoice, and says which — show that, not a generic failure.
      addToast({
        title: "Could not delete patient",
        description:
          err instanceof Error && err.message
            ? err.message
            : "Failed to delete patient.",
        color: "danger",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // ── Export ──────────────────────────────────────────────────────────────────
  const exportXLSX = () => {
    try {
      const data = filtered.map((p) => ({
        "Patient Name": p.name,
        "Reg#": p.regNumber || "",
        Email: p.email || "",
        Mobile: p.mobile,
        Gender: p.gender,
        Age: getAge(p),
        Status: p.isCritical ? "Critical" : "Normal",
        "Critical Reason": p.criticalReason || "",
        "Reg Date": fmt(p.createdAt),
      }));
      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(wb, ws, "Patients");
      XLSX.writeFile(
        wb,
        `patients_${formatLocalDate()}.xlsx`,
      );
      addToast({ title: "Exported", color: "success" });
    } catch {
      addToast({ title: "Export failed", color: "danger" });
    }
  };

  const exportCSV = () => {
    try {
      const data = filtered.map((p) => ({
        "Patient Name": p.name,
        "Reg#": p.regNumber || "",
        Email: p.email || "",
        Mobile: p.mobile,
        Gender: p.gender,
        Age: getAge(p),
        Status: p.isCritical ? "Critical" : "Normal",
        "Reg Date": fmt(p.createdAt),
      }));
      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(wb, ws, "Patients");
      XLSX.writeFile(
        wb,
        `patients_${formatLocalDate()}.csv`,
        { bookType: "csv" },
      );
      addToast({ title: "Exported as CSV", color: "success" });
    } catch {
      addToast({ title: "Export failed", color: "danger" });
    }
  };

  const printList = () => {
    const brandingCSS = layoutConfig ? getPrintBrandingCSS(layoutConfig) : "";
    const headerHtml = layoutConfig
      ? getPrintHeaderHTML(layoutConfig, clinic)
      : "";
    const footerHtml = layoutConfig ? getPrintFooterHTML(layoutConfig) : "";

    printHtmlViaIframe(`<!DOCTYPE html><html><head><title>Patients</title>
      <style>
        ${brandingCSS}
        table{width:100%;border-collapse:collapse}
        th,td{border:1px solid #ddd;padding:6px 8px;text-align:left;font-size:12px}
        th{background:#f5f5f5;font-weight:600}.crit{background:#fff0f0;color:#b91c1c}
      </style>
      </head><body><div class="print-container">${headerHtml}<div class="content"><h2>Patients — ${new Date().toLocaleDateString()}</h2>
      <p>Total: ${filtered.length} | Critical: ${filtered.filter((p) => p.isCritical).length}</p>
      <table><thead><tr><th>Name</th><th>Reg#</th><th>Mobile</th><th>Gender</th><th>Age</th><th>Status</th><th>Reg Date</th></tr></thead>
      <tbody>${filtered
        .map(
          (p) => `<tr class="${p.isCritical ? "crit" : ""}">
        <td>${p.name}</td><td>${p.regNumber || ""}</td><td>${p.mobile}</td>
        <td>${p.gender}</td><td>${getAge(p)}</td>
        <td>${p.isCritical ? "Critical" : "Normal"}</td><td>${fmt(p.createdAt)}</td></tr>`,
        )
        .join("")}
      </tbody></table></div>${footerHtml}</div>
      </body></html>`);
  };

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Critical blink animation */}
      <style>{`
        @keyframes crit-blink { 0%,49%{background:rgba(239,68,68,.07)} 50%,100%{background:transparent} }
        .crit-row { animation: crit-blink 2.5s infinite; border-left: 3px solid #ef4444; }
        .crit-avatar { box-shadow: 0 0 0 2px #ef4444; animation: crit-pulse 2s infinite; }
        @keyframes crit-pulse { 0%{box-shadow:0 0 0 0 rgba(239,68,68,.7)} 70%{box-shadow:0 0 0 4px transparent} 100%{box-shadow:0 0 0 0 transparent} }
      `}</style>

      <div className="flex flex-col gap-4">
        {/* ── Page header ──────────────────────────────────────────────────── */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div>
            <h1
              className={`${title({ size: "lg" })} text-primary flex items-center gap-2`}
            >
              Patients
              {currentDoctorId && <Badge variant="primary">Doctor View</Badge>}
            </h1>
            <p className="text-[13.5px] text-text-muted mt-1">
              {currentDoctorId
                ? "Your assigned patient records"
                : "All registered clinic patients"}
            </p>
          </div>

          {userData?.role !== "doctor" && userData?.role !== "expert" && (
            <Link className="no-underline" to="/dashboard/patients/new">
              <Button
                color="primary"
                size="sm"
                startContent={<IoPersonAddOutline className="w-3.5 h-3.5" />}
              >
                Add Patient
              </Button>
            </Link>
          )}
        </div>

        {/* ── Table card ───────────────────────────────────────────────────── */}
        <div className="bg-surface border border-border-base rounded overflow-hidden">
          {/* ── Toolbar ─────────────────────────────────────────────────── */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-border-base">
            {/* Search */}
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <IoSearchOutline className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-muted/50 pointer-events-none" />
              <input
                className="w-full h-8 pl-8 pr-3 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20"
                placeholder="Search by name, email, phone…"
                type="text"
                value={search}
                onChange={(e) => {
                  const v = e.target.value;

                  debug("search input change", { value: v });
                  setSearch(v);
                  setPage(1);
                }}
              />
            </div>

            {/* Gender filter */}
            <NativeSelect
              value={genderFilter}
              onChange={(v) => {
                setGenderFilter(v);
                setPage(1);
              }}
            >
              <option value="all">All Genders</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
              <option value="other">Other</option>
            </NativeSelect>

            {/* Status filter */}
            <NativeSelect
              value={criticalFilter}
              onChange={(v) => {
                setCriticalFilter(v);
                setPage(1);
              }}
            >
              <option value="all">All Status</option>
              <option value="critical">Critical</option>
              <option value="non-critical">Non-Critical</option>
            </NativeSelect>

            {/* Sort direction (by Reg#) */}
            <NativeSelect
              value={regSortDirection}
              onChange={(v) => {
                setRegSortDirection(v as "asc" | "desc");
                setPage(1);
              }}
            >
              <option value="desc">Reg# Newest First</option>
              <option value="asc">Reg# Oldest First</option>
            </NativeSelect>

            {/* Advanced filters */}
            <Button
              color={activeFilters > 0 ? "primary" : "default"}
              size="sm"
              startContent={<IoFilterOutline className="w-3.5 h-3.5" />}
              variant={activeFilters > 0 ? "solid" : "bordered"}
              onClick={() => setFiltersModal(true)}
            >
              Filters
              {activeFilters > 0 && (
                <span className="ml-1 bg-white/30 text-white text-[10px] font-bold px-1 rounded">
                  {activeFilters}
                </span>
              )}
            </Button>

            {/* Export dropdown */}
            <Dropdown placement="bottom-end">
              <DropdownTrigger>
                <Button
                  color="default"
                  size="sm"
                  startContent={<IoDownloadOutline className="w-3.5 h-3.5" />}
                  variant="bordered"
                >
                  Export
                </Button>
              </DropdownTrigger>
              <DropdownMenu aria-label="Export options">
                <DropdownItem key="xlsx" onClick={exportXLSX}>
                  Export as Excel (.xlsx)
                </DropdownItem>
                <DropdownItem key="csv" onClick={exportCSV}>
                  Export as CSV
                </DropdownItem>
                <DropdownItem
                  key="print"
                  startContent={<IoPrintOutline className="w-3.5 h-3.5" />}
                  onClick={printList}
                >
                  Print
                </DropdownItem>
              </DropdownMenu>
            </Dropdown>
          </div>

          {/* ── Active filter chips ──────────────────────────────────────── */}
          {(search ||
            genderFilter !== "all" ||
            criticalFilter !== "all" ||
            ageMin ||
            ageMax ||
            regStart ||
            regEnd) && (
            <div className="flex flex-wrap gap-1.5 px-3 py-1.5 border-b border-border-base bg-surface-2">
              {search && (
                <FilterChip
                  label={`Search: "${search}"`}
                  onRemove={() => setSearch("")}
                />
              )}
              {genderFilter !== "all" && (
                <FilterChip
                  label={`Gender: ${genderFilter}`}
                  onRemove={() => setGenderFilter("all")}
                />
              )}
              {criticalFilter !== "all" && (
                <FilterChip
                  label={`Status: ${criticalFilter}`}
                  onRemove={() => setCriticalFilter("all")}
                />
              )}
              {(ageMin || ageMax) && (
                <FilterChip
                  label={`Age: ${ageMin || "0"}–${ageMax || "∞"}`}
                  onRemove={() => {
                    setAgeMin("");
                    setAgeMax("");
                  }}
                />
              )}
              {(regStart || regEnd) && (
                <FilterChip
                  label={`Reg: ${regStart || "…"} – ${regEnd || "…"}`}
                  onRemove={() => {
                    setRegStart("");
                    setRegEnd("");
                  }}
                />
              )}
              <button
                className="text-[11px] text-text-muted hover:text-red-500 ml-1"
                type="button"
                onClick={clearFilters}
              >
                Clear all
              </button>
            </div>
          )}

          {/* ── Table ───────────────────────────────────────────────────── */}
          {loading ? (
            <div className="p-4">
              <TableSkeleton cols={6} rows={10} />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead>
                  <tr className="bg-surface-2 border-b border-border-base">
                    {["S.N.", "Patient", "Contact", "Status", "Reg Date", ""].map(
                      (h) => (
                        <th
                          key={h}
                          className={`py-2 px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-primary ${h === "" ? "text-right" : "text-left"}`}
                        >
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-base">
                  {pagePatients.length === 0 ? (
                    <tr>
                      <td className="py-16 text-center" colSpan={6}>
                        <IoPersonOutline className="w-8 h-8 mx-auto mb-2 text-text-muted/30" />
                        <p className="text-[13px] text-text-muted">
                          No patients found
                        </p>
                        {filtered.length === 0 && patients.length > 0 && (
                          <button
                            className="mt-1 text-[12px] text-primary hover:underline"
                            type="button"
                            onClick={clearFilters}
                          >
                            Clear filters
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    pagePatients.map((patient, idx) => (
                      <tr
                        key={patient.id}
                        className={`hover:bg-surface-2 transition-colors ${patient.isCritical ? "crit-row" : ""}`}
                      >
                        {/* S.N. column */}
                        <td className="py-2.5 px-3 text-[12px] text-text-muted">
                          {(page - 1) * PER_PAGE + idx + 1}
                        </td>

                        {/* Patient column */}
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar
                              className={
                                patient.isCritical ? "crit-avatar" : ""
                              }
                              color={
                                patient.gender === "male"
                                  ? "primary"
                                  : "default"
                              }
                              name={patient.name}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Link
                                  className="text-[12.5px] font-medium text-text-main hover:text-primary no-underline"
                                  state={{
                                    from: `${location.pathname}${location.search}`,
                                  }}
                                  to={`/dashboard/patients/${patient.id}`}
                                >
                                  {patient.name}
                                </Link>
                                {patient.isCritical && (
                                  <Badge variant="critical">⚠ CRITICAL</Badge>
                                )}
                              </div>
                              <p className="text-[11px] text-text-muted">
                                Reg# {patient.regNumber}
                              </p>
                            </div>
                          </div>
                        </td>

                        {/* Contact column */}
                        <td className="py-2.5 px-3">
                          <p className="text-[12px] text-text-main">
                            {patient.mobile}
                          </p>
                          <p className="text-[11px] text-text-muted">
                            {patient.email || "—"}
                          </p>
                        </td>

                        {/* Status column */}
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {patient.isCritical ? (
                            <div>
                              <Badge variant="critical">Critical</Badge>
                              {patient.criticalReason && (
                                <p
                                  className="text-[10px] text-text-muted mt-0.5 max-w-[120px] truncate"
                                  title={patient.criticalReason}
                                >
                                  {patient.criticalReason}
                                </p>
                              )}
                            </div>
                          ) : (
                            <Badge variant="normal">Normal</Badge>
                          )}
                        </td>

                        {/* Reg date column */}
                        <td className="py-2.5 px-3 whitespace-nowrap text-[12px] text-text-muted">
                          {fmt(patient.createdAt)}
                        </td>

                        {/* Actions column */}
                        <td className="py-2.5 px-3 text-right">
                          <Dropdown placement="bottom-end">
                            <DropdownTrigger>
                              <button
                                aria-label="Actions"
                                className="p-1.5 rounded hover:bg-surface-2 text-text-muted transition-colors"
                              >
                                <IoEllipsisVerticalOutline className="w-4 h-4" />
                              </button>
                            </DropdownTrigger>
                            <DropdownMenu aria-label="Patient actions">
                              <DropdownItem key="view">
                                <Link
                                  className="no-underline text-text-main block w-full"
                                  state={{
                                    from: `${location.pathname}${location.search}`,
                                  }}
                                  to={`/dashboard/patients/${patient.id}`}
                                >
                                  View Details
                                </Link>
                              </DropdownItem>
                              {userData?.role !== "doctor" &&
                                userData?.role !== "expert" && (
                                  <DropdownItem key="edit">
                                    <Link
                                      className="no-underline text-text-main block w-full"
                                      to={`/dashboard/patients/${patient.id}/edit`}
                                    >
                                      Edit
                                    </Link>
                                  </DropdownItem>
                                )}
                              {userData?.role !== "doctor" &&
                                userData?.role !== "expert" && (
                                  <DropdownItem key="appointment">
                                    <Link
                                      className="no-underline text-text-main block w-full"
                                      to={`/dashboard/appointments/new?patientId=${patient.id}`}
                                    >
                                      New Appointment
                                    </Link>
                                  </DropdownItem>
                                )}
                              {patient.isCritical ? (
                                <DropdownItem
                                  key="remove-critical"
                                  className="text-success"
                                  onClick={() => removeCritical(patient)}
                                >
                                  ✓ Remove Critical Status
                                </DropdownItem>
                              ) : (
                                <DropdownItem
                                  key="mark-critical"
                                  className="text-error"
                                  onClick={() => openMarkCritical(patient)}
                                >
                                  ⚠ Mark as Critical
                                </DropdownItem>
                              )}
                              <DropdownItem
                                key="delete"
                                className="text-error"
                                onClick={() => openDeleteModal(patient)}
                              >
                                ✕ Delete Patient
                              </DropdownItem>
                            </DropdownMenu>
                          </Dropdown>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* ── Footer: count + pagination ───────────────────────────────── */}
          {!loading && filtered.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-3 py-2.5 border-t border-border-base bg-surface-2">
              <p className="text-[11px] text-text-muted">
                Showing <strong>{(page - 1) * PER_PAGE + 1}</strong>–
                <strong>
                  {useServerPagination
                    ? (page - 1) * PER_PAGE + pagePatients.length
                    : Math.min(page * PER_PAGE, filtered.length)}
                </strong>{" "}
                {useServerPagination && totalCount == null ? (
                  "patients"
                ) : (
                  <>
                    of{" "}
                    <strong>
                      {useServerPagination ? totalCount : filtered.length}
                    </strong>{" "}
                    patients
                  </>
                )}
                {!useServerPagination &&
                  filtered.length !== patients.length &&
                  ` (${patients.length} total)`}
              </p>
              <Pagination
                page={page}
                total={totalPages}
                onChange={async (p) => {
                  setPage(p);
                  if (useServerPagination) {
                    setLoading(true);
                    try {
                      const result = await fetchPatientsPaginated(
                        p,
                        p === 1 ? undefined : (cursorByPage[p] ?? null),
                      );

                      if (result) {
                        setPatients(result.patients);
                        setLastDoc(result.lastDoc);
                        setCursorByPage((prev) => ({
                          ...prev,
                          [p + 1]: result.lastDoc,
                        }));
                      }
                    } finally {
                      setLoading(false);
                    }
                  }
                  window.scrollTo(0, 0);
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* ── Mark Critical Modal ───────────────────────────────────────────── */}
      <Modal
        footer={
          <>
            <Button
              color="default"
              size="sm"
              variant="bordered"
              onClick={() => setCriticalModal(false)}
            >
              Cancel
            </Button>
            <Button
              color="danger"
              disabled={!criticalReason.trim()}
              isLoading={savingCritical}
              size="sm"
              onClick={saveCritical}
            >
              Mark as Critical
            </Button>
          </>
        }
        open={criticalModal}
        subtitle={selectedForCritical?.name}
        title="Mark Patient as Critical"
        onClose={() => setCriticalModal(false)}
      >
        <div className="space-y-3">
          <div className="flex gap-2.5 p-3 bg-error/10 border border-error/20 rounded">
            <IoAlertCircleOutline className="w-4 h-4 text-error shrink-0 mt-0.5" />
            <p className="text-[12px] text-error/90">
              This patient will be highlighted in the patient list and flagged
              for priority attention. The reason will be visible to all staff.
            </p>
          </div>
          <div>
            <label className="block text-[12px] font-medium text-text-main mb-1">
              Reason <span className="text-error">*</span>
            </label>
            <textarea
              className="w-full px-2.5 py-2 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/20 resize-none placeholder:text-text-muted/60"
              placeholder="Enter the reason for marking as critical…"
              rows={3}
              value={criticalReason}
              onChange={(e) => setCriticalReason(e.target.value)}
            />
          </div>
        </div>
      </Modal>

      {/* ── Delete Confirmation Modal ─────────────────────────────────────── */}
      <Modal
        footer={
          <>
            <Button
              color="default"
              size="sm"
              variant="bordered"
              onClick={() => setDeleteModal(false)}
            >
              Cancel
            </Button>
            <Button
              color="danger"
              isLoading={isDeleting}
              size="sm"
              onClick={handleDeletePatient}
            >
              Delete
            </Button>
          </>
        }
        open={deleteModal}
        subtitle={selectedForDelete?.name}
        title="Delete Patient"
        onClose={() => setDeleteModal(false)}
      >
        <div className="space-y-3 p-2">
          <div className="flex gap-2.5 p-3 bg-error/10 border border-error/20 rounded">
            <IoAlertCircleOutline className="w-5 h-5 text-error shrink-0" />
            <p className="text-[13px] text-error/90 leading-relaxed">
              Are you sure you want to delete this patient? This action cannot
              be undone and will permanently remove their records.
            </p>
          </div>
        </div>
      </Modal>

      {/* ── Advanced Filters Modal ────────────────────────────────────────── */}
      <Modal
        footer={
          <>
            <Button
              color="default"
              size="sm"
              variant="bordered"
              onClick={clearFilters}
            >
              Clear All
            </Button>
            <Button
              color="primary"
              size="sm"
              onClick={() => {
                // Every other filter control already resets to page 1 on
                // change — these four (added later) didn't, so applying an
                // age/registration-date filter while deep in the list could
                // land on an empty page even though matching patients exist
                // on page 1, with no "no results" messaging shown either
                // (that only appears when the filtered set itself is empty).
                setPage(1);
                setFiltersModal(false);
              }}
            >
              Apply
            </Button>
          </>
        }
        open={filtersModal}
        subtitle="Refine patient search with additional criteria"
        title="Advanced Filters"
        onClose={() => setFiltersModal(false)}
      >
        <div className="space-y-4">
          {/* Summary stats */}
          <div className="grid grid-cols-3 gap-2 p-3 bg-surface-2 border border-border-base rounded">
            {[
              {
                label: "Total",
                value: patients.length,
                cls: "text-text-main",
              },
              {
                label: "Filtered",
                value: filtered.length,
                cls: "text-primary",
              },
              {
                label: "Critical",
                value: patients.filter((p) => p.isCritical).length,
                cls: "text-error",
              },
            ].map((s) => (
              <div key={s.label} className="text-center">
                <p className={`text-stat-sm leading-none ${s.cls}`}>
                  {s.value}
                </p>
                <p className="text-[10px] text-text-muted mt-0.5">{s.label}</p>
              </div>
            ))}
          </div>

          {/* Age range */}
          <div>
            <label className="block text-[12px] font-medium text-text-main mb-1.5">
              Age Range
            </label>
            <div className="flex gap-2">
              <input
                className="flex-1 h-8 px-2.5 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary"
                placeholder="Min"
                type="number"
                value={ageMin}
                onChange={(e) => setAgeMin(e.target.value)}
              />
              <span className="text-text-muted self-center text-[12px]">–</span>
              <input
                className="flex-1 h-8 px-2.5 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary"
                placeholder="Max"
                type="number"
                value={ageMax}
                onChange={(e) => setAgeMax(e.target.value)}
              />
            </div>
          </div>

          {/* Registration date range */}
          <div>
            <label className="block text-[12px] font-medium text-text-main mb-1.5">
              Registration Date
            </label>
            <div className="flex gap-2">
              <input
                className="flex-1 h-8 px-2.5 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary"
                type="date"
                value={regStart}
                onChange={(e) => setRegStart(e.target.value)}
              />
              <span className="text-text-muted self-center text-[12px]">–</span>
              <input
                className="flex-1 h-8 px-2.5 text-[12px] border border-border-base rounded bg-surface text-text-main focus:outline-none focus:border-primary"
                type="date"
                value={regEnd}
                onChange={(e) => setRegEnd(e.target.value)}
              />
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}

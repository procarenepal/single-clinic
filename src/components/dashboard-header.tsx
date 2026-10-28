import {
  useState,
  useEffect,
  useRef,
  useCallback,
  startTransition,
} from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  IoMenuOutline,
  IoSearchOutline,
  IoPersonOutline,
  IoMedicalOutline,
  IoLogOutOutline,
  IoPersonCircleOutline,
  IoSettingsOutline,
  IoChevronDownOutline,
  IoCloseOutline,
  IoChatbubbleEllipsesOutline,
  IoNotificationsOutline,
  IoReceiptOutline,
} from "react-icons/io5";
import { collection, query, where, onSnapshot } from "firebase/firestore";

import { db } from "@/config/firebase";
import { NotificationService } from "@/services/notificationService";
import { isNotificationForViewer } from "@/services/core/notificationTargetingCore";
import { useAuthContext } from "@/context/AuthContext";
import { ThemeSwitch } from "@/components/theme-switch";
import { patientService } from "@/services/patientService";
import { doctorService } from "@/services/doctorService";
import { enquiryService } from "@/services/enquiryService";
import { clinicService } from "@/services/clinicService";
import { expertService } from "@/services/expertService";
import { appointmentBillingService } from "@/services/appointmentBillingService";
import { pathologyBillingService } from "@/services/pathologyBillingService";
import { pharmacyService } from "@/services/pharmacyService";
import {
  AppointmentBilling,
  Clinic,
  Enquiry,
  MedicinePurchase,
  PathologyBilling,
} from "@/types/models";
// Custom UI — zero HeroUI
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Card, CardBody } from "@/components/ui/card";
import {
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
  DropdownSection,
} from "@/components/ui/dropdown";
import { addToast } from "@/components/ui/toast";

// ── Types ─────────────────────────────────────────────────────────────────────
type SearchResult = {
  id: string;
  type: "patient" | "doctor" | "enquiry" | "invoice";
  title: string;
  subtitle: string;
  extraInfo?: string;
  href: string;
};

export interface DashboardHeaderProps {
  isSidebarOpen: boolean;
  toggleSidebar: () => void;
}

// ── Search data access ────────────────────────────────────────────────────────
// Below this length a query matches practically every record, so it would
// spend the live enquiry/invoice reads below on a meaningless top-10. Both the
// debounce effect and performSearch honour it.
const MIN_SEARCH_LENGTH = 2;
// Safety net for a search box left non-empty: the uncached sources are reused
// across refinements of one search, but never past this age.
const SEARCH_SESSION_TTL_MS = 60 * 1000;

// The sources the search covers that have no cached service getter. Patients
// and doctors are NOT here — their services are cached (3-min TTL, invalidated
// on write), so calling them per search is an in-memory hit.
type UncachedSearchSources = {
  enquiries: Enquiry[];
  appointmentInvoices: AppointmentBilling[];
  pathologyInvoices: PathologyBilling[];
  pharmacyPurchases: MedicinePurchase[];
  /** One of the tolerated billing reads failed and returned []. */
  partial: boolean;
};

type SearchSession = {
  clinicId: string;
  startedAt: number;
  promise: Promise<UncachedSearchSources>;
};

async function fetchUncachedSearchSources(
  clinicId: string,
): Promise<UncachedSearchSources> {
  let partial = false;
  // The three billing modules were already individually fault-tolerant here
  // (a module this user can't read must not blank the whole search). Keep
  // that, but record it so an empty list from a failure isn't reused for the
  // rest of the search — the next refinement retries, as every keystroke did
  // before. Enquiries deliberately stay un-tolerated: a failure there fails
  // the search, exactly as it always has.
  const tolerate = <T,>(p: Promise<T[]>) =>
    p.catch(() => {
      partial = true;

      return [] as T[];
    });

  const [enquiries, appointmentInvoices, pathologyInvoices, pharmacyPurchases] =
    await Promise.all([
      enquiryService.getEnquiries(clinicId, { dateField: "createdAt" }),
      tolerate(appointmentBillingService.getBillingByClinic(clinicId)),
      tolerate(pathologyBillingService.getBillingByClinic(clinicId)),
      tolerate(pharmacyService.getMedicinePurchasesByClinic(clinicId)),
    ]);

  return {
    enquiries,
    appointmentInvoices,
    pathologyInvoices,
    pharmacyPurchases,
    partial,
  };
}

// ── Component ─────────────────────────────────────────────────────────────────
export const DashboardHeader = ({
  isSidebarOpen,
  toggleSidebar,
}: DashboardHeaderProps) => {
  const { currentUser, userData, logout, clinicId } = useAuthContext();
  const navigate = useNavigate();

  // ── Search state ──────────────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [clinicData, setClinicData] = useState<Clinic | null>(null);

  // ── Notifications state ────────────────────────────────────────────────────
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement>(null);
  const [currentDoctorId, setCurrentDoctorId] = useState<string | null>(null);
  const [currentExpertId, setCurrentExpertId] = useState<string | null>(null);
  // The name on the clinical profile this login resolves to (by email), when
  // it differs from the raw Auth account name. See the note on `displayName`
  // below for why this exists.
  const [clinicianDisplayName, setClinicianDisplayName] = useState<
    string | null
  >(null);

  // Fetch current user's matching doctor/expert ID if applicable
  useEffect(() => {
    if (!clinicId || !currentUser?.email) return;

    // Resolve doctor ID
    doctorService.getDoctorsByClinic(clinicId).then((docs) => {
      const docMatch = docs.find(
        (d) => d.email?.toLowerCase() === currentUser.email?.toLowerCase(),
      );

      if (docMatch) {
        setCurrentDoctorId(docMatch.id);
        if (docMatch.name) setClinicianDisplayName(docMatch.name);
      }
    });

    // Resolve expert ID
    expertService.getExpertsByClinic(clinicId).then((exps) => {
      const expMatch = exps.find(
        (e) => e.email?.toLowerCase() === currentUser.email?.toLowerCase(),
      );

      if (expMatch) {
        setCurrentExpertId(expMatch.id);
        if (expMatch.name) setClinicianDisplayName(expMatch.name);
      }
    });
  }, [clinicId, currentUser?.email]);

  useEffect(() => {
    if (!clinicId) return;

    const notificationsCollection = collection(db, "notifications");
    // Unread only. What the bell needs is an exact unread badge for this
    // viewer plus the short list of what is still pending; the full history
    // (read ones included) lives on /dashboard/notifications via "View all".
    // The previous clinic-wide listener streamed every notification ever
    // written into every header on every page. Two equality filters merge
    // Firestore's single-field indexes, so no composite index is needed —
    // NotificationService.markAllAsRead already runs this exact query shape
    // in production.
    const q = query(
      notificationsCollection,
      where("clinicId", "==", clinicId),
      where("read", "==", false),
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: any[] = [];
        let unread = 0;

        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const notif: any = {
            id: docSnap.id,
            ...data,
            createdAt: data.createdAt?.toDate() || new Date(),
          };

          // See notificationTargetingCore — this exact rule is also what
          // "Mark all read" clears, so the two can no longer disagree.
          const isTargeted = isNotificationForViewer(data, {
            userId: currentUser?.uid,
            role: userData?.role,
            doctorId: currentDoctorId,
            expertId: currentExpertId,
          });

          if (isTargeted) {
            list.push(notif);
            if (!notif.read) {
              unread++;
            }
          }
        });

        // Sort descending by createdAt in memory
        const sorted = list.sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );

        // Check if unread count increased — do side effects OUTSIDE the setter
        setNotifications((prev) => {
          const prevUnread = prev.filter((n) => !n.read).length;
          const currentUnread = sorted.filter((n) => !n.read).length;

          if (currentUnread > prevUnread) {
            // Schedule side effects after state update completes
            setTimeout(() => {
              try {
                const audio = new Audio(
                  "https://assets.mixkit.co/active_storage/sfx/2869/2869-120.wav",
                );

                audio.volume = 0.5;
                audio.play();
              } catch (e) {
                console.log("Audio play blocked by browser:", e);
              }
              const latest = sorted[0];

              if (latest) {
                addToast({
                  title: latest.title,
                  description: latest.message,
                  color: "primary",
                });
              }
            }, 0);
          }

          return sorted;
        });

        setUnreadCount(unread);
      },
      (err) => {
        console.error("Notifications subscription error:", err);
      },
    );

    return () => unsubscribe();
  }, [
    clinicId,
    userData?.role,
    currentUser?.uid,
    currentDoctorId,
    currentExpertId,
  ]);

  // Click outside to close notifications dropdown
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        notifContainerRef.current &&
        !notifContainerRef.current.contains(e.target as Node)
      ) {
        setIsNotifOpen(false);
      }
    };

    document.addEventListener("mousedown", handler);

    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  // One fetch of the uncached sources per search, shared by every refinement
  // (and by concurrent in-flight searches) until the box is cleared.
  const searchSessionRef = useRef<SearchSession | null>(null);
  // Monotonic id so a slow early response can't overwrite a later query's
  // results — or land in a box that has since been cleared.
  const searchSeqRef = useRef(0);

  // ── Logout ────────────────────────────────────────────────────────────────
  const handleLogout = async () => {
    try {
      await logout();
      addToast({
        title: "Logged out",
        description: "See you soon!",
        color: "success",
      });
    } catch {
      addToast({
        title: "Error",
        description: "Failed to log out. Try again.",
        color: "danger",
      });
    }
  };

  // ── Fetch clinic branding ──────────────────────────────────────────────────
  const fetchBranding = useCallback(async () => {
    if (!clinicId) return;
    try {
      const data = await clinicService.getClinicById(clinicId);

      startTransition(() => {
        setClinicData(data);
      });
    } catch (err) {
      console.error("Failed to fetch clinic branding:", err);
    }
  }, [clinicId]);

  useEffect(() => {
    fetchBranding();
  }, [fetchBranding]);

  // Listen for branding updates from other components (like ClinicSettingsPage)
  useEffect(() => {
    const handleUpdate = () => fetchBranding();

    window.addEventListener("clinic-branding-updated", handleUpdate);

    return () =>
      window.removeEventListener("clinic-branding-updated", handleUpdate);
  }, [fetchBranding]);

  const getLogoUrl = (logo?: string) => {
    if (!logo) return null;
    if (logo.startsWith("http")) return logo;
    // Legacy Appwrite IDs are no longer supported
    return null;
  };

  // ── Search ────────────────────────────────────────────────────────────────
  const getUncachedSearchSources = useCallback(
    (cid: string): Promise<UncachedSearchSources> => {
      const live = searchSessionRef.current;

      if (
        live &&
        live.clinicId === cid &&
        Date.now() - live.startedAt < SEARCH_SESSION_TTL_MS
      ) {
        return live.promise;
      }

      const promise = fetchUncachedSearchSources(cid);
      const session: SearchSession = {
        clinicId: cid,
        startedAt: Date.now(),
        promise,
      };

      searchSessionRef.current = session;
      // A failed or partial fetch must not be reused — drop the session so
      // the next refinement retries. The rejection itself still reaches the
      // awaiting performSearch (its catch shows "Search failed").
      promise.then(
        (data) => {
          if (data.partial && searchSessionRef.current === session) {
            searchSessionRef.current = null;
          }
        },
        () => {
          if (searchSessionRef.current === session) {
            searchSessionRef.current = null;
          }
        },
      );

      return promise;
    },
    [],
  );

  const performSearch = useCallback(
    async (query: string) => {
      if (!clinicId || query.trim().length < MIN_SEARCH_LENGTH) return;

      const seq = ++searchSeqRef.current;

      setIsSearching(true);
      try {
        // Patients and doctors come from the cached services, so these two
        // are in-memory after the first call. The other four have no cached
        // getter and stay live reads — but fetched once per search and shared
        // across its refinements, not once per pause in typing.
        const [patients, doctors, uncached] = await Promise.all([
          patientService.getPatientsByClinic(clinicId),
          doctorService.getDoctorsByClinic(clinicId),
          getUncachedSearchSources(clinicId),
        ]);
        const {
          enquiries,
          appointmentInvoices,
          pathologyInvoices,
          pharmacyPurchases,
        } = uncached;

        // A newer query was issued (or the box was cleared) while this one
        // was in flight; what it would show is no longer what was typed.
        if (seq !== searchSeqRef.current) return;

        const ql = query.toLowerCase();
        const results: SearchResult[] = [];

        patients.forEach((p) => {
          if (
            p.name?.toLowerCase().includes(ql) ||
            p.email?.toLowerCase().includes(ql) ||
            p.mobile?.toLowerCase().includes(ql) ||
            p.regNumber?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: p.id,
              type: "patient",
              title: p.name,
              subtitle: `Reg# ${p.regNumber}`,
              extraInfo: p.mobile || p.email,
              href: `/dashboard/patients/${p.id}`,
            });
          }
        });

        doctors.forEach((d) => {
          if (
            d.name?.toLowerCase().includes(ql) ||
            d.speciality?.toLowerCase().includes(ql) ||
            d.nmcNumber?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: d.id,
              type: "doctor",
              title: d.name,
              subtitle: d.speciality,
              extraInfo: d.nmcNumber ? `NMC: ${d.nmcNumber}` : undefined,
              href: `/dashboard/doctors/${d.id}`,
            });
          }
        });

        enquiries.forEach((e) => {
          if (
            e.fullName?.toLowerCase().includes(ql) ||
            e.phone?.toLowerCase().includes(ql) ||
            e.reasonForVisit?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: e.id,
              type: "enquiry",
              title: e.fullName,
              subtitle: `Enquiry: ${e.reasonForVisit || "General"}`,
              extraInfo: e.phone,
              href: "/dashboard/enquiries",
            });
          }
        });

        // Invoice search — matched on invoice/purchase number primarily
        // (the case a patient-name search can't cover: staff who only have
        // the number, not the name, and don't know which of the 3 billing
        // modules it's from).
        appointmentInvoices.forEach((b) => {
          if (
            b.invoiceNumber?.toLowerCase().includes(ql) ||
            b.patientName?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: b.id,
              type: "invoice",
              title: b.invoiceNumber,
              subtitle: `Appointment • ${b.patientName || "Cash Sales"}`,
              extraInfo: `NPR ${Math.round(b.totalAmount).toLocaleString()}`,
              href: `/dashboard/appointments-billing/${b.id}`,
            });
          }
        });

        pathologyInvoices.forEach((b) => {
          if (
            b.invoiceNumber?.toLowerCase().includes(ql) ||
            b.patientName?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: b.id,
              type: "invoice",
              title: b.invoiceNumber,
              subtitle: `Pathology • ${b.patientName || "Cash Sales"}`,
              extraInfo: `NPR ${Math.round(b.totalAmount).toLocaleString()}`,
              href: `/dashboard/pathology-billing/${b.id}`,
            });
          }
        });

        pharmacyPurchases.forEach((p) => {
          if (
            p.purchaseNo?.toLowerCase().includes(ql) ||
            p.patientName?.toLowerCase().includes(ql)
          ) {
            results.push({
              id: p.id,
              type: "invoice",
              title: p.purchaseNo,
              subtitle: `Pharmacy • ${p.patientName || "Walk-in Customer"}`,
              extraInfo: `NPR ${Math.round(p.netAmount).toLocaleString()}`,
              href: `/dashboard/pharmacy/purchase/${p.id}`,
            });
          }
        });

        // Sort by match position and type
        results.sort((a, b) => {
          // Some records (draft invoices awaiting a Java-assigned number,
          // older data missing a field) can have an undefined title —
          // guard rather than let one bad record crash the whole search.
          const aIndex = (a.title || "").toLowerCase().indexOf(ql);
          const bIndex = (b.title || "").toLowerCase().indexOf(ql);

          if (aIndex !== bIndex) return aIndex - bIndex;

          const typeOrder = { patient: 0, doctor: 1, invoice: 2, enquiry: 3 };

          return (
            (typeOrder[a.type as keyof typeof typeOrder] ?? 99) -
            (typeOrder[b.type as keyof typeof typeOrder] ?? 99)
          );
        });

        setSearchResults(results.slice(0, 10));
        setShowResults(true);
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        console.error("Search error:", err);
        addToast({ title: "Search failed", color: "danger" });
      } finally {
        // Only the latest search owns the spinner.
        if (seq === searchSeqRef.current) setIsSearching(false);
      }
    },
    [clinicId, getUncachedSearchSources],
  );

  useEffect(() => {
    clearTimeout(debounceRef.current);
    const trimmed = searchQuery.trim();

    if (trimmed.length < MIN_SEARCH_LENGTH) {
      // Nothing fires for an empty or 1-char box. Bumping the sequence also
      // discards any search still in flight, so its results can't pop open
      // over a box that no longer holds that query.
      searchSeqRef.current++;
      if (!trimmed) {
        // The box was cleared (or a result was picked): this search is over,
        // so the next one starts from fresh enquiry/invoice data.
        searchSessionRef.current = null;
      }
      setIsSearching(false);
      setSearchResults([]);
      setShowResults(false);

      return;
    }
    debounceRef.current = setTimeout(() => performSearch(searchQuery), 300);

    return () => clearTimeout(debounceRef.current);
  }, [searchQuery, performSearch]);

  // Close results on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setShowResults(false);
      }
    };

    document.addEventListener("mousedown", handler);

    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Ctrl/Cmd+K → focus search; Esc → close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === "Escape") {
        setShowResults(false);
        searchInputRef.current?.blur();
      }
    };

    document.addEventListener("keydown", handler);

    return () => document.removeEventListener("keydown", handler);
  }, []);

  const handleResultClick = (result: SearchResult) => {
    navigate(result.href);
    setSearchQuery("");
    setShowResults(false);
  };

  // A clinician's login is matched to their doctors/experts profile by
  // email (see the effect above) purely for operational purposes —
  // filtering their own queue, attributing notifications. Nothing keeps
  // that profile's name in sync with the Firebase Auth account's
  // displayName, which is typically set once at account creation and never
  // revisited. Observed live: an account created with the placeholder
  // "Dr. Clinic Doctor" stayed that way in the header after the doctor's
  // real profile was named "Dr. Pratik Bhusal" — every patient row, invoice
  // and queue the same login operates on shows the real name, so the
  // header disagreeing with all of them reads as if a different person is
  // logged in. The clinical profile is the actively-maintained name, so it
  // wins when one is matched.
  const displayName =
    clinicianDisplayName ||
    currentUser?.displayName ||
    currentUser?.email?.split("@")[0] ||
    "User";

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <header className="fixed top-0 left-0 right-0 z-30 h-14 bg-surface/80 backdrop-blur-xl border-b border-border-base flex items-center px-4 gap-4 print:hidden shadow-sm transition-all duration-300">
      {/* ── Left: toggle + logo ─────────────────────────────────────────── */}
      <div className="flex items-center gap-3 shrink-0">
        <Link
          className="flex items-center gap-2.5 text-text-main no-underline font-bold transition-all hover:opacity-90"
          to="/"
        >
          <div className="w-10 h-10 rounded-md bg-white dark:bg-zinc-900 flex items-center justify-center shrink-0 overflow-hidden shadow-sm shadow-primary/20 ring-1 ring-border-base p-1">
            <img
              alt="Clinic Logo"
              className="w-full h-full object-contain"
              src={
                clinicData?.logo
                  ? getLogoUrl(clinicData.logo) || "/logo.png"
                  : "/logo.png"
              }
              onError={(e) => {
                const target = e.target as HTMLImageElement;

                target.onerror = null;
                target.src = "/logo.png";
              }}
            />
          </div>
        </Link>

        <Button
          isIconOnly
          aria-label={isSidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          className="text-text-muted bg-surface-2 hover:bg-surface-3 hover:text-primary border border-border-base/50 shadow-sm transition-all duration-200 ml-1"
          color="default"
          radius="lg"
          size="sm"
          variant="flat"
          onClick={toggleSidebar}
        >
          {isSidebarOpen ? (
            <IoMenuOutline className="w-[18px] h-[18px]" />
          ) : (
            <IoMenuOutline className="w-[18px] h-[18px]" />
          )}
        </Button>
      </div>

      {/* ── Center: search ─────────────────────────────────────────────── */}
      <div className="hidden md:block absolute left-1/2 -translate-x-1/2 w-full max-w-[440px] transition-all">
        <Input
          ref={searchInputRef}
          fullWidth
          classNames={{
            inputWrapper:
              "rounded-xl bg-surface-2/50 border border-border-base/50 hover:bg-surface-2/80 focus-within:!bg-surface focus-within:shadow-md focus-within:shadow-primary/5 focus-within:!border-primary/50 h-9 px-3 transition-all duration-300",
            input: "text-[13px] text-text-main placeholder:text-text-muted/60",
          }}
          endContent={
            <div className="flex items-center gap-1.5 ml-1">
              {searchQuery ? (
                <button
                  className="text-text-muted hover:text-text-main transition-colors bg-surface-3 rounded-md p-0.5"
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setShowResults(false);
                  }}
                >
                  <IoCloseOutline className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden lg:inline-flex h-5 select-none items-center gap-1 rounded border border-border-base bg-surface-3 px-1.5 font-mono text-[10px] font-medium text-text-muted opacity-100">
                  <span className="text-[10px]">⌘</span>K
                </kbd>
              )}
            </div>
          }
          placeholder="Search specialists, patients, or records…"
          startContent={
            isSearching ? (
              <span className="w-3.5 h-3.5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            ) : (
              <IoSearchOutline className="w-3.5 h-3.5 text-text-muted/60 group-focus-within:text-primary transition-colors" />
            )
          }
          value={searchQuery}
          variant="flat"
          onChange={(e) => setSearchQuery(e.target.value)}
          onFocus={() => {
            if (searchQuery && searchResults.length > 0) setShowResults(true);
          }}
        />

        {/* Search results popover */}
        {showResults && (
          <div className="absolute top-[calc(100%+8px)] left-0 right-0 z-50">
            <Card className="border border-mountain-200/60 dark:border-zinc-800/60 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-xl shadow-xl shadow-mountain-900/5 dark:shadow-none rounded-xl overflow-hidden">
              <CardBody className="p-2">
                {searchResults.length === 0 ? (
                  <div className="text-center py-4">
                    <IoSearchOutline className="w-5 h-5 mx-auto mb-1 text-text-muted/30" />
                    <p className="text-xs text-text-muted">
                      No results for "{searchQuery}"
                    </p>
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {searchResults.map((result) => (
                      <button
                        key={`${result.type}-${result.id}`}
                        className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded text-left hover:bg-surface-2 transition-colors duration-75 focus:outline-none focus:bg-surface-2"
                        type="button"
                        onClick={() => handleResultClick(result)}
                      >
                        {/* Icon */}
                        <div
                          className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                            result.type === "patient"
                              ? "bg-primary/10 text-primary"
                              : result.type === "doctor"
                                ? "bg-success/10 text-success"
                                : result.type === "invoice"
                                  ? "bg-teal-500/10 text-teal-600"
                                  : "bg-amber-500/10 text-amber-600"
                          }`}
                        >
                          {result.type === "patient" ? (
                            <IoPersonOutline className="w-3.5 h-3.5" />
                          ) : result.type === "doctor" ? (
                            <IoMedicalOutline className="w-3.5 h-3.5" />
                          ) : result.type === "invoice" ? (
                            <IoReceiptOutline className="w-3.5 h-3.5" />
                          ) : (
                            <IoChatbubbleEllipsesOutline className="w-3.5 h-3.5" />
                          )}
                        </div>
                        {/* Text */}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-text-main truncate">
                            {result.title}
                          </p>
                          <p className="text-[11px] text-text-muted truncate">
                            {result.subtitle}
                          </p>
                        </div>
                        {/* Type badge */}
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-surface-2 text-text-muted shrink-0 capitalize">
                          {result.type}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </CardBody>
            </Card>
          </div>
        )}
      </div>

      {/* ── Right: actions + user ───────────────────────────────────────── */}
      <div className="ml-auto flex items-center gap-2.5 shrink-0">
        {/* Real-time Notifications Bell */}
        <div ref={notifContainerRef} className="relative">
          <button
            aria-label="Notifications"
            className="relative p-2 rounded-full border border-border-base/40 bg-surface-2/30 hover:bg-surface-2 hover:border-border-base transition-all duration-200"
            onClick={() => setIsNotifOpen(!isNotifOpen)}
          >
            <IoNotificationsOutline className="w-[18px] h-[18px] text-text-muted hover:text-primary transition-colors" />
            {unreadCount > 0 && (
              <span className="absolute top-0 right-0 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                {unreadCount}
              </span>
            )}
          </button>

          {isNotifOpen && (
            <div className="absolute right-0 mt-2 w-80 bg-surface border border-border-base shadow-xl rounded-xl overflow-hidden z-50 animate-in fade-in slide-in-from-top-2 duration-150">
              <div className="px-4 py-3 border-b border-border-base bg-surface-2 flex justify-between items-center">
                <span className="text-[12.5px] font-bold text-text-main">
                  Notifications ({unreadCount} unread)
                </span>
                {unreadCount > 0 && (
                  <button
                    className="text-[11px] text-primary hover:underline font-medium"
                    onClick={() => {
                      if (clinicId) {
                        NotificationService.markAllAsRead(clinicId, {
                          userId: currentUser?.uid,
                          role: userData?.role,
                          doctorId: currentDoctorId ?? undefined,
                          expertId: currentExpertId ?? undefined,
                        });
                      }
                    }}
                  >
                    Mark all read
                  </button>
                )}
              </div>

              <div className="max-h-[300px] overflow-y-auto divide-y divide-border-base">
                {notifications.length === 0 ? (
                  <div className="p-6 text-center text-text-muted">
                    <p className="text-[12px]">No unread notifications</p>
                  </div>
                ) : (
                  notifications.map((notif) => (
                    <div
                      key={notif.id}
                      className={`p-3 text-[12px] space-y-1 hover:bg-surface-2 transition-colors cursor-pointer relative ${!notif.read ? "bg-primary/5 border-l-2 border-primary" : ""}`}
                      onClick={() => {
                        if (notif.id) {
                          NotificationService.markAsRead(notif.id);
                        }
                        setIsNotifOpen(false);
                      }}
                    >
                      <div className="flex justify-between items-start gap-2">
                        <span
                          className={`font-semibold text-text-main ${!notif.read ? "text-primary" : ""}`}
                        >
                          {notif.title}
                        </span>
                        <span className="text-[9px] text-text-muted whitespace-nowrap">
                          {new Date(notif.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <p className="text-text-muted leading-snug">
                        {notif.message}
                      </p>
                    </div>
                  ))
                )}
              </div>

              <button
                className="w-full px-4 py-2.5 text-[11.5px] font-semibold text-primary hover:bg-surface-2 border-t border-border-base transition-colors"
                type="button"
                onClick={() => {
                  setIsNotifOpen(false);
                  navigate("/dashboard/notifications");
                }}
              >
                View all notifications
              </button>
            </div>
          )}
        </div>

        {/* Theme switch */}
        <ThemeSwitch />

        {/* User menu */}
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <button
              aria-label="User menu"
              className="flex items-center gap-2 pl-1.5 pr-2.5 py-1.5 rounded-full border border-border-base/40 bg-surface-2/30 hover:bg-surface-2 hover:border-border-base transition-all duration-200 ml-1 group"
              type="button"
            >
              <Avatar
                className="ring-2 ring-surface shadow-sm w-7 h-7"
                color="primary"
                name={displayName}
                size="sm"
                src={userData?.photoURL || currentUser?.photoURL || ""}
              />
              <span className="hidden sm:block text-[13px] font-semibold text-text-main max-w-[100px] truncate ml-0.5">
                {displayName}
              </span>
              <IoChevronDownOutline className="w-3.5 h-3.5 text-text-muted group-hover:text-primary transition-colors" />
            </button>
          </DropdownTrigger>

          <DropdownMenu aria-label="User actions">
            {/* Header info */}
            <DropdownSection showDivider>
              <div className="px-3 py-1.5">
                <p className="text-[11px] font-semibold text-text-main truncate">
                  {displayName}
                </p>
                <p className="text-[10px] text-text-muted truncate">
                  {currentUser?.email}
                </p>
              </div>
            </DropdownSection>

            <DropdownSection showDivider>
              <DropdownItem
                startContent={<IoPersonCircleOutline className="w-3.5 h-3.5" />}
                onClick={() => navigate("/dashboard/profile")}
              >
                My Profile
              </DropdownItem>
              <DropdownItem
                startContent={<IoSettingsOutline className="w-3.5 h-3.5" />}
                onClick={() => navigate("/dashboard/settings")}
              >
                System Settings
              </DropdownItem>
            </DropdownSection>

            <DropdownItem
              color="danger"
              startContent={<IoLogOutOutline className="w-3.5 h-3.5" />}
              onClick={handleLogout}
            >
              Log Out
            </DropdownItem>
          </DropdownMenu>
        </Dropdown>
      </div>
    </header>
  );
};

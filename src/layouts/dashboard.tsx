import React, { useState, useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import clsx from "clsx";
import { collection, query, where, onSnapshot } from "firebase/firestore";
import {
  IoMenuOutline,
  IoCloseOutline,
  IoChevronForwardOutline,
  IoAppsOutline,
  IoWarningOutline,
  IoRefreshOutline,
  IoHeadsetOutline,
} from "react-icons/io5";

import { db } from "@/config/firebase";
import { useAuthContext } from "@/context/AuthContext";
import { useNavigation } from "@/hooks/useNavigation";
import { useTheme } from "@/context/ThemeContext";
import { DashboardHeader } from "@/components/dashboard-header";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { NavItem } from "@/services/navigationService";
import { prefetchChunks } from "@/utils/prefetchRoutes";
// Custom UI components — no HeroUI
import { Button } from "@/components/ui/button";
import { appointmentService } from "@/services/appointmentService";

export interface DashboardLayoutProps {
  children: React.ReactNode;
}

export default function DashboardLayout({ children }: DashboardLayoutProps) {
  const location = useLocation();
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const { currentUser, userData, clinicId } = useAuthContext();
  const { isDark } = useTheme();
  const [expandedMenus, setExpandedMenus] = useState<Set<string>>(new Set());
  const [pendingPrescriptionCount, setPendingPrescriptionCount] = useState(0);
  const [pendingPathologyCount, setPendingPathologyCount] = useState(0);
  const [pendingAppointmentsCount, setPendingAppointmentsCount] = useState(0);

  const { navItems, loading, error, refreshNavigation } = useNavigation();

  // Listen to pending prescriptions for notification badge
  useEffect(() => {
    if (!clinicId) return;

    const prescriptionsRef = collection(db, "prescriptions");
    const q = query(
      prescriptionsRef,
      where("clinicId", "==", clinicId),
      where("sendToPharmacy", "==", true),
      where("status", "==", "active"),
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setPendingPrescriptionCount(snapshot.size);
      },
      (error) => {
        console.error("Error listening to prescriptions:", error);
      },
    );

    return () => unsubscribe();
  }, [clinicId]);

  // Listen to pending web appointments for notification badge.
  //
  // The badge counts website bookings still awaiting confirmation (status
  // "scheduled"), which are only actionable around the present: a request for
  // a date more than a week gone can no longer be confirmed, while the
  // trailing week keeps an after-hours / weekend / holiday booking visible on
  // the next working day. So the listener is bounded to
  // [today − 7 days, today + 2 years). The forward edge exists only because
  // the service's range needs a finite end; two years is past any real
  // booking horizon yet still surfaces a typo'd year. Unbounded, this
  // session-long listener streamed every appointment the clinic has ever
  // created and re-delivered all of it to every open tab on any single
  // appointment write. The bounded query uses the existing
  // (clinicId, appointmentDate DESC) composite index — the same shape the
  // front-office desk already runs. The window is anchored at subscribe
  // time; a session left open past midnight drifts a day at either edge,
  // which is harmless here.
  useEffect(() => {
    if (!clinicId && !userData?.role?.includes("owner")) return;

    const todayStart = new Date();

    todayStart.setHours(0, 0, 0, 0);
    const start = new Date(todayStart);

    start.setDate(start.getDate() - 7);
    const end = new Date(todayStart);

    end.setFullYear(end.getFullYear() + 2);

    const unsubscribe = appointmentService.subscribeToClinicAppointments(
      clinicId,
      (appointments) => {
        let count = 0;
        appointments.forEach((data) => {
          if (data.status === "scheduled" && data.createdBy === "website") {
            count++;
          }
        });
        setPendingAppointmentsCount(count);
      },
      (error) => {
        console.error("Error listening to pending appointments:", error);
      },
      { start, end },
    );

    return () => unsubscribe();
  }, [clinicId, userData?.role]);

  // Listen to pending pathology bills for notification badge
  useEffect(() => {
    if (!clinicId) return;

    const pathologyRef = collection(db, "pathologyBilling");
    const q = query(
      pathologyRef,
      where("clinicId", "==", clinicId),
      where("status", "==", "draft"),
    );

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setPendingPathologyCount(snapshot.size);
      },
      (error) => {
        console.error("Error listening to pathology bills:", error);
      },
    );

    return () => unsubscribe();
  }, [clinicId]);

  // Prefetch likely next routes after first render
  useEffect(() => {
    if (loading) return;
    const topLevel = navItems.slice(0, 4);

    prefetchChunks(
      topLevel.map((i) => ({
        path: i.href,
        importChunk: () => {
          if (i.href.startsWith("/dashboard/patients"))
            return import("@/pages/dashboard/patients");
          if (i.href.startsWith("/dashboard/appointments"))
            return import("@/pages/dashboard/appointments");
          if (i.href.startsWith("/dashboard/doctors"))
            return import("@/pages/dashboard/doctors");
          if (i.href.startsWith("/dashboard/medicine-management"))
            return import("@/pages/dashboard/medicine-management/index");

          return Promise.resolve();
        },
      })),
    );
  }, [loading, navItems]);

  // Handle responsive sidebar
  useEffect(() => {
    const handleResize = () => {
      setIsSidebarOpen(window.innerWidth >= 768);
    };

    handleResize();
    window.addEventListener("resize", handleResize);

    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Auto-expand parent menus when a child page is active
  useEffect(() => {
    if (loading || navItems.length === 0) return;
    const expanded = new Set<string>();

    const check = (items: NavItem[]) => {
      items.forEach((item) => {
        if (item.children.length > 0) {
          const hasActiveChild = item.children.some((child) =>
            isPathActive(child),
          );

          if (hasActiveChild) expanded.add(item.href);
          check(item.children);
        }
      });
    };

    check(navItems);
    setExpandedMenus(expanded);
  }, [location.pathname, navItems, loading]);

  const toggleSubMenu = (href: string) => {
    setExpandedMenus((prev) => {
      const next = new Set(prev);

      next.has(href) ? next.delete(href) : next.add(href);

      return next;
    });
  };

  const isPathActive = (item: NavItem): boolean => {
    if (location.pathname === item.href) return true;
    // A bare startsWith also matched "/dashboard/appointments-billing"
    // against "/dashboard/appointments" (and "/dashboard/billing-counter"/
    // "/dashboard/billing-help" against "/dashboard/billing") — two
    // sidebar sections lighting up at once. Requiring the next character
    // to be a path separator keeps a real sub-route ("/appointments/new")
    // matching while a sibling route that merely shares the prefix no
    // longer does.
    if (
      item.href !== "/dashboard" &&
      location.pathname.startsWith(`${item.href}/`)
    )
      return true;

    return item.children.some((child) => isPathActive(child));
  };

  // ── Render a nav item recursively ──────────────────────────────────────────
  const renderNavItem = (item: NavItem, level = 0): React.ReactNode => {
    const hasChildren = item.children.length > 0;
    const isExpanded = expandedMenus.has(item.href);
    const isActive = isPathActive(item);

    const itemBase = clsx(
      "relative group flex items-center px-3 py-1 text-[14px] font-medium rounded-xl transition-all duration-300 select-none cursor-pointer mb-0",
      level > 0 && "ml-3",
      isActive
        ? "text-primary"
        : "text-text-muted hover:text-text-main hover:bg-primary/5 dark:hover:bg-primary/10",
    );

    return (
      <motion.div
        key={item.href}
        layout
        animate={{ opacity: 1, x: 0 }}
        initial={{ opacity: 0, x: -5 }}
        transition={{ duration: 0.2 }}
      >
        {hasChildren ? (
          <div
            className={clsx(
              "flex items-center rounded-lg overflow-hidden group/nav",
              level > 0 && "ml-3",
            )}
          >
            {/* Clickable link area */}
            <Link
              className={clsx(
                "relative flex items-center flex-1 px-3 py-1 text-[14.5px] font-medium transition-all duration-300 rounded-l-xl",
                isActive
                  ? "text-primary font-semibold"
                  : "text-text-muted hover:text-text-main hover:bg-primary/5 dark:hover:bg-primary/10",
              )}
              to={item.href}
            >
              {isActive && (
                <>
                  <motion.div
                    className="absolute inset-0 bg-primary/5 dark:bg-primary/10 rounded-lg z-0"
                    layoutId="active-nav-bg"
                    transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                  />
                  <motion.div
                    className="absolute left-0 top-1 bottom-1 w-[3px] bg-primary rounded-r-full z-10"
                    layoutId="active-indicator"
                    transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                  />
                </>
              )}
              <span className="relative z-10 mr-2 shrink-0 opacity-80 group-hover:opacity-100 transition-opacity [&>svg]:w-4 [&>svg]:h-4">
                {item.icon}
              </span>
              <span className="relative z-10 truncate" title={item.title}>{item.title}</span>
              {item.title === "Pharmacy" && pendingPrescriptionCount > 0 && (
                <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                  {pendingPrescriptionCount}
                </span>
              )}
              {item.title === "Pathology" && pendingPathologyCount > 0 && (
                <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                  {pendingPathologyCount}
                </span>
              )}
              {item.title === "Appointments" && pendingAppointmentsCount > 0 && (
                <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-teal-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                  {pendingAppointmentsCount}
                </span>
              )}
            </Link>

            {/* Subtree toggle */}
            <button
              aria-label={isExpanded ? "Collapse" : "Expand"}
              className={clsx(
                "relative z-10 flex items-center justify-center w-8 py-1 shrink-0 transition-all duration-300 rounded-r-xl",
                isActive
                  ? "text-primary hover:bg-primary/10"
                  : "text-text-muted hover:text-text-main hover:bg-primary/5 dark:hover:bg-primary/10",
              )}
              onClick={() => toggleSubMenu(item.href)}
            >
              <IoChevronForwardOutline
                className={clsx(
                  "w-3 h-3 transition-transform duration-300",
                  isExpanded && "rotate-90",
                )}
              />
            </button>
          </div>
        ) : (
          <Link className={itemBase} to={item.href}>
            {isActive && (
              <>
                <motion.div
                  className="absolute inset-0 bg-primary/5 dark:bg-primary/10 rounded-lg z-0"
                  layoutId="active-nav-bg"
                  transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                />
                <motion.div
                  className="absolute left-0 top-1.5 bottom-1.5 w-[3px] bg-primary rounded-r-full z-10"
                  layoutId="active-indicator"
                  transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                />
              </>
            )}
            <span className="relative z-10 mr-2 shrink-0 opacity-80 group-hover:opacity-100 transition-opacity [&>svg]:w-4 [&>svg]:h-4">
              {item.icon}
            </span>
            <span className="relative z-10 truncate" title={item.title}>{item.title}</span>
            {item.title === "Pharmacy" && pendingPrescriptionCount > 0 && (
              <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                {pendingPrescriptionCount}
              </span>
            )}
            {item.title === "Pathology" && pendingPathologyCount > 0 && (
              <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                {pendingPathologyCount}
              </span>
            )}
            {item.title === "Appointments" && pendingAppointmentsCount > 0 && (
              <span className="relative z-10 ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-teal-500 px-1.5 text-[10px] font-bold text-white shadow-sm ring-1 ring-white/10 animate-pulse">
                {pendingAppointmentsCount}
              </span>
            )}
          </Link>
        )}

        {/* Children */}
        {hasChildren && isExpanded && (
          <div className="ml-5 mt-1 space-y-0.5 mb-1 border-l-2 border-primary/10 dark:border-primary/5 pl-2">
            {item.children.map((child) => renderNavItem(child, level + 1))}
          </div>
        )}
      </motion.div>
    );
  };

  const toggleSidebar = () => setIsSidebarOpen((v) => !v);

  const formatRole = (role?: string): string => {
    if (!role) return "User";
    const map: Record<string, string> = {
      "clinic-admin": "Clinic Admin",
      doctor: "Doctor",
      nurse: "Nurse",
      receptionist: "Receptionist",
      staff: "Staff",
      "front-office": "Front Office",
    };

    return (
      map[role] ??
      role.replace(/-/g, " ").replace(/\b\w/g, (l) => l.toUpperCase())
    );
  };

  return (
    <div className="dashboard-shell flex flex-col h-screen bg-bg print:!h-auto print:!bg-white print:!block print:!w-full print:!max-w-none">
      {/* ── Top header ──────────────────────────────────────────────────── */}
      <div className="print:hidden">
        <DashboardHeader
          isSidebarOpen={isSidebarOpen}
          toggleSidebar={toggleSidebar}
        />
      </div>

      <div className="flex flex-1 pt-14 print:!pt-0 print:!block print:!w-full print:!max-w-none">
        {/* ── Sidebar ───────────────────────────────────────────────────── */}
        <aside
          aria-label="Sidebar navigation"
          className={clsx(
            "fixed inset-y-0 top-14 left-0 z-20 w-[240px]",
            "transition-all duration-300 ease-in-out",
            "bg-surface/80 backdrop-blur-xl border-r border-border-base flex flex-col print:hidden",
            isSidebarOpen ? "translate-x-0" : "-translate-x-full",
          )}
          style={{ height: "calc(100vh - 3.5rem)" }}
        >
          {/* Navigation */}
          <nav className="flex-1 px-2 py-2 space-y-0.5 overflow-y-auto scrollbar-thin scrollbar-thumb-zinc-700 scrollbar-track-zinc-950">
            {loading ? (
              // Skeleton
              Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 px-2.5 py-1.5 animate-pulse"
                >
                  <div className="w-3.5 h-3.5 rounded bg-zinc-700" />
                  <div
                    className="h-3 rounded bg-zinc-700 flex-1"
                    style={{ width: `${50 + ((i * 13) % 40)}%` }}
                  />
                </div>
              ))
            ) : error ? (
              <div className="text-center py-4">
                <IoWarningOutline className="w-4 h-4 mx-auto mb-1.5 text-red-400" />
                <p className="text-[11px] text-zinc-500">Navigation failed</p>
                <button
                  className="text-[11px] text-teal-400 hover:underline mt-1"
                  onClick={refreshNavigation}
                >
                  Retry
                </button>
              </div>
            ) : navItems.length > 0 ? (
              (() => {
                const categories: (
                  | "MAIN"
                  | "CLINICAL"
                  | "OPERATIONS"
                  | "ADMIN"
                )[] = ["MAIN", "CLINICAL", "OPERATIONS", "ADMIN"];

                return categories.map((cat) => {
                  const items = navItems.filter((i) => i.category === cat);

                  if (items.length === 0) return null;

                  return (
                    <div key={cat} className="space-y-0.5">
                      {cat !== "MAIN" && (
                        <div className="px-4 pt-1.5 pb-0 text-[12px] font-bold text-primary/70 uppercase tracking-[0.1em]">
                          {cat}
                        </div>
                      )}
                      <div className="px-2 space-y-0.5">
                        {items.map((item) => renderNavItem(item))}
                      </div>
                    </div>
                  );
                });
              })()
            ) : (
              renderNavItem({
                title: "Dashboard",
                href: "/dashboard",
                icon: <IoAppsOutline />,
                children: [],
                category: "MAIN",
              })
            )}
          </nav>

          {/* Bottom action */}
          <div className="px-4 py-3 shrink-0 border-t border-border-base bg-surface-2/30 flex gap-2">
            <Button
              className="flex-1 text-[13.5px] h-[32px] text-text-muted hover:bg-surface-3 hover:text-primary transition-all duration-200"
              color="default"
              size="sm"
              startContent={<IoHeadsetOutline className="w-4 h-4" />}
              variant="light"
            >
              Support
            </Button>
            <Button
              isIconOnly
              aria-label="Refresh navigation"
              className="text-text-muted hover:bg-surface-3 hover:text-primary h-[32px] w-[32px] min-w-0"
              disabled={loading}
              title="Refresh navigation"
              variant="light"
              onClick={refreshNavigation}
            >
              <IoRefreshOutline
                className={clsx("w-3.5 h-3.5", loading && "animate-spin")}
              />
            </Button>
          </div>
        </aside>

        <main
          className={clsx(
            "flex-1 w-full flex flex-col items-start justify-start transition-all duration-300 ease-in-out overflow-hidden relative print:!overflow-visible print:!pl-0 print:!ml-0 print:!h-auto print:!block print:!w-full print:!max-w-none",
            "bg-bg mesh-gradient",
            isSidebarOpen ? "md:pl-[240px]" : "",
          )}
          style={{ height: "calc(100vh - 3.5rem)" }}
        >
          {/* Content well with subtle mesh gradient */}
          <div
            className="w-full h-full overflow-auto print:p-0 cv-auto will-scroll relative z-10 print:!h-auto print:overflow-visible"
            id="dashboard-scroll-container"
          >
            <motion.div
              key={location.pathname}
              animate={{ opacity: 1, y: 0 }}
              className="w-full px-4 py-3 pb-10 min-h-full print:px-8 print:pt-8 print:pb-0 print:!min-h-0"
              initial={{ opacity: 0, y: 10 }}
              transition={{ duration: 0.4, ease: "easeOut" }}
            >
              {!loading && <Breadcrumbs navItems={navItems} />}
              {children}
            </motion.div>
          </div>
        </main>

        {/* ── Mobile overlay ────────────────────────────────────────────── */}
        {isSidebarOpen && (
          <div
            aria-hidden
            className="fixed inset-0 z-10 bg-black/30 md:hidden"
            onClick={toggleSidebar}
          />
        )}

        {/* ── Mobile FAB toggle ────────────────────────────────────────── */}
        <Button
          isIconOnly
          aria-label={isSidebarOpen ? "Close sidebar" : "Open sidebar"}
          className="fixed bottom-5 right-5 z-30 md:hidden w-9 h-9"
          color="primary"
          radius="full"
          size="sm"
          onClick={toggleSidebar}
        >
          {isSidebarOpen ? (
            <IoCloseOutline className="w-5 h-5" />
          ) : (
            <IoMenuOutline className="w-5 h-5" />
          )}
        </Button>
      </div>
    </div>
  );
}

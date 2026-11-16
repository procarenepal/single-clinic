// src/services/navigationService.tsx
// Updated with Accounts and HR

import * as Icons from "react-icons/io5";
import React from "react";

import { cacheService } from "./cacheService";
import { rbacService } from "./rbacService";
import { clinicService } from "./clinicService";
import { appointmentBillingService } from "./appointmentBillingService";

export interface NavItem {
  title: string;
  href: string;
  icon: React.ReactNode;
  children: NavItem[];
  category?: "MAIN" | "CLINICAL" | "OPERATIONS" | "ADMIN";
}

export interface NavigationResult {
  navItems: NavItem[];
  etag: string;
  fromCache: boolean;
}

class NavigationService {
  /**
   * Which top-level section a page belongs to. Every title the clinic
   * actually has is listed explicitly below, by role — a page not yet in
   * any list still falls to ADMIN (so a brand-new page never breaks the
   * sidebar), but that fallback is logged so it gets a real bucket instead
   * of quietly growing ADMIN into a dumping ground again, which is exactly
   * how it had accumulated 17 unrelated items (operational screens like
   * Billing Counter and Daily Report alongside pure configuration) before
   * this list existed.
   */
  private assignCategory(title: string): NavItem["category"] {
    const CORE = [
      "Dashboard",
      "Patients",
      "Appointments",
      "Prescriptions",
      "Enquiry Management",
      "Enquiries",
    ];
    const CLINICAL = [
      "Doctors",
      "Experts",
      "Medicine",
      "Medicine Management",
      "Bed Management",
      "Pharmacy",
      "Pathology",
    ];
    // Where the clinic actually transacts, day to day — including the two
    // report/counter screens staff use constantly, not just the modules
    // whose names happen to start with "Billing".
    const OPERATIONS = [
      "Communication",
      "Billing",
      "Billing Counter",
      "Appointment Billing",
      "Front Office",
      "Accounts",
      "Inventory",
      "Daily Report",
      "Patient Follow-ups",
    ];
    // Configuration and clinic-wide administration — reached rarely, not
    // part of a normal day's workflow.
    const ADMIN = [
      "HR Management",
      "Reports",
      "Text Editor",
      "Settings",
      "Audit Logs",
      "Billing Help",
    ];

    if (CORE.includes(title)) return "MAIN";
    if (CLINICAL.includes(title)) return "CLINICAL";
    if (OPERATIONS.includes(title)) return "OPERATIONS";
    if (ADMIN.includes(title)) return "ADMIN";

    if (import.meta.env?.DEV) {
      console.warn(
        `[navigationService] "${title}" has no explicit sidebar category — defaulting to ADMIN. Add it to assignCategory's lists.`,
      );
    }

    return "ADMIN";
  }

  /**
   * Dynamic icon renderer
   */
  private renderIcon(iconName?: string): React.ReactNode {
    const className = "w-5 h-5";

    // Mapping for more premium icons
    const iconMapping: Record<string, string> = {
      IoGridOutline: "IoAppsOutline",
      IoPeopleOutline: "IoPeopleCircleOutline",
      IoCalendarOutline: "IoCalendarClearOutline",
      IoDocumentTextOutline: "IoDocumentAttachOutline",
      IoChatboxEllipsesOutline: "IoChatbubbleEllipsesOutline",
    };

    const resolvedIconName =
      iconName && iconMapping[iconName] ? iconMapping[iconName] : iconName;

    if (!resolvedIconName) return <Icons.IoAppsOutline className={className} />;

    // Resolve icon component dynamically from Ionicons by key
    const iconsRegistry = Icons as unknown as Record<
      string,
      React.ComponentType<{ className?: string }>
    >;
    const IconComponent = iconsRegistry[resolvedIconName];

    if (IconComponent) {
      return <IconComponent className={className} />;
    }

    return <Icons.IoAppsOutline className={className} />;
  }

  /**
   * Build navigation items for administrators (System Owner / Clinic Admin)
   */
  private async buildAdminNavigation(
    clinicId: string,
    role: string,
  ): Promise<NavItem[]> {
    const items: NavItem[] = [
      {
        title: "Dashboard",
        href: "/dashboard",
        icon: <Icons.IoAppsOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Front Office",
        href: "/dashboard/front-office",
        icon: <Icons.IoCalendarOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Patient Follow-ups",
        href: "/dashboard/follow-ups",
        icon: <Icons.IoCheckmarkDoneCircleOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Accounts",
        href: "/dashboard/accounts",
        icon: <Icons.IoCardOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "HR Management",
        href: "/dashboard/hr",
        icon: <Icons.IoPeopleOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Inventory",
        href: "/dashboard/inventory",
        icon: <Icons.IoCubeOutline className="w-5 h-5" />,
        children: [],
      },
      // IRD's Electronic Billing Procedure requires this user manual
      // "embedded within the software" — it existed as a page (reachable
      // only via a small link buried in Settings > Clinic) but had no
      // direct sidebar entry, so "embedded" wasn't actually demonstrable
      // by clicking through the app's own navigation.
      {
        title: "Billing Help",
        href: "/dashboard/billing-help",
        icon: <Icons.IoHelpCircleOutline className="w-5 h-5" />,
        children: [],
      },
    ];

    // Get pages assigned to the system
    let availablePages = [];

    availablePages = await rbacService.getAvailablePagesForClinic(clinicId);

    // Populate children for hardcoded items
    items.forEach((item) => {
      if (item.href !== "/dashboard") {
        const children = availablePages
          .filter(
            (page) =>
              page.path.startsWith(item.href + "/") &&
              page.path !== item.href &&
              page.showInSidebar !== false,
          )
          .map((child) => ({
            title: child.name,
            href: child.path,
            icon: this.renderIcon(child.icon),
            children: [],
          }));

        item.children = children;

        // If admin doesn't have access to the parent page itself, redirect the parent link to the first accessible child
        const hasParentAccess = availablePages.some(
          (p) => p.path === item.href,
        );

        if (!hasParentAccess && children.length > 0) {
          item.href = children[0].href;
        }
      }
    });

    if (availablePages.length > 0) {
      // Filter and add parent pages
      availablePages.forEach((page) => {
        // Prevent duplicates for core modules
        if (
          items.some(
            (item) => item.title === page.name || item.href === page.path,
          )
        )
          return;

        if (
          page.path !== "/dashboard" &&
          !page.parentId &&
          page.showInSidebar !== false
        ) {
          // Filter children
          const accessibleChildren = availablePages
            .filter(
              (child) =>
                child.parentId === page.id && child.showInSidebar !== false,
            )
            .map((child) => ({
              title: child.name,
              href: child.path,
              icon: this.renderIcon(child.icon),
              children: [],
            }));

          items.push({
            title: page.name,
            href: page.path,
            icon: this.renderIcon(page.icon),
            children: accessibleChildren,
          });
        }
      });
    }

    // Assign categories
    items.forEach((item) => {
      item.category = this.assignCategory(item.title);
    });

    // Sort items according to preferred feature layout
    const targetOrder = [
      "Dashboard",
      "Patients",
      "Appointments",
      "Prescriptions",
      "Doctors",
      "Experts",
      "Medicine",
      "Medicine Management",
      "Bed Management",
      "Pharmacy",
      "Pathology",
      "HR Management",
      "Communication",
      "Billing",
      "Appointment Billing",
      "Front Office",
      "Patient Follow-ups",
      "Accounts",
      "Reports",
      "Inventory",
      "Text Editor",
      "Settings",
      "Billing Help",
      "Enquiry Management",
      "Enquiries",
    ];

    items.sort((a, b) => {
      let idxA = targetOrder.indexOf(a.title);
      let idxB = targetOrder.indexOf(b.title);

      if (idxA === -1) idxA = 999;
      if (idxB === -1) idxB = 999;
      if (idxA !== idxB) return idxA - idxB;

      return a.title.localeCompare(b.title);
    });

    return items;
  }

  /**
   * Build navigation items for regular users
   */
  private async buildRegularUserNavigation(
    userId: string,
    clinicId: string,
    role?: string,
  ): Promise<NavItem[]> {
    let items: NavItem[] = [
      {
        title: "Dashboard",
        href: "/dashboard",
        icon: <Icons.IoAppsOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Front Office",
        href: "/dashboard/front-office",
        icon: <Icons.IoCalendarOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Patient Follow-ups",
        href: "/dashboard/follow-ups",
        icon: <Icons.IoCheckmarkDoneCircleOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Prescriptions",
        href: "/dashboard/prescriptions",
        icon: <Icons.IoDocumentTextOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Accounts",
        href: "/dashboard/accounts",
        icon: <Icons.IoCardOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "HR Management",
        href: "/dashboard/hr",
        icon: <Icons.IoPeopleOutline className="w-5 h-5" />,
        children: [],
      },
      {
        title: "Inventory",
        href: "/dashboard/inventory",
        icon: <Icons.IoCubeOutline className="w-5 h-5" />,
        children: [],
      },
    ];

    // Get accessible pages through RBAC
    const userAccessiblePages = await rbacService.getAccessiblePagesForUser(
      userId,
      clinicId,
    );

    // Filter out core modules that the user doesn't have access to
    items = items.filter((item) => {
      return userAccessiblePages.some((page) => {
        if (item.href === "/dashboard") {
          // The Dashboard nav item should only show if they explicitly have access to /dashboard.
          // Otherwise, since every page starts with /dashboard/, it would never be hidden.
          return page.path === "/dashboard";
        }

        return page.path === item.href || page.path.startsWith(item.href + "/");
      });
    });

    // Populate children for hardcoded items
    items.forEach((item) => {
      if (item.href !== "/dashboard") {
        const children = userAccessiblePages
          .filter(
            (page) =>
              page.path.startsWith(item.href + "/") &&
              page.path !== item.href &&
              page.showInSidebar !== false,
          )
          .map((child) => ({
            title: child.name,
            href: child.path,
            icon: this.renderIcon(child.icon),
            children: [],
          }));

        item.children = children;

        // If user doesn't have access to the parent page itself, redirect the parent link to the first accessible child
        const hasParentAccess = userAccessiblePages.some(
          (p) => p.path === item.href,
        );

        if (!hasParentAccess && children.length > 0) {
          item.href = children[0].href;
        }
      }
    });

    // Also get all clinic type pages for comparison
    const allClinicTypePages =
      await rbacService.getAvailablePagesForClinic(clinicId);

    // Check billing settings to filter billing-related pages
    let isBillingEnabled = false;

    try {
      const billingSettings =
        await appointmentBillingService.getBillingSettings(clinicId);

      isBillingEnabled =
        billingSettings &&
        billingSettings.enabledByAdmin &&
        billingSettings.isActive;
    } catch (error) {
      console.error("Error checking billing settings:", error);
      isBillingEnabled = false;
    }

    if (userAccessiblePages.length > 0) {
      // Filter and add parent pages that the user has access to
      userAccessiblePages.forEach((page) => {
        // Prevent duplicates for core modules
        if (
          items.some(
            (item) => item.title === page.name || item.href === page.path,
          )
        )
          return;

        if (
          page.path !== "/dashboard" &&
          !page.parentId &&
          page.showInSidebar !== false
        ) {
          // Filter out billing-related pages if billing is disabled
          if (!isBillingEnabled && this.isBillingRelatedPage(page.path)) {
            return;
          }

          // Filter children
          const accessibleChildren = userAccessiblePages
            .filter((child) => {
              if (child.parentId !== page.id || child.showInSidebar === false) {
                return false;
              }
              if (!isBillingEnabled && this.isBillingRelatedPage(child.path)) {
                return false;
              }

              return true;
            })
            .map((child) => ({
              title: child.name,
              href: child.path,
              icon: this.renderIcon(child.icon),
              children: [],
            }));

          items.push({
            title: page.name,
            href: page.path,
            icon: this.renderIcon(page.icon),
            children: accessibleChildren,
          });
        }
      });
    }

    // Sort items according to preferred feature layout
    const targetOrder = [
      "Dashboard",
      "Patients",
      "Appointments",
      "Prescriptions",
      "Doctors",
      "Experts",
      "Medicine",
      "Medicine Management",
      "Bed Management",
      "Pharmacy",
      "Pathology",
      "HR Management",
      "Communication",
      "Billing",
      "Appointment Billing",
      "Front Office",
      "Accounts",
      "Reports",
      "Inventory",
      "Text Editor",
      "Settings",
      "Enquiry Management",
      "Enquiries",
    ];

    items.sort((a, b) => {
      let idxA = targetOrder.indexOf(a.title);
      let idxB = targetOrder.indexOf(b.title);

      if (idxA === -1) idxA = 999;
      if (idxB === -1) idxB = 999;
      if (idxA !== idxB) return idxA - idxB;

      return a.title.localeCompare(b.title);
    });

    // Assign categories
    items.forEach((item) => {
      item.category = this.assignCategory(item.title);
    });

    return items;
  }

  /**
   * Check if a page path is billing-related
   */
  private isBillingRelatedPage(path: string): boolean {
    const billingPaths = [
      "/dashboard/appointments-billing",
      "/dashboard/billing",
    ];

    return billingPaths.some(
      (billingPath) =>
        path === billingPath || path.startsWith(billingPath + "/"),
    );
  }

  /**
   * Get navigation items with ETag caching
   */

  async getNavigationItems(
    userId: string,
    clinicId: string,
    role: string,
    clientETag?: string,
  ): Promise<NavigationResult> {
    const cachedData = cacheService.getNavigationCache(userId, clinicId, role);

    if (cachedData && clientETag) {
      if (
        !cacheService.hasNavigationChanged(userId, clinicId, role, clientETag)
      ) {
        return {
          navItems: cachedData.navItems,
          etag: clientETag,
          fromCache: true,
        };
      }
    }

    let navItems: NavItem[] = [];
    let isMultiBranchEnabled = false;
    let isBillingEnabled = false;

    try {
      try {
        if (clinicId) {
          const clinic = await clinicService.getClinicById(clinicId);

          isMultiBranchEnabled = clinic?.isMultiBranchEnabled || false;
        }
      } catch (error) {
        console.error("Error checking clinic multi-branch status:", error);
      }

      try {
        const billingSettings =
          await appointmentBillingService.getBillingSettings(clinicId);

        isBillingEnabled =
          billingSettings &&
          billingSettings.enabledByAdmin &&
          billingSettings.isActive;
      } catch (error) {
        console.error("Error checking billing settings for cache:", error);
      }

      switch (role) {
        case "clinic-admin":
          navItems = await this.buildAdminNavigation(clinicId, role);
          break;

        default:
          navItems = await this.buildRegularUserNavigation(userId, clinicId);
          break;
      }
    } catch (error) {
      console.error("Error building navigation:", error);
      navItems = [
        {
          title: "Dashboard",
          href: "/dashboard",
          icon: <Icons.IoAppsOutline className="w-5 h-5" />,
          children: [],
          category: "MAIN",
        },
      ];
    }

    const cacheData = {
      navItems,
      userRole: role,
      clinicId,
      userId,
      isMultiBranchEnabled,
      isBillingEnabled,
    };

    const etag = cacheService.setNavigationCache(
      userId,
      clinicId,
      role,
      cacheData,
    );

    return {
      navItems,
      etag,
      fromCache: false,
    };
  }

  invalidateUserCache(userId: string, clinicId: string, role: string): void {
    cacheService.invalidateNavigationCache(userId, clinicId, role);
  }

  invalidateClinicCache(clinicId: string): void {
    cacheService.invalidateClinicNavigationCache(clinicId);
  }

  async refreshNavigation(
    userId: string,
    clinicId: string,
    role: string,
  ): Promise<NavigationResult> {
    this.invalidateUserCache(userId, clinicId, role);

    return this.getNavigationItems(userId, clinicId, role);
  }
}
export const navigationService = new NavigationService();

import { Link, useLocation } from "react-router-dom";
import { IoChevronForwardOutline } from "react-icons/io5";

import { NavItem } from "@/services/navigationService";

/**
 * Route-driven breadcrumb trail rendered once by DashboardLayout, so every
 * dashboard page gets it without touching the page. Labels come from the
 * same nav config the sidebar uses (so "/dashboard/patients" reads
 * "Patients", not "patients"); segments with no nav entry fall back to a
 * readable form - "new" -> "New", a Firestore document id -> "Details".
 *
 * Before this there was no breadcrumb anywhere: on a deep page (an
 * invoice, a patient's billing tab) the only way back up the hierarchy was
 * the browser's Back button or re-clicking the sidebar from the top.
 */
export function Breadcrumbs({ navItems }: { navItems: NavItem[] }) {
  const { pathname } = useLocation();

  if (!pathname.startsWith("/dashboard")) return null;

  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.map((segment, i) => {
    const href = "/" + segments.slice(0, i + 1).join("/");

    return { href, label: labelFor(href, segment, navItems) };
  });

  // Just "Dashboard" on its own says nothing - only show a trail.
  if (crumbs.length < 2) return null;

  return (
    <nav aria-label="Breadcrumb" className="mb-3 print:hidden">
      <ol className="flex flex-wrap items-center gap-1 text-[12.5px] text-text-muted">
        {crumbs.map((crumb, i) => {
          const isLast = i === crumbs.length - 1;

          return (
            <li key={crumb.href} className="flex items-center gap-1">
              {i > 0 && (
                <IoChevronForwardOutline
                  aria-hidden
                  className="w-3 h-3 opacity-50"
                />
              )}
              {isLast ? (
                <span aria-current="page" className="font-medium text-text-main">
                  {crumb.label}
                </span>
              ) : (
                <Link
                  className="hover:text-primary transition-colors no-underline"
                  to={crumb.href}
                >
                  {crumb.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function findNavTitle(href: string, items: NavItem[]): string | null {
  for (const item of items) {
    if (item.href === href) return item.title;
    const nested = findNavTitle(href, item.children);

    if (nested) return nested;
  }

  return null;
}

function labelFor(href: string, segment: string, navItems: NavItem[]): string {
  if (href === "/dashboard") return "Dashboard";

  const fromNav = findNavTitle(href, navItems);

  if (fromNav) return fromNav;

  // Firestore auto-ids are 20 opaque characters from a hyphen-free
  // alphabet (letters+digits only) — but every real multi-word route
  // segment in this app (pathology-billing, appointments-billing,
  // purchase-detail, …) is hyphen-separated, so a route segment with no
  // nav entry of its own (reached only by navigating from a parent page,
  // never a sidebar link) was being misread as an id too — "Dashboard >
  // Details > Details" instead of "Dashboard > Pathology Billing >
  // Details" on an invoice page. Requiring NO hyphen/underscore
  // distinguishes an actual id from a readable, un-navved route word.
  if (segment.length >= 15 && /^[A-Za-z0-9]+$/.test(segment)) {
    return "Details";
  }

  return segment
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

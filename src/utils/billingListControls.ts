import { parseLocalDate } from "./localDate";

/**
 * Shared date-range quick-filter predicate for the 3 billing list pages
 * (appointment/pathology/pharmacy) — kept in one place so "Today"/"This
 * Week"/"This Month" mean exactly the same date math everywhere.
 */
export type DateRangeFilter = "all" | "today" | "week" | "month";

export const DATE_RANGE_OPTIONS: { key: DateRangeFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "today", label: "Today" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
];

export function isWithinDateRange(
  date: Date | string,
  filter: DateRangeFilter,
): boolean {
  if (filter === "all") return true;

  const d = typeof date === "string" ? parseLocalDate(date) : date;
  const now = new Date();

  if (filter === "today") {
    return (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    );
  }

  if (filter === "week") {
    // Week starts Sunday, matching Date.getDay()'s 0-6 convention.
    const startOfWeek = new Date(now);

    startOfWeek.setDate(now.getDate() - now.getDay());
    startOfWeek.setHours(0, 0, 0, 0);

    // The upper bound must be END of today, not the current instant —
    // "today" and "month" below are both unbounded by time-of-day, and a
    // same-week record dated later today (a future-scheduled appointment
    // checked earlier in the day) was silently excluded by comparing
    // against `now` instead.
    const endOfToday = new Date(now);

    endOfToday.setHours(23, 59, 59, 999);

    return d >= startOfWeek && d <= endOfToday;
  }

  // month
  return (
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()
  );
}

/**
 * Does `date` fall on the single calendar day `isoDate` (a "YYYY-MM-DD"
 * string, e.g. from a `?date=` deep link)? Used instead of the coarse
 * today/week/month presets above when a caller wants one exact,
 * possibly-past day — e.g. the Daily Report's revenue cards linking into
 * a billing list for whatever date the report itself is showing, not
 * necessarily today.
 */
export function isOnExactDate(date: Date | string, isoDate: string): boolean {
  const d = typeof date === "string" ? parseLocalDate(date) : date;
  const target = parseLocalDate(isoDate);

  return (
    d.getFullYear() === target.getFullYear() &&
    d.getMonth() === target.getMonth() &&
    d.getDate() === target.getDate()
  );
}

export type SortDirection = "asc" | "desc";

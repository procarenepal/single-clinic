import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  calculatePatientAge,
  getPatientAgeDisplay,
  getPatientAgeInYears,
} from "../patientAge";

describe("calculatePatientAge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28)); // 2026-11-28, local midnight
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns an empty string when there is no date of birth", () => {
    expect(calculatePatientAge(null)).toBe("");
    expect(calculatePatientAge(undefined)).toBe("");
    expect(calculatePatientAge("")).toBe("");
  });

  it("returns an empty string for an unparseable date", () => {
    expect(calculatePatientAge("not-a-date")).toBe("");
  });

  it("computes whole years for an adult", () => {
    expect(calculatePatientAge("2001-11-27")).toBe("25 Years");
    expect(calculatePatientAge("2001-11-28")).toBe("25 Years"); // exact birthday today
  });

  it("computes months for a baby under a year old", () => {
    expect(calculatePatientAge("2026-05-28")).toBe("6 Months");
  });

  it("computes days for a newborn under a month old", () => {
    expect(calculatePatientAge("2026-11-20")).toBe("8 Days");
  });

  it("returns '0 Days' for a birth date of exactly today", () => {
    expect(calculatePatientAge("2026-11-28")).toBe("0 Days");
  });

  it("flags a future date of birth instead of producing a plausible-looking wrong age", () => {
    // Without a future-DOB guard, the borrow-correction in the year/month/
    // day math turns this into a believable "11 Months" — the exact bug
    // this guard exists to catch.
    expect(calculatePatientAge("2026-12-15")).toBe("Invalid DOB (future date)");
    expect(calculatePatientAge("2030-01-01")).toBe("Invalid DOB (future date)");
  });

  it("accepts a Date object the same as a date string", () => {
    expect(calculatePatientAge(new Date(2001, 10, 27))).toBe("25 Years");
  });
});

describe("getPatientAgeDisplay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("prefers a stored string age over deriving one from dob", () => {
    expect(
      getPatientAgeDisplay({ age: "6 Months", dob: "2001-11-27" }),
    ).toBe("6 Months");
  });

  it("formats a stored numeric age as whole years", () => {
    expect(getPatientAgeDisplay({ age: 30, dob: null })).toBe("30 Years");
  });

  it("falls back to deriving from dob when no usable stored age exists", () => {
    expect(getPatientAgeDisplay({ age: "", dob: "2001-11-27" })).toBe(
      "25 Years",
    );
    expect(getPatientAgeDisplay({ age: 0, dob: "2001-11-27" })).toBe(
      "25 Years",
    );
  });

  it("returns an empty string when there is neither a stored age nor a dob", () => {
    expect(getPatientAgeDisplay({})).toBe("");
  });
});

describe("getPatientAgeInYears", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns 0 for a baby under a year old, never the leading number of a Months/Days string", () => {
    // The bug this exists to fix: an Age Range filter used to parseInt
    // the DISPLAY string ("6 Months" -> 6), matching an 11-month-old
    // against a 5-15 "years" filter.
    expect(getPatientAgeInYears({ dob: "2026-05-28" })).toBe(0); // 6 months old
    expect(getPatientAgeInYears({ dob: "2026-11-20" })).toBe(0); // 8 days old
  });

  it("computes whole years for an adult, matching calculatePatientAge", () => {
    expect(getPatientAgeInYears({ dob: "2001-11-27" })).toBe(25);
    expect(getPatientAgeInYears({ dob: "2001-11-29" })).toBe(24); // birthday hasn't happened yet this year
  });

  it("prefers a stored numeric or string age over deriving from dob", () => {
    expect(getPatientAgeInYears({ age: 7, dob: "2026-05-28" })).toBe(7);
    expect(getPatientAgeInYears({ age: "7", dob: "2026-05-28" })).toBe(7);
  });

  it("returns 0 when there is neither a usable stored age nor a dob", () => {
    expect(getPatientAgeInYears({})).toBe(0);
  });
});

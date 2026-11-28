import { parseLocalDate } from "./localDate";

/**
 * Human-readable age from a date of birth — "X Years", "X Months", or
 * "X Days" for a baby under a year old.
 *
 * Previously duplicated near-identically across 4 files (patients.tsx,
 * PatientOverviewTab.tsx, and the patient detail page's own view/edit
 * screens), none of which guarded against a future date of birth. A
 * mistyped DOB (e.g. this year typed as the birth year by habit) made the
 * year/month/day deltas go negative, and the same borrow-correction that
 * turns a real "11 months until the next birthday" negative month into a
 * positive one did the identical thing here — producing a small,
 * plausible-looking POSITIVE age instead of being caught as bad data.
 */
export function calculatePatientAge(
  dob: Date | string | number | null | undefined,
): string {
  if (!dob) return "";

  const birth = parseLocalDate(dob as string | Date | number);

  if (isNaN(birth.getTime())) return "";

  const today = new Date();

  if (birth.getTime() > today.getTime()) return "Invalid DOB (future date)";

  let years = today.getFullYear() - birth.getFullYear();
  let months = today.getMonth() - birth.getMonth();
  let days = today.getDate() - birth.getDate();

  if (days < 0) {
    months--;
    const daysInPrevMonth = new Date(
      today.getFullYear(),
      today.getMonth(),
      0,
    ).getDate();

    days += daysInPrevMonth;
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

/**
 * The display age for a patient record: a pre-stored `age` field wins
 * (some patients were registered with only an approximate age, no DOB),
 * otherwise it's derived from `dob`, otherwise empty.
 */
export function getPatientAgeDisplay(patient: {
  age?: string | number;
  dob?: Date | string | number | null;
}): string {
  if (typeof patient.age === "string" && patient.age !== "") return patient.age;
  if (typeof patient.age === "number" && patient.age > 0) {
    return `${patient.age} Years`;
  }

  return patient.dob ? calculatePatientAge(patient.dob) : "";
}

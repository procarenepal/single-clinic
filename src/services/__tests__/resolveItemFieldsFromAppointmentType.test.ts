/**
 * Regression test: resolveItemFieldsFromAppointmentType used to read
 * appointmentType.price unconditionally, ignoring pricedBy: "doctor" (a
 * type billed at the performing doctor's own consultation charge instead
 * of a catalogue number) — the exact defect billing-counter.tsx's own
 * resolveServiceFields was fixed for via resolveTypePrice, never ported
 * here even though three screens (Create Invoice, Edit Invoice, Patient
 * Billing Tab) call this function for the same purpose.
 */
import { describe, it, expect, vi } from "vitest";

import { appointmentBillingService } from "../appointmentBillingService";
import type { AppointmentType } from "@/types/models";

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual<typeof import("firebase/firestore")>(
    "firebase/firestore",
  );

  return { ...actual, collection: vi.fn(), doc: vi.fn() };
});
vi.mock("@/config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));
vi.mock("../config/firebase", () => ({ db: {}, auth: { currentUser: null } }));

const CATALOGUE_TYPE: AppointmentType = {
  id: "type1",
  name: "Doctor Consultation",
  price: 0,
  pricedBy: "doctor",
  calculateCommission: true,
  isActive: true,
  clinicId: "clinic_1",
} as unknown as AppointmentType;

describe("resolveItemFieldsFromAppointmentType", () => {
  it("pricedBy:'catalogue' (the default) still just uses the catalogue price — unaffected", () => {
    const type: AppointmentType = {
      ...CATALOGUE_TYPE,
      pricedBy: "catalogue",
      price: 700,
    };
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      type,
      { kind: "doctor", consultationCharge: 9999, defaultCommission: 10 },
    );

    expect(result.price).toBe(700);
    expect(result.priceWarning ?? null).toBeNull();
  });

  it("pricedBy:'doctor' with a doctor clinician uses the doctor's consultation charge, not the catalogue price", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      CATALOGUE_TYPE,
      { kind: "doctor", consultationCharge: 800, defaultCommission: 10 },
    );

    expect(result.price).toBe(800);
    expect(result.priceWarning ?? null).toBeNull();
  });

  it("pricedBy:'doctor' with no clinician falls back to the catalogue price AND surfaces a warning", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      { ...CATALOGUE_TYPE, price: 0 },
      null,
    );

    expect(result.price).toBe(0);
    expect(result.priceWarning).toBeTruthy();
  });

  it("pricedBy:'doctor' with a doctor clinician who has no consultation charge set falls back to the catalogue price AND surfaces a warning", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      { ...CATALOGUE_TYPE, price: 700 },
      { kind: "doctor", consultationCharge: undefined, defaultCommission: 10 },
    );

    expect(result.price).toBe(700);
    expect(result.priceWarning).toBeTruthy();
  });

  it("pricedBy:'doctor' with an expert (not a doctor) clinician falls back to the catalogue price AND surfaces a warning", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      { ...CATALOGUE_TYPE, price: 700 },
      { kind: "expert", consultationCharge: 800, defaultCommission: 10 },
    );

    expect(result.price).toBe(700);
    expect(result.priceWarning).toBeTruthy();
  });

  it("commission precedence is unchanged: the type's own rate wins over the clinician's default", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      { ...CATALOGUE_TYPE, defaultCommission: 12 },
      { kind: "doctor", consultationCharge: 800, defaultCommission: 10 },
    );

    expect(result.commission).toBe(12);
  });

  it("commission precedence is unchanged: falls back to the clinician's default when the type names none", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      CATALOGUE_TYPE,
      { kind: "doctor", consultationCharge: 800, defaultCommission: 10 },
    );

    expect(result.commission).toBe(10);
  });

  it("calculateCommission:false on the type forces 0% regardless of any default", () => {
    const result = appointmentBillingService.resolveItemFieldsFromAppointmentType(
      { ...CATALOGUE_TYPE, calculateCommission: false },
      { kind: "doctor", consultationCharge: 800, defaultCommission: 10 },
    );

    expect(result.commission).toBe(0);
    expect(result.calculateCommission).toBe(false);
  });
});

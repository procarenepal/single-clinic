import { describe, it, expect, vi, beforeEach } from "vitest";

import { appointmentTypeService } from "../appointmentTypeService";

// deleteAppointmentType used to be an unconditional deleteDoc with no
// check for existing references — see the 2026-10-28 audit finding this
// fixes: appointments store only appointmentTypeId, and both the
// appointment detail page and Daily Report look the type up live, so a
// hard delete silently broke their display for any appointment still
// scheduled against it.
const getDocsMock = vi.fn();
const deleteDocMock = vi.fn();

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual("firebase/firestore");

  return {
    ...actual,
    collection: vi.fn(() => ({})),
    doc: vi.fn(() => ({})),
    query: vi.fn(),
    where: vi.fn(),
    limit: vi.fn(),
    getDocs: (...args: any[]) => getDocsMock(...args),
    deleteDoc: (...args: any[]) => deleteDocMock(...args),
  };
});

vi.mock("@/config/firebase", () => ({ db: {} }));
vi.mock("./currentClinic", () => ({ resolveClinicId: (id: string) => id }));
vi.mock("@/services/cacheService", () => ({
  cacheService: { invalidateClinicAppointmentTypes: vi.fn() },
}));

describe("appointmentTypeService.deleteAppointmentType", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses to delete a type that one or more appointments still reference", async () => {
    getDocsMock.mockResolvedValueOnce({ empty: false, docs: [{ id: "appt1" }] });

    await expect(
      appointmentTypeService.deleteAppointmentType("type1"),
    ).rejects.toThrow(/still used by one or more appointments/);

    expect(deleteDocMock).not.toHaveBeenCalled();
  });

  it("deletes cleanly when no appointment references the type", async () => {
    getDocsMock.mockResolvedValueOnce({ empty: true, docs: [] });

    await appointmentTypeService.deleteAppointmentType("type1");

    expect(deleteDocMock).toHaveBeenCalledTimes(1);
  });
});

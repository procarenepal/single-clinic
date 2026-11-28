import { describe, it, expect, vi, beforeEach } from "vitest";

import { patientService } from "../patientService";

// createPatient/updatePatient claim patientMobileKeys/regNumberKeys inside a
// transaction so two concurrent writes can never both succeed with the same
// mobile number or registration number — see the 2026-10-28 audit findings
// this fixes (patientService.ts: getNextRegistrationNumber is a plain
// read-max-then-increment with no uniqueness backstop at write time, and
// updatePatient never touched patientMobileKeys at all on a mobile change).
const getDocMock = vi.fn();
const setDocMock = vi.fn();
const updateDocMock = vi.fn();
const deleteDocMock = vi.fn();
const addDocMock = vi.fn().mockResolvedValue({ id: "new_patient_id" });

const runTransactionMock = vi.fn(async (_db: any, updateFn: any) => {
  const transaction = {
    get: (...args: any[]) => getDocMock(...args),
    set: (...args: any[]) => setDocMock(...args),
    update: (...args: any[]) => updateDocMock(...args),
    delete: (...args: any[]) => deleteDocMock(...args),
  };

  return updateFn(transaction);
});

vi.mock("firebase/firestore", async () => {
  const actual = await vi.importActual("firebase/firestore");

  return {
    ...actual,
    collection: vi.fn(() => ({})),
    doc: vi.fn((_db: any, collectionName: string, id?: string) => ({
      id: id || "patient_generated_id",
      __collection: collectionName,
    })),
    addDoc: (...args: any[]) => addDocMock(...args),
    updateDoc: (...args: any[]) => updateDocMock(...args),
    getDoc: (...args: any[]) => getDocMock(...args),
    getDocs: vi.fn().mockResolvedValue({ empty: true, docs: [], forEach: () => {} }),
    query: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    startAfter: vi.fn(),
    getCountFromServer: vi.fn(),
    deleteDoc: (...args: any[]) => deleteDocMock(...args),
    runTransaction: (db: any, fn: any) => runTransactionMock(db, fn),
    serverTimestamp: () => ({ __serverTimestamp: true }),
  };
});

vi.mock("@/config/firebase", () => ({ db: {} }));
vi.mock("../config/firebase", () => ({ db: {} }));
vi.mock("@/services/cacheService", () => ({
  cacheService: {
    invalidateClinicPatients: vi.fn(),
    invalidateDoctorPatients: vi.fn(),
  },
}));
vi.mock("@/services/sendMessageService", () => ({
  sendWelcomeSMS: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/patientAccess", () => ({ getPatientScope: vi.fn() }));
vi.mock("./currentClinic", () => ({ resolveClinicId: (id: string) => id }));
vi.mock("@/utils/patientOutstanding", () => ({
  getPatientOutstandingSummary: vi.fn().mockResolvedValue({ total: 0 }),
}));
vi.mock("./followupService", () => ({
  followupService: {
    getPatientFollowups: vi.fn().mockResolvedValue([]),
    deleteFollowup: vi.fn(),
  },
}));

function docSnap(exists: boolean, data?: Record<string, any>) {
  return { exists: () => exists, data: () => data, id: "existing_patient_id" };
}

describe("patientService.createPatient — registration-number uniqueness", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects when the regNumber was just claimed by a concurrent registration", async () => {
    // keyRef get (mobile, not provided here) is skipped; regKeyRef get
    // returns an already-existing claim.
    getDocMock.mockResolvedValueOnce(docSnap(true, { patientId: "someone_else" }));

    await expect(
      patientService.createPatient({
        name: "Walk-in",
        clinicId: "clinic1",
        regNumber: "1050",
      }),
    ).rejects.toThrow(/registration number was just used/i);

    expect(setDocMock).not.toHaveBeenCalled();
  });

  it("claims both the mobile and regNumber keys when neither is taken", async () => {
    getDocMock.mockResolvedValue(docSnap(false));

    await patientService.createPatient({
      name: "Walk-in",
      clinicId: "clinic1",
      mobile: "9801234567",
      regNumber: "1051",
    });

    // One set for the patient doc, one for the mobile key, one for the reg key.
    expect(setDocMock).toHaveBeenCalledTimes(3);
  });

  it("falls back to a plain addDoc when there is nothing to make unique (no mobile, no regNumber)", async () => {
    await patientService.createPatient({ name: "Walk-in", clinicId: "clinic1" });

    expect(addDocMock).toHaveBeenCalledTimes(1);
    expect(runTransactionMock).not.toHaveBeenCalled();
  });
});

describe("patientService.updatePatient — mobile-key ledger stays in sync", () => {
  beforeEach(() => vi.clearAllMocks());

  it("claims the new mobile key and releases the old one when mobile changes", async () => {
    // First getDoc call: this.getPatientById's own read of the existing patient.
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111", name: "A" }),
    );
    // Second getDoc call: the transaction's check of the NEW key — not taken.
    getDocMock.mockResolvedValueOnce(docSnap(false));

    await patientService.updatePatient("pat1", { mobile: "9802222222" });

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(setDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "patientMobileKeys" }),
      expect.objectContaining({ patientId: "pat1" }),
    );
    expect(deleteDocMock).toHaveBeenCalledTimes(1); // old key released
    expect(updateDocMock).toHaveBeenCalledTimes(1); // patient doc itself, via transaction.update
  });

  it("rejects when the new mobile number already belongs to a different patient", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111" }),
    );
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { patientId: "a_different_patient" }),
    );

    await expect(
      patientService.updatePatient("pat1", { mobile: "9803333333" }),
    ).rejects.toThrow(/already exists/i);
  });

  it("does not touch the mobile-key ledger (or use a transaction) when mobile is not part of the update", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111" }),
    );

    await patientService.updatePatient("pat1", { name: "New Name" });

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateDocMock).toHaveBeenCalledTimes(1);
  });

  it("is a no-op on the ledger when mobile is set to the same (normalized) number", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111" }),
    );

    await patientService.updatePatient("pat1", { mobile: "+9779801111111" });

    expect(runTransactionMock).not.toHaveBeenCalled();
  });
});

describe("patientService.updatePatient — regNumber-key ledger stays in sync", () => {
  beforeEach(() => vi.clearAllMocks());

  it("claims the new regNumber key and releases the old one when regNumber changes", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", regNumber: "1050", name: "A" }),
    );
    // The transaction's check of the NEW reg key — not taken.
    getDocMock.mockResolvedValueOnce(docSnap(false));

    await patientService.updatePatient("pat1", { regNumber: "1099" });

    expect(runTransactionMock).toHaveBeenCalledTimes(1);
    expect(setDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "regNumberKeys" }),
      expect.objectContaining({ patientId: "pat1", regNumber: "1099" }),
    );
    expect(deleteDocMock).toHaveBeenCalledTimes(1); // old reg key released
    expect(updateDocMock).toHaveBeenCalledTimes(1); // patient doc itself
  });

  it("rejects when the new regNumber already belongs to a different patient", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", regNumber: "1050" }),
    );
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { patientId: "a_different_patient" }),
    );

    await expect(
      patientService.updatePatient("pat1", { regNumber: "1099" }),
    ).rejects.toThrow(/already exists/i);
  });

  it("does not touch the regNumber-key ledger when regNumber is not part of the update", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", regNumber: "1050" }),
    );

    await patientService.updatePatient("pat1", { name: "New Name" });

    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(updateDocMock).toHaveBeenCalledTimes(1);
  });

  it("is a no-op on the ledger when regNumber is set to its own current value", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", regNumber: "1050" }),
    );

    await patientService.updatePatient("pat1", { regNumber: "1050" });

    expect(runTransactionMock).not.toHaveBeenCalled();
  });
});

describe("patientService.deletePatient — releases the mobile-number claim", () => {
  beforeEach(() => vi.clearAllMocks());

  it("deletes the patientMobileKeys doc after the patient is deleted", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, {
        clinicId: "clinic1",
        mobile: "9801111111",
        walletBalance: 0,
        name: "A",
      }),
    );

    await patientService.deletePatient("pat1");

    // One deleteDoc for the patient document, one for its mobile key.
    expect(deleteDocMock).toHaveBeenCalledTimes(2);
    expect(deleteDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "patientMobileKeys" }),
    );
  });

  it("also releases the regNumberKeys doc when the patient had a regNumber", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, {
        clinicId: "clinic1",
        mobile: "9801111111",
        regNumber: "1050",
        walletBalance: 0,
        name: "A",
      }),
    );

    await patientService.deletePatient("pat1");

    // One deleteDoc for the patient document, one for its mobile key, one for its reg key.
    expect(deleteDocMock).toHaveBeenCalledTimes(3);
    expect(deleteDocMock).toHaveBeenCalledWith(
      expect.objectContaining({ __collection: "regNumberKeys" }),
    );
  });

  it("still deletes the patient even if releasing the mobile key fails (best-effort)", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111", walletBalance: 0 }),
    );
    deleteDocMock.mockImplementationOnce(() => Promise.resolve()); // patient doc delete succeeds
    deleteDocMock.mockImplementationOnce(() => Promise.reject(new Error("permission denied")));

    await expect(patientService.deletePatient("pat1")).resolves.toBeUndefined();
  });

  it("refuses to delete a patient still holding wallet funds, and never touches the mobile key", async () => {
    getDocMock.mockResolvedValueOnce(
      docSnap(true, { clinicId: "clinic1", mobile: "9801111111", walletBalance: 500, name: "A" }),
    );

    await expect(patientService.deletePatient("pat1")).rejects.toThrow(/wallet/i);
    expect(deleteDocMock).not.toHaveBeenCalled();
  });
});

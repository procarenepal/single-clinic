import type { QueryDocumentSnapshot } from "firebase/firestore";

import {
  collection,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  query,
  where,
  addDoc,
  serverTimestamp,
  orderBy,
  limit,
  startAfter,
  getCountFromServer,
  deleteDoc,
  runTransaction,
} from "firebase/firestore";

import { db } from "../config/firebase";
import { Patient } from "../types/models";

import { cacheService } from "@/services/cacheService";
import { sendWelcomeSMS } from "@/services/sendMessageService";
import { getPatientScope } from "@/services/patientAccess";
import { resolveClinicId } from "./currentClinic";

const PATIENTS_COLLECTION = "patients";
/**
 * Uniqueness keys for patient mobile numbers, one document per
 * clinic+mobile. Firestore has no unique constraints, so uniqueness is
 * enforced by creating this key inside the same transaction as the patient:
 * the second of two concurrent registrations finds the key already taken
 * and fails instead of creating a duplicate record.
 *
 * This matters beyond tidiness — a duplicated patient splits their wallet,
 * so a deposit taken at check-in can land on one record while the invoice
 * is raised against the other, and paying from wallet then fails with
 * "Insufficient balance" while the collected cash sits on the twin.
 */
const PATIENT_MOBILE_KEYS_COLLECTION = "patientMobileKeys";

/**
 * Uniqueness keys for patient registration numbers, one document per
 * clinic+regNumber — the same pattern as PATIENT_MOBILE_KEYS_COLLECTION,
 * for the same reason. getNextRegistrationNumber() below is only ever a
 * best-guess read of the current max, computed once when a form opens and
 * potentially stale by the time it's actually saved (two receptionists
 * opening "New Patient" close together, or one leaving the form open for a
 * while) — this collection is what actually enforces uniqueness at write
 * time, claimed in the same transaction as the patient document.
 */
const REG_NUMBER_KEYS_COLLECTION = "regNumberKeys";

const mobileKeyId = (clinicId: string, mobile: string) =>
  `${clinicId}__${normalizeMobile(mobile)}`;

const regNumberKeyId = (clinicId: string, regNumber: string) =>
  `${clinicId}__${regNumber}`;

/**
 * Strips country code (+977 / 977) and non-digit chars so that
 * "9706127862", "+9779706127862", and "9779706127862" all compare equal.
 */
function normalizeMobile(mobile: string): string {
  // Remove everything except digits
  let digits = mobile.replace(/\D/g, "");

  // Nepal country code: strip leading "977" if 13 digits total
  if (digits.startsWith("977") && digits.length === 13) {
    digits = digits.slice(3);
  }

  return digits;
}

/**
 * Service for managing patient data in Firestore
 */
export const patientService = {
  /**
   * Generate the next registration number
   * @returns {Promise<string>} - Next registration number in sequence
   */
  async getNextRegistrationNumber(clinicId?: string): Promise<string> {
    try {
      const patientsRef = collection(db, PATIENTS_COLLECTION);
      const constraints: any[] = [];

      if (clinicId && clinicId !== "standalone") {
        constraints.push(where("clinicId", "==", clinicId));
      }

      // 1) Prefer numeric ordering when available
      try {
        const qNumeric = query(
          patientsRef,
          ...constraints,
          orderBy("regNumberNumeric", "desc"),
          limit(1),
        );
        const snapNumeric = await getDocs(qNumeric);

        if (!snapNumeric.empty) {
          const last = snapNumeric.docs[0].data() as any;
          const lastNum =
            typeof last.regNumberNumeric === "number"
              ? last.regNumberNumeric
              : parseInt(String(last.regNumber || ""), 10);
          const next = isNaN(lastNum) ? 1 : lastNum + 1;

          return String(next);
        }
      } catch (e) {
        // Fallback if index missing or field not present
      }

      // 2) Fallback: fetch recent patients for this clinic and compute max
      const qRecent = query(
        patientsRef,
        ...constraints,
        orderBy("createdAt", "desc"),
        limit(50),
      );
      const recentSnap = await getDocs(qRecent);

      if (recentSnap.empty) {
        return "1001"; // Default starting number for new clinics
      }

      let maxReg = 0;

      recentSnap.forEach((docSnap) => {
        const data = docSnap.data() as any;
        const regStr = String(data.regNumber ?? "").trim();
        const parsed = parseInt(regStr, 10);

        if (!isNaN(parsed) && parsed > maxReg) maxReg = parsed;
        if (
          typeof data.regNumberNumeric === "number" &&
          data.regNumberNumeric > maxReg
        )
          maxReg = data.regNumberNumeric;
      });

      return String((maxReg || 1000) + 1);
    } catch (error) {
      console.error("Error generating next registration number:", error);

      return String(Math.floor(Math.random() * 9000) + 1000); // Absolute fallback
    }
  },

  /**
   * Create a new patient
   * @param {Partial<Patient>} patientData - Data for the new patient
   * @returns {Promise<string>} - ID of the created patient
   */
  async createPatient(patientData: Partial<Patient>): Promise<string> {
    try {
      const patientsRef = collection(db, PATIENTS_COLLECTION);
      const regNumberNumeric = patientData.regNumber
        ? parseInt(String(patientData.regNumber), 10)
        : undefined;

      // Filter out any undefined values to prevent Firestore unsupported field value: undefined errors
      const cleanData = { ...patientData };

      Object.keys(cleanData).forEach((key) => {
        if (cleanData[key as keyof typeof cleanData] === undefined) {
          delete cleanData[key as keyof typeof cleanData];
        }
      });

      const payload = {
        ...cleanData,
        ...(regNumberNumeric && !isNaN(regNumberNumeric)
          ? { regNumberNumeric }
          : {}),
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      // Claim the mobile number and/or registration number and create the
      // patient in one transaction. The pre-submit "is this taken" checks
      // (checkMobileExists, and regNumber's own getNextRegistrationNumber)
      // are each a read followed much later by a write, so two staff
      // registering different walk-ins at once could both pass them and
      // both create a record with the same mobile or regNumber.
      const canEnforceUniqueMobile = Boolean(
        patientData.mobile && patientData.clinicId,
      );
      const canEnforceUniqueRegNumber = Boolean(
        patientData.regNumber && patientData.clinicId,
      );
      let docRef;

      if (canEnforceUniqueMobile || canEnforceUniqueRegNumber) {
        const patientRef = doc(patientsRef);
        const keyRef = canEnforceUniqueMobile
          ? doc(
            db,
            PATIENT_MOBILE_KEYS_COLLECTION,
            mobileKeyId(patientData.clinicId!, patientData.mobile!),
          )
          : null;
        const regKeyRef = canEnforceUniqueRegNumber
          ? doc(
            db,
            REG_NUMBER_KEYS_COLLECTION,
            regNumberKeyId(patientData.clinicId!, String(patientData.regNumber)),
          )
          : null;

        await runTransaction(db, async (transaction) => {
          if (keyRef) {
            const existingKey = await transaction.get(keyRef);

            if (existingKey.exists()) {
              throw new Error(
                "A patient with this mobile number already exists. Search for them instead of registering again.",
              );
            }
          }

          if (regKeyRef) {
            const existingRegKey = await transaction.get(regKeyRef);

            if (existingRegKey.exists()) {
              throw new Error(
                "REG_NUMBER_TAKEN: This registration number was just used by another registration. Please try saving again.",
              );
            }
          }

          transaction.set(patientRef, payload);
          if (keyRef) {
            transaction.set(keyRef, {
              patientId: patientRef.id,
              clinicId: patientData.clinicId,
              mobile: normalizeMobile(patientData.mobile!),
              createdAt: serverTimestamp(),
            });
          }
          if (regKeyRef) {
            transaction.set(regKeyRef, {
              patientId: patientRef.id,
              clinicId: patientData.clinicId,
              regNumber: String(patientData.regNumber),
              createdAt: serverTimestamp(),
            });
          }
        });

        docRef = patientRef;
      } else {
        // No mobile recorded (or no clinic scope) — nothing to make unique.
        docRef = await addDoc(patientsRef, payload);
      }

      // Invalidate cache to ensure new patient appears in search immediately
      if (patientData.clinicId) {
        cacheService.invalidateClinicPatients(patientData.clinicId);
        // Also invalidate doctor-specific cache if patient has a doctorId
        if (patientData.doctorId) {
          cacheService.invalidateDoctorPatients(
            patientData.clinicId,
            patientData.doctorId,
          );
        }
      }

      // Trigger Welcome SMS
      if (patientData.mobile && patientData.clinicId) {
        // Run in background without blocking the UI
        sendWelcomeSMS({
          id: docRef.id,
          name: patientData.name || "Patient",
          mobile: patientData.mobile,
          clinicId: patientData.clinicId,
          branchId: (patientData as any).branchId,
        }).catch((err) => console.error("Auto-welcome SMS failed:", err));
      }

      if (patientData.clinicId) {
        const { auditLogService } = await import("./auditLogService");

        auditLogService
          .logEvent("patient_created", patientData.clinicId, {
            patientId: docRef.id,
            patientName: patientData.name,
            regNumber: patientData.regNumber,
            mobile: patientData.mobile,
          })
          .catch((err) =>
            console.error("Failed to audit-log patient creation:", err),
          );
      }

      return docRef.id;
    } catch (error) {
      console.error("Error creating patient:", error);
      throw error;
    }
  },

  /**
   * Get a patient by ID
   * @param {string} id - Patient ID
   * @returns {Promise<Patient | null>} - Patient data or null if not found
   */
  async getPatientById(id: string): Promise<Patient | null> {
    try {
      const docRef = doc(db, PATIENTS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data() as any;
        // Convert Firebase Timestamp objects to JavaScript Date objects
        const createdAt = data.createdAt
          ? new Date(data.createdAt.seconds * 1000)
          : new Date(0);
        const updatedAt = data.updatedAt
          ? new Date(data.updatedAt.seconds * 1000)
          : new Date();
        const dob = data.dob ? new Date(data.dob.seconds * 1000) : undefined;
        const bsDate = data.bsDate
          ? new Date(data.bsDate.seconds * 1000)
          : undefined;

        return {
          id: docSnap.id,
          ...data,
          createdAt,
          updatedAt,
          dob,
          bsDate,
        } as Patient;
      }

      return null;
    } catch (error) {
      console.error("Error getting patient:", error);
      throw error;
    }
  },

  /**
   * Get all patients for a specific clinic.
   * Optionally scope by branch for branch-aware views.
   * @param {string} clinicId - ID of the clinic
   * @param {string} [branchId] - Optional branch ID to filter patients by
   * @returns {Promise<Patient[]>} - Array of patients for the clinic (ordered by registration number descending)
   */
  async getPatients(clinicId?: string): Promise<Patient[]> {
    try {
      // A doctor only ever gets their own patients (assigned or treated) —
      // never the clinic-wide list or its cache (see patientAccess).
      const scope = await getPatientScope();

      if (scope.restricted) {
        if (!scope.doctorId) return [];

        const assigned = await this.getPatientsByDoctor(
          scope.doctorId,
          clinicId,
        );
        // Plus the patients they have treated (an appointment or prescription)
        // who are assigned to another doctor
        const have = new Set(assigned.map((p) => p.id));
        const scopedClinicId = resolveClinicId(clinicId);
        const treated = (
          await Promise.all(
            [...scope.treatedPatientIds]
              .filter((id) => !have.has(id))
              .map((id) => this.getPatientById(id).catch(() => null)),
          )
        ).filter(
          (p): p is Patient =>
            !!p && (!scopedClinicId || p.clinicId === scopedClinicId),
        );

        return [...assigned, ...treated].sort((a, b) => {
          const aVal = (a as any).regNumberNumeric ?? 0;
          const bVal = (b as any).regNumberNumeric ?? 0;

          if (bVal !== aVal) return bVal - aVal;

          return (b.regNumber || "").localeCompare(a.regNumber || "");
        });
      }

      const cacheKey = clinicId || "standalone";
      const cached = cacheService.getClinicPatients(cacheKey);

      // An empty array is deliberately NOT treated as a cache hit — see
      // doctorService.getDoctors for the same fix and rationale.
      if (cached && (cached as Patient[]).length > 0) return cached as Patient[];

      const patientsRef = collection(db, PATIENTS_COLLECTION);
      const constraints: any[] = [];

      if (clinicId && clinicId !== "standalone") {
        constraints.push(where("clinicId", "==", clinicId));
      }
      const baseQ = query(patientsRef, ...constraints);

      // Fetch all patients for the clinic (or all if standalone)
      // We remove the database-level orderBy to avoid composite index requirements
      const querySnapshot = await getDocs(baseQ);
      const patients: Patient[] = [];

      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data() as any;
        const createdAt = data.createdAt
          ? new Date(data.createdAt.seconds * 1000)
          : new Date(0);
        const updatedAt = data.updatedAt
          ? new Date(data.updatedAt.seconds * 1000)
          : new Date();
        const dob = data.dob ? new Date(data.dob.seconds * 1000) : undefined;
        const bsDate = data.bsDate
          ? new Date(data.bsDate.seconds * 1000)
          : undefined;

        patients.push({
          id: docSnap.id,
          ...data,
          createdAt,
          updatedAt,
          dob,
          bsDate,
        } as Patient);
      });

      // Sort in-memory by regNumber (descending)
      patients.sort((a, b) => {
        const aVal = (a as any).regNumberNumeric ?? 0;
        const bVal = (b as any).regNumberNumeric ?? 0;

        if (bVal !== aVal) return bVal - aVal;

        return (b.regNumber || "").localeCompare(a.regNumber || "");
      });

      cacheService.setClinicPatients(cacheKey, patients);

      return patients;
    } catch (error) {
      console.error("Error getting patients:", error);
      throw error;
    }
  },

  /**
   * Alias for backward compatibility
   */
  async getPatientsByClinic(
    clinicId?: string,
  ): Promise<Patient[]> {
    return this.getPatients(clinicId);
  },

  /**
   * Update a patient's information
   * @param {string} id - Patient ID
   * @param {Partial<Patient>} updateData - Updated patient data
   * @returns {Promise<void>}
   */
  async updatePatient(
    id: string,
    updateData: Partial<Patient> | Record<string, any>,
  ): Promise<void> {
    try {
      // Get patient data before update to know clinicId and doctorId for cache invalidation
      const existingPatient = await this.getPatientById(id);
      const clinicId =
        existingPatient?.clinicId || (updateData as any).clinicId;
      const oldDoctorId = existingPatient?.doctorId;
      const newDoctorId = (updateData as any).doctorId;

      // Filter out undefined values as Firebase doesn't support them
      const cleanedUpdateData = Object.fromEntries(
        Object.entries(updateData).filter(([_, value]) => value !== undefined),
      );

      const docRef = doc(db, PATIENTS_COLLECTION, id);

      // createPatient() claims a patientMobileKeys doc so a second patient
      // can never register with an already-taken mobile — but this is the
      // only other place `mobile` ever changes, and it never touched that
      // ledger at all, so an edited mobile had zero uniqueness protection:
      // the old key stayed claimed forever (blocking reuse of a genuinely
      // freed number) and the new one was never claimed (so a different
      // new patient could freely register with the number this patient
      // just moved to). Keep both in sync, in the same transaction as the
      // patient write, whenever `mobile` is part of this update.
      const oldMobile = existingPatient?.mobile;
      const newMobile = (updateData as any).mobile as string | undefined;
      const mobileIsChanging =
        clinicId &&
        Object.prototype.hasOwnProperty.call(updateData, "mobile") &&
        normalizeMobile(newMobile || "") !== normalizeMobile(oldMobile || "");

      // Same gap, same fix, for regNumber: createPatient() claims a
      // regNumberKeys doc so two patients can never share one registration
      // number — but this was the only other place regNumber ever changed,
      // and it never touched that ledger either. An edited regNumber left
      // the old number permanently blocked from reuse AND left the new
      // number unprotected, so a different patient could register with the
      // number this one just moved to.
      const oldRegNumber = existingPatient?.regNumber;
      const newRegNumber = (updateData as any).regNumber as
        | string
        | undefined;
      const regNumberIsChanging =
        clinicId &&
        Object.prototype.hasOwnProperty.call(updateData, "regNumber") &&
        String(newRegNumber ?? "") !== String(oldRegNumber ?? "");

      if (mobileIsChanging || regNumberIsChanging) {
        const oldMobileKeyRef =
          mobileIsChanging && oldMobile
            ? doc(db, PATIENT_MOBILE_KEYS_COLLECTION, mobileKeyId(clinicId, oldMobile))
            : null;
        const newMobileKeyRef =
          mobileIsChanging && newMobile
            ? doc(db, PATIENT_MOBILE_KEYS_COLLECTION, mobileKeyId(clinicId, newMobile))
            : null;
        const oldRegKeyRef =
          regNumberIsChanging && oldRegNumber
            ? doc(db, REG_NUMBER_KEYS_COLLECTION, regNumberKeyId(clinicId, String(oldRegNumber)))
            : null;
        const newRegKeyRef =
          regNumberIsChanging && newRegNumber
            ? doc(db, REG_NUMBER_KEYS_COLLECTION, regNumberKeyId(clinicId, String(newRegNumber)))
            : null;

        await runTransaction(db, async (transaction) => {
          if (newMobileKeyRef) {
            const existingNewKey = await transaction.get(newMobileKeyRef);

            if (existingNewKey.exists() && existingNewKey.data().patientId !== id) {
              throw new Error(
                "A patient with this mobile number already exists. Search for them instead.",
              );
            }
          }

          if (newRegKeyRef) {
            const existingNewRegKey = await transaction.get(newRegKeyRef);

            if (
              existingNewRegKey.exists() &&
              existingNewRegKey.data().patientId !== id
            ) {
              throw new Error(
                "A patient with this registration number already exists. Choose a different one.",
              );
            }
          }

          transaction.update(docRef, {
            ...cleanedUpdateData,
            updatedAt: serverTimestamp(),
          });

          if (newMobileKeyRef) {
            transaction.set(newMobileKeyRef, {
              patientId: id,
              clinicId,
              mobile: normalizeMobile(newMobile!),
              createdAt: serverTimestamp(),
            });
          }
          if (oldMobileKeyRef) {
            transaction.delete(oldMobileKeyRef);
          }

          if (newRegKeyRef) {
            transaction.set(newRegKeyRef, {
              patientId: id,
              clinicId,
              regNumber: String(newRegNumber),
              createdAt: serverTimestamp(),
            });
          }
          if (oldRegKeyRef) {
            transaction.delete(oldRegKeyRef);
          }
        });
      } else {
        await updateDoc(docRef, {
          ...cleanedUpdateData,
          updatedAt: serverTimestamp(),
        });
      }

      // Invalidate cache to ensure updated patient appears correctly in search
      if (clinicId) {
        cacheService.invalidateClinicPatients(clinicId);
        // Invalidate old doctor cache if doctor changed
        if (oldDoctorId) {
          cacheService.invalidateDoctorPatients(clinicId, oldDoctorId);
        }
        // Invalidate new doctor cache if doctor changed
        if (newDoctorId && newDoctorId !== oldDoctorId) {
          cacheService.invalidateDoctorPatients(clinicId, newDoctorId);
        }
      }
    } catch (error) {
      console.error("Error updating patient:", error);
      throw error;
    }
  },

  /**
   * Delete a patient (hard delete - permanently removes the document)
   * @param {string} id - Patient ID to delete
   * @returns {Promise<void>}
   */
  async deletePatient(id: string): Promise<void> {
    try {
      // Get patient data before delete to know clinicId and doctorId for cache invalidation
      const existingPatient = await this.getPatientById(id);
      const clinicId = existingPatient?.clinicId;
      const doctorId = existingPatient?.doctorId;

      // A patient record is a hard delete, and two things hang off it that
      // are the clinic's money: a wallet balance (a liability the clinic
      // owes) and unpaid invoices (receivables the clinic is owed). Any
      // clinic member could delete either into thin air. Refuse, and say
      // exactly what has to be settled first — the Firestore rule enforces
      // the wallet half as a floor; this is the precise version.
      if (existingPatient) {
        // Half a paisa either side: increment() arithmetic can leave a
        // float residue like 4.5e-13 on a wallet that has in truth been
        // emptied, and that must not make a patient undeletable.
        const held = existingPatient.walletBalance || 0;

        if (held >= 0.005) {
          throw new Error(
            `Cannot delete ${existingPatient.name}: they hold NPR ${held.toLocaleString()} in their wallet. Refund it first.`,
          );
        }

        // What they owe, by the same definition every billing screen uses
        // (appointment + lab + pharmacy credit sales, net of returns and
        // payments). A lookup that fails must refuse, not pass: defaulting
        // to "nothing owed" is exactly the wrong answer when the question
        // could not be asked.
        const { getPatientOutstandingSummary } = await import(
          "@/utils/patientOutstanding"
        );
        let owed: number;

        try {
          owed = (
            await getPatientOutstandingSummary(id, resolveClinicId(clinicId))
          ).total;
        } catch (lookupError) {
          console.error(
            "Could not check outstanding dues before deleting patient:",
            lookupError,
          );
          throw new Error(
            `Cannot delete ${existingPatient.name} right now: their outstanding dues could not be verified. Try again.`,
          );
        }

        if (owed >= 0.005) {
          throw new Error(
            `Cannot delete ${existingPatient.name}: NPR ${owed.toLocaleString()} is still owed on their invoices. Settle or credit-note them first.`,
          );
        }
      }

      const docRef = doc(db, PATIENTS_COLLECTION, id);

      await deleteDoc(docRef); // Hard delete

      // A hard delete with no audit trail at all — the record itself is
      // gone, so this is the only place that can ever say who deleted
      // which patient, and when.
      if (clinicId) {
        const { auditLogService } = await import("./auditLogService");

        auditLogService
          .logEvent("patient_deleted", clinicId, {
            patientId: id,
            patientName: existingPatient?.name,
            regNumber: existingPatient?.regNumber,
            mobile: existingPatient?.mobile,
          })
          .catch((err) =>
            console.error("Failed to audit-log patient deletion:", err),
          );
      }

      // Free the mobile number for reuse — createPatient()/updatePatient()
      // claim a patientMobileKeys doc specifically so a number can be
      // reclaimed once genuinely freed (see that collection's own rule
      // comment), but nothing released it on delete until now. Without
      // this, deleting an erroneous duplicate registration (the one case
      // this function is designed to allow — no wallet funds, nothing
      // owed) permanently poisoned that mobile number clinic-wide: even
      // the correct re-registration of the same real person would fail.
      // Best-effort: a cleanup failure here must never undo the delete
      // that already succeeded above.
      if (existingPatient?.mobile && clinicId) {
        try {
          await deleteDoc(
            doc(
              db,
              PATIENT_MOBILE_KEYS_COLLECTION,
              mobileKeyId(clinicId, existingPatient.mobile),
            ),
          );
        } catch (keyError) {
          console.error(
            "Error releasing mobile-number key for deleted patient:",
            keyError,
          );
        }
      }

      // Same reasoning, same fix, for regNumber — deleting an erroneous
      // duplicate registration otherwise permanently blocked that
      // registration number from ever being reused, clinic-wide.
      if (existingPatient?.regNumber && clinicId) {
        try {
          await deleteDoc(
            doc(
              db,
              REG_NUMBER_KEYS_COLLECTION,
              regNumberKeyId(clinicId, String(existingPatient.regNumber)),
            ),
          );
        } catch (keyError) {
          console.error(
            "Error releasing registration-number key for deleted patient:",
            keyError,
          );
        }
      }

      // Best-effort cleanup of this patient's follow-up records — a hard
      // patient delete previously left patientFollowups permanently
      // orphaned (denormalized patientId with no reference-integrity
      // cleanup anywhere), where they'd sit forever as dead entries no
      // staff member could ever action. Non-blocking: a cleanup failure
      // here must never prevent the patient delete itself from succeeding.
      try {
        const { followupService } = await import("./followupService");
        const followups = await followupService.getPatientFollowups(id);

        await Promise.all(
          followups.map((f) => followupService.deleteFollowup(f.id)),
        );
      } catch (followupError) {
        console.error(
          "Error cleaning up follow-ups for deleted patient:",
          followupError,
        );
      }

      // Invalidate cache to ensure deleted patient is removed from search
      if (clinicId) {
        cacheService.invalidateClinicPatients(clinicId);
        if (doctorId) {
          cacheService.invalidateDoctorPatients(clinicId, doctorId);
        }
      }
    } catch (error) {
      console.error("Error deleting patient:", error);
      throw error;
    }
  },

  /**
   * Search patients by name, email, or phone for a specific clinic
   * @param {string} clinicId - ID of the clinic
   * @param {string} searchTerm - Search term
   * @returns {Promise<Patient[]>} - Array of matching patients
   */
  async searchPatients(
    clinicId: string,
    searchTerm: string,
  ): Promise<Patient[]> {
    try {
      // Bug fix: this used to call getPatients() with no argument at all,
      // so its internal clinicId scoping never applied and every search
      // leaked every clinic's patients (name/email/phone/reg number) into
      // results whenever a search term happened to match. Threading
      // clinicId through respects getPatients' own existing convention
      // (including its deliberate "default" = standalone/no-filter mode).
      const allPatients = await this.getPatients(clinicId);
      const lowerSearchTerm = searchTerm.toLowerCase();

      return allPatients.filter(
        (patient) =>
          patient.name.toLowerCase().includes(lowerSearchTerm) ||
          patient.email?.toLowerCase().includes(lowerSearchTerm) ||
          patient.mobile.includes(searchTerm) ||
          patient.phone?.includes(searchTerm) ||
          patient.regNumber.includes(searchTerm),
      );
    } catch (error) {
      console.error("Error searching patients:", error);
      throw error;
    }
  },

  /**
   * Get patients by doctor for a specific clinic.
   * Optionally scope by branch for branch-aware views.
   * @param {string} clinicId - ID of the clinic
   * @param {string} doctorId - ID of the doctor
   * @param {string} [branchId] - Optional branch ID to filter by
   * @returns {Promise<Patient[]>} - Array of patients assigned to the doctor
   */
  async getPatientsByDoctor(
    doctorId: string,
    clinicId?: string,
  ): Promise<Patient[]> {
    try {
      const patientsRef = collection(db, PATIENTS_COLLECTION);
      // Always clinic-scoped: Firestore rejects the read otherwise, and the
      // optional form meant a caller omitting clinicId silently got denied
      // rather than falling back (see currentClinic.ts).
      const constraints: any[] = [
        where("doctorId", "==", doctorId),
        where("clinicId", "==", resolveClinicId(clinicId)),
      ];
      const q = query(patientsRef, ...constraints);
      const querySnapshot = await getDocs(q);

      const patients: Patient[] = [];

      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const createdAt = data.createdAt
          ? new Date(data.createdAt.seconds * 1000)
          : new Date(0);
        const updatedAt = data.updatedAt
          ? new Date(data.updatedAt.seconds * 1000)
          : new Date();
        const dob = data.dob ? new Date(data.dob.seconds * 1000) : undefined;
        const bsDate = data.bsDate
          ? new Date(data.bsDate.seconds * 1000)
          : undefined;

        patients.push({
          id: docSnap.id,
          ...data,
          createdAt,
          updatedAt,
          dob,
          bsDate,
        } as Patient);
      });

      return patients;
    } catch (error) {
      console.error("Error getting patients by doctor:", error);
      throw error;
    }
  },

  /**
   * Get patients by expert for a specific clinic.
   * @param {string} expertId - ID of the expert
   * @param {string} [_clinicId] - Optional clinic ID
   * @returns {Promise<Patient[]>} - Array of patients assigned to the expert
   */
  async getPatientsByExpert(
    expertId: string,
    clinicId?: string,
  ): Promise<Patient[]> {
    try {
      const patientsRef = collection(db, PATIENTS_COLLECTION);
      const expertConstraints: any[] = [
        where("assignedExpertId", "==", expertId),
      ];
      const doctorConstraints: any[] = [where("doctorId", "==", expertId)];

      // Unconditional: Firestore authorises a list only when the query proves
      // its clinic scope, so omitting this filter when no clinicId was passed
      // returned nothing for every non-admin rather than "everything".
      const scopedClinicId = resolveClinicId(clinicId);

      expertConstraints.push(where("clinicId", "==", scopedClinicId));
      doctorConstraints.push(where("clinicId", "==", scopedClinicId));
      const q1 = query(patientsRef, ...expertConstraints);
      const q2 = query(patientsRef, ...doctorConstraints);

      const [snap1, snap2] = await Promise.all([getDocs(q1), getDocs(q2)]);

      const map = new Map<string, Patient>();

      const processSnap = (snap: any) => {
        snap.forEach((docSnap: any) => {
          const data = docSnap.data();
          const createdAt = data.createdAt
            ? new Date(data.createdAt.seconds * 1000)
            : new Date(0);
          const updatedAt = data.updatedAt
            ? new Date(data.updatedAt.seconds * 1000)
            : new Date();
          const dob = data.dob ? new Date(data.dob.seconds * 1000) : undefined;
          const bsDate = data.bsDate
            ? new Date(data.bsDate.seconds * 1000)
            : undefined;

          map.set(docSnap.id, {
            id: docSnap.id,
            ...data,
            createdAt,
            updatedAt,
            dob,
            bsDate,
          } as Patient);
        });
      };

      processSnap(snap1);
      processSnap(snap2);

      return Array.from(map.values()).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
    } catch (error) {
      console.error("Error getting patients by expert:", error);
      throw error;
    }
  },

  /**
   * Paginated patients for a clinic with optional filters.
   * Does not use cache; always fetches fresh from Firestore.
   * @param clinicId - ID of the clinic
   * @param options - pageSize, lastDoc (cursor), doctorId, searchPrefix, gender, isCritical
   * @returns { patients, lastDoc }
   */
  async getPatientsByClinicPaginated(
    _clinicId?: string,
    options: {
      pageSize: number;
      lastDoc?: QueryDocumentSnapshot | null;
      doctorId?: string;
      expertId?: string;
      searchPrefix?: string;
      gender?: string;
      isCritical?: boolean;
      branchId?: string;
    } = {} as any,
  ): Promise<{ patients: Patient[]; lastDoc: QueryDocumentSnapshot | null }> {
    const scope = await getPatientScope();

    // A doctor is always limited to their own patients, whatever was asked for.
    // (Assigned patients only — getPatients is what adds the ones they treated.)
    if (scope.restricted && !scope.doctorId) {
      return { patients: [], lastDoc: null };
    }

    const {
      pageSize,
      lastDoc,
      doctorId: requestedDoctorId,
      expertId: requestedExpertId,
      searchPrefix,
      gender,
      isCritical,
      branchId,
    } = options;
    const doctorId = scope.restricted ? scope.doctorId : requestedDoctorId;
    const expertId = scope.restricted ? undefined : requestedExpertId;
    const prefix = searchPrefix?.trim();
    const hasNameSearch = Boolean(prefix);

    if (import.meta.env.DEV) {
      console.log(
        "%c[PatientsSearch:service] getPatientsByClinicPaginated",
        "color: #0d9488",
        {
          clinicId: _clinicId,
          searchPrefix: searchPrefix ?? "(none)",
          prefix: prefix ?? "(none)",
          hasNameSearch,
          gender,
          isCritical,
          pageSize,
          hasCursor: !!lastDoc,
        },
      );
    }

    const patientsRef = collection(db, PATIENTS_COLLECTION);

    const baseConstraints: any[] = [];

    // Unconditional — see getPatientsByExpert: a query that cannot prove its
    // clinic scope is rejected outright for every non-admin role.
    baseConstraints.push(where("clinicId", "==", resolveClinicId(_clinicId)));
    if (branchId) baseConstraints.push(where("branchId", "==", branchId));
    if (doctorId) baseConstraints.push(where("doctorId", "==", doctorId));
    if (expertId)
      baseConstraints.push(where("assignedExpertId", "==", expertId));
    if (gender) baseConstraints.push(where("gender", "==", gender));
    if (isCritical === true)
      baseConstraints.push(where("isCritical", "==", true));
    if (isCritical === false)
      baseConstraints.push(where("isCritical", "==", false));

    let q: any;

    if (hasNameSearch) {
      baseConstraints.push(where("name", ">=", prefix));
      baseConstraints.push(where("name", "<=", prefix + "\uf8ff"));
      baseConstraints.push(orderBy("name"));
      q = query(patientsRef, ...baseConstraints);
    } else {
      try {
        baseConstraints.push(orderBy("regNumberNumeric", "desc"));
        const probeQ = query(patientsRef, ...baseConstraints, limit(1));
        const probeSnap = await getDocs(probeQ);

        if (probeSnap.empty) {
          throw new Error(
            "No numeric sequence field found, fallback to string",
          );
        }
        q = query(patientsRef, ...baseConstraints);
      } catch {
        baseConstraints.pop(); // remove regNumberNumeric orderBy
        try {
          baseConstraints.push(orderBy("regNumber", "desc"));
          const probeQ2 = query(patientsRef, ...baseConstraints, limit(1));

          await getDocs(probeQ2);
          q = query(patientsRef, ...baseConstraints);
        } catch {
          baseConstraints.pop(); // remove regNumber orderBy
          q = query(patientsRef, ...baseConstraints); // Ultimate fallback: no sorting
        }
      }
    }

    const paginatedQ = lastDoc
      ? query(q, startAfter(lastDoc), limit(pageSize))
      : query(q, limit(pageSize));
    const snapshot = await getDocs(paginatedQ);

    const patients: Patient[] = [];

    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as any;
      const createdAt = data.createdAt
        ? new Date(data.createdAt.seconds * 1000)
        : new Date(0);
      const updatedAt = data.updatedAt
        ? new Date(data.updatedAt.seconds * 1000)
        : new Date();
      const dob = data.dob ? new Date(data.dob.seconds * 1000) : undefined;
      const bsDate = data.bsDate
        ? new Date(data.bsDate.seconds * 1000)
        : undefined;

      patients.push({
        id: docSnap.id,
        ...data,
        createdAt,
        updatedAt,
        dob,
        bsDate,
      } as Patient);
    });

    const last =
      snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;

    if (import.meta.env.DEV) {
      console.log(
        "%c[PatientsSearch:service] getPatientsByClinicPaginated result",
        "color: #0d9488",
        {
          searchPrefix: searchPrefix ?? "(none)",
          returnedCount: patients.length,
        },
      );
    }

    return { patients, lastDoc: last };
  },

  /**
   * Get total count of patients for a clinic with the same filters as getPatientsByClinicPaginated.
   */
  async getPatientsCountByClinic(
    _clinicId?: string,
    options: {
      doctorId?: string;
      expertId?: string;
      searchPrefix?: string;
      gender?: string;
      isCritical?: boolean;
      branchId?: string;
    } = {} as any,
  ): Promise<number> {
    const scope = await getPatientScope();

    if (scope.restricted && !scope.doctorId) return 0;

    const {
      doctorId: requestedDoctorId,
      expertId: requestedExpertId,
      searchPrefix,
      gender,
      isCritical,
      branchId,
    } = options as {
      doctorId?: string;
      expertId?: string;
      searchPrefix?: string;
      gender?: string;
      isCritical?: boolean;
      branchId?: string;
    };
    // A doctor is always limited to their own patients, whatever was asked for
    const doctorId = scope.restricted ? scope.doctorId : requestedDoctorId;
    const expertId = scope.restricted ? undefined : requestedExpertId;
    const prefix = searchPrefix?.trim();
    const hasNameSearch = Boolean(prefix);

    if (
      typeof window !== "undefined" &&
      (window as any).__DEBUG_PATIENTS_SEARCH
    ) {
      console.log("[PatientsSearch:service] getPatientsCountByClinic", {
        searchPrefix: searchPrefix ?? "(none)",
        hasNameSearch,
      });
    }

    const patientsRef = collection(db, PATIENTS_COLLECTION);

    const baseConstraints: any[] = [];

    // Unconditional — see getPatientsByExpert: a query that cannot prove its
    // clinic scope is rejected outright for every non-admin role.
    baseConstraints.push(where("clinicId", "==", resolveClinicId(_clinicId)));
    if (branchId) baseConstraints.push(where("branchId", "==", branchId));
    if (doctorId) baseConstraints.push(where("doctorId", "==", doctorId));
    if (expertId)
      baseConstraints.push(where("assignedExpertId", "==", expertId));
    if (gender) baseConstraints.push(where("gender", "==", gender));
    if (isCritical === true)
      baseConstraints.push(where("isCritical", "==", true));
    if (isCritical === false)
      baseConstraints.push(where("isCritical", "==", false));

    let q: any;

    if (hasNameSearch) {
      baseConstraints.push(where("name", ">=", prefix));
      baseConstraints.push(where("name", "<=", prefix + "\uf8ff"));
      baseConstraints.push(orderBy("name"));
      q = query(patientsRef, ...baseConstraints);
    } else {
      try {
        baseConstraints.push(orderBy("regNumberNumeric", "desc"));
        q = query(patientsRef, ...baseConstraints);
        const countSnap = await getCountFromServer(q);
        const count = countSnap.data().count;

        if (count === 0) {
          throw new Error(
            "Numeric sequence count is 0, trying string fallback",
          );
        }

        return count;
      } catch {
        baseConstraints.pop();
        try {
          baseConstraints.push(orderBy("regNumber", "desc"));
          q = query(patientsRef, ...baseConstraints);
          const countSnap = await getCountFromServer(q);

          return countSnap.data().count;
        } catch {
          baseConstraints.pop();
          q = query(patientsRef, ...baseConstraints);
        }
      }
    }

    const countSnap = await getCountFromServer(q);
    const count = countSnap.data().count;

    if (import.meta.env.DEV) {
      console.log(
        "%c[PatientsSearch:service] getPatientsCountByClinic result",
        "color: #0d9488",
        {
          searchPrefix: searchPrefix ?? "(none)",
          count,
        },
      );
    }

    return count;
  },
  /**
   * Check if a mobile number already exists in a specific clinic.
   * Normalizes the number by stripping +977/977 prefix so that
   * "9706127862" and "+9779706127862" are treated as the same number.
   * @param {string} mobile - Mobile number to check
   * @param {string} clinicId - ID of the clinic to check within
   * @param {string} [excludeId] - Optional patient ID to exclude from check (for updates)
   * @returns {Promise<boolean>} - True if mobile exists
   */
  async checkMobileExists(
    mobile: string,
    clinicId: string,
    excludeId?: string,
  ): Promise<boolean> {
    if (!mobile || !clinicId) return false;
    try {
      const normalized = normalizeMobile(mobile);
      // Build variants to check: both the raw digits and the +977 version
      const variants = Array.from(
        new Set([
          normalized,
          "+977" + normalized,
          "977" + normalized,
          mobile.trim(),
        ]),
      );

      for (const variant of variants) {
        const q = query(
          collection(db, PATIENTS_COLLECTION),
          where("mobile", "==", variant),
          where("clinicId", "==", resolveClinicId(clinicId)),
        );
        const snap = await getDocs(q);

        if (!snap.empty) {
          if (excludeId) {
            if (snap.docs.some((d) => d.id !== excludeId)) return true;
          } else {
            return true;
          }
        }
      }

      return false;
    } catch (error) {
      console.error("Error checking mobile existence:", error);

      return false;
    }
  },

  /**
   * Check if an email already exists in a specific clinic
   * @param {string} email - Email address to check
   * @param {string} clinicId - ID of the clinic to check within
   * @param {string} [excludeId] - Optional patient ID to exclude from check (for updates)
   * @returns {Promise<boolean>} - True if email exists
   */
  async checkEmailExists(
    email: string,
    clinicId: string,
    excludeId?: string,
  ): Promise<boolean> {
    if (!email || !clinicId) return false;
    try {
      const q = query(
        collection(db, PATIENTS_COLLECTION),
        where("email", "==", email.trim().toLowerCase()),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );
      const snap = await getDocs(q);

      if (snap.empty) return false;
      if (excludeId) {
        return snap.docs.some((doc) => doc.id !== excludeId);
      }

      return true;
    } catch (error) {
      console.error("Error checking email existence:", error);

      return false;
    }
  },
};

// Helper: Evaluate whether cached patient list should be bypassed
// We bypass if we detect obviously wrong DOBs (e.g., set to "today") and missing ages
// which can happen if older code defaulted DOB to current date.
(patientService as any).shouldBypassPatientsCache = (
  patients: Patient[],
): boolean => {
  try {
    const now = new Date();
    const oneDayMs = 24 * 60 * 60 * 1000;

    for (const p of patients) {
      const hasBadDob =
        p.dob instanceof Date &&
        Math.abs(now.getTime() - p.dob.getTime()) < oneDayMs;
      const missingAge =
        !(typeof (p as any).age === "number" && (p as any).age > 0) &&
        typeof (p as any).age !== "string";

      if (hasBadDob && missingAge) return true;
    }

    return false;
  } catch {
    return false;
  }
};

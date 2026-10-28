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
} from "firebase/firestore";

import { db } from "../config/firebase";
import { Doctor } from "../types/models";

import { cacheService } from "@/services/cacheService";
import { resolveClinicId } from "./currentClinic";

const DOCTORS_COLLECTION = "doctors";

/**
 * Service for managing doctor data in Firestore
 */
export const doctorService = {
  // Deduplicate in-flight fetches per key
  __inflight: new Map<string, Promise<any[]>>(),
  /**
   * Create a new doctor
   * @param {Partial<Doctor>} doctorData - Data for the new doctor
   * @returns {Promise<string>} - ID of the created doctor
   */
  async createDoctor(doctorData: Partial<Doctor>): Promise<string> {
    try {
      // The Doctor interface marks name/speciality/nmcNumber required, but
      // Partial<Doctor> erases that at this boundary — nothing previously
      // stopped a caller (an admin-SDK seed/import script, a future call
      // site) from writing a record missing one. searchDoctors then calls
      // .toLowerCase() on each unconditionally, so one malformed record
      // breaks doctor search clinic-wide, not just for itself.
      for (const field of ["name", "speciality", "nmcNumber"] as const) {
        if (!doctorData[field] || !String(doctorData[field]).trim()) {
          throw new Error(`Cannot create doctor: "${field}" is required`);
        }
      }

      const doctorsRef = collection(db, DOCTORS_COLLECTION);
      const docRef = await addDoc(doctorsRef, {
        ...doctorData,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (doctorData.clinicId) {
        cacheService.invalidateClinicDoctors(doctorData.clinicId);
      }

      // The clinical-profile fields set here (commission rate, license
      // number) weren't in the audit trail at all before — only the login
      // side (userService.createUser's "user_created") was logged, so a
      // commission dispute had no record of what was actually configured.
      try {
        const { auditLogService } = await import("./auditLogService");

        await auditLogService.logEvent(
          "doctor_profile_created",
          doctorData.clinicId || "",
          {
            doctorId: docRef.id,
            name: doctorData.name,
            speciality: doctorData.speciality,
            nmcNumber: doctorData.nmcNumber,
            defaultCommission: doctorData.defaultCommission,
            consultationCharge: doctorData.consultationCharge,
            email: doctorData.email,
          },
          "success",
          undefined,
          {
            branchId: doctorData.branchId,
          },
        );
      } catch (logError) {
        console.error("Failed to log doctor profile creation event:", logError);
      }

      return docRef.id;
    } catch (error) {
      console.error("Error creating doctor:", error);
      throw error;
    }
  },

  /**
   * Get a doctor by ID
   * @param {string} id - Doctor ID
   * @returns {Promise<Doctor | null>} - Doctor data or null if not found
   */
  async getDoctorById(id: string): Promise<Doctor | null> {
    try {
      const docRef = doc(db, DOCTORS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();
        // Convert Firebase Timestamp objects to JavaScript Date objects
        const createdAt = data.createdAt
          ? new Date(data.createdAt.seconds * 1000)
          : new Date();
        const updatedAt = data.updatedAt
          ? new Date(data.updatedAt.seconds * 1000)
          : new Date();

        return {
          id: docSnap.id,
          ...data,
          createdAt,
          updatedAt,
        } as Doctor;
      }

      return null;
    } catch (error) {
      console.error("Error getting doctor:", error);
      throw error;
    }
  },

  /**
   * Update a doctor
   * @param {string} id - Doctor ID
   * @param {Partial<Doctor>} updateData - Fields to update
   * @returns {Promise<void>}
   */
  async updateDoctor(id: string, updateData: Partial<Doctor>): Promise<void> {
    try {
      const docRef = doc(db, DOCTORS_COLLECTION, id);
      const existingSnap = await getDoc(docRef);
      const existingData = existingSnap.exists() ? existingSnap.data() : null;
      const clinicId = updateData.clinicId || existingData?.clinicId;

      await updateDoc(docRef, {
        ...updateData,
        updatedAt: serverTimestamp(),
      });

      if (clinicId) {
        cacheService.invalidateClinicDoctors(clinicId);
      }

      try {
        const { auditLogService } = await import("./auditLogService");

        await auditLogService.logEvent(
          "doctor_profile_updated",
          clinicId || "",
          {
            doctorId: id,
            previousData: existingData
              ? {
                  name: existingData.name,
                  email: existingData.email,
                  speciality: existingData.speciality,
                  nmcNumber: existingData.nmcNumber,
                  defaultCommission: existingData.defaultCommission,
                  consultationCharge: existingData.consultationCharge,
                }
              : undefined,
            updatedData: updateData,
          },
          "success",
        );
      } catch (logError) {
        console.error("Failed to log doctor profile update event:", logError);
      }
    } catch (error) {
      console.error("Error updating doctor:", error);
      throw error;
    }
  },

  /**
   * Get all doctors for a clinic (excluding deleted doctors).
   * Optionally filter by branch for branch-aware views.
   * @param {string} clinicId - Clinic ID
   * @param {string} [branchId] - Optional branch ID to filter doctors by
   * @returns {Promise<Doctor[]>} - Array of doctors (excluding deleted)
   */
  async getDoctors(clinicId?: string): Promise<Doctor[]> {
    try {
      const scopedClinicId = resolveClinicId(clinicId);
      const cacheKey = scopedClinicId || "standalone";
      const cached = cacheService.getClinicDoctors(cacheKey);

      // An empty array is deliberately NOT treated as a cache hit — it's
      // still truthy, so a transient empty result would otherwise get
      // "locked in" for the full TTL even after the underlying data is
      // fixed (same bug class already fixed in rbacService.ts this session).
      if (cached && (cached as Doctor[]).length > 0) return cached as Doctor[];

      const doctorsRef = collection(db, DOCTORS_COLLECTION);

      // Always clinic-scoped. "default" was once treated as a sentinel meaning
      // "don't filter" — but it is this deployment's actual clinicId, so that
      // exclusion was a live cross-tenant leak. The remaining unfiltered
      // branch (no clinicId passed at all) was no better: Firestore authorises
      // a list only when the query proves its clinic scope, so for every
      // non-admin it returned nothing rather than everything. Falling back to
      // the signed-in user's clinic removes both failure modes at once.
      const q = query(
        doctorsRef,
        where("clinicId", "==", scopedClinicId),
      );

      const querySnapshot = await getDocs(q);

      const doctors = querySnapshot.docs
        .map((doc) => {
          const data = doc.data();
          const createdAt = data.createdAt
            ? new Date(data.createdAt.seconds * 1000)
            : new Date();
          const updatedAt = data.updatedAt
            ? new Date(data.updatedAt.seconds * 1000)
            : new Date();

          return {
            id: doc.id,
            ...data,
            createdAt,
            updatedAt,
          } as Doctor;
        })
        .filter((doctor) => !doctor.isDeleted);

      cacheService.setClinicDoctors(cacheKey, doctors);

      return doctors;
    } catch (error) {
      console.error("Error getting doctors:", error);
      throw error;
    }
  },

  /**
   * Alias for backward compatibility
   */
  async getDoctorsByClinic(
    clinicId?: string,
  ): Promise<Doctor[]> {
    return this.getDoctors(clinicId);
  },

  /**
   * Get a doctor by email within a clinic (more efficient than fetching all doctors)
   */
  async getDoctorByEmail(
    email: string,
    clinicId?: string,
  ): Promise<Doctor | null> {
    try {
      const doctorsRef = collection(db, DOCTORS_COLLECTION);
      const qy = query(
        doctorsRef,
        where("email", "==", email.toLowerCase()),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );
      const snap = await getDocs(qy);
      // getDoctors() below already filters isDeleted docs out — this exact
      // query doesn't, so a soft-deleted doctor's email (which otherwise
      // never appears in any doctor list) would still be found here and
      // reported as "in use", permanently blocking that email from ever
      // being registered again. Treat a deleted match the same as no
      // match, falling through to the case-insensitive search below.
      const liveMatch = snap.docs.find((d) => !d.data().isDeleted);

      if (!liveMatch) {
        // Emails are saved as typed, so one with a capital letter never matches
        // the lowercase query above — look again without regard to case.
        const wanted = email.trim().toLowerCase();
        const doctors = await this.getDoctors(clinicId);

        return (
          doctors.find((d) => d.email?.trim().toLowerCase() === wanted) ?? null
        );
      }
      const first = liveMatch;
      const data = first.data();
      const createdAt = data.createdAt
        ? new Date(data.createdAt.seconds * 1000)
        : new Date();
      const updatedAt = data.updatedAt
        ? new Date(data.updatedAt.seconds * 1000)
        : new Date();

      return { id: first.id, ...data, createdAt, updatedAt } as Doctor;
    } catch (error) {
      console.error("Error getting doctor by email:", error);

      return null;
    }
  },

  /**
   * Search doctors by name, speciality, or NMC number
   * @param {string} searchTerm - Search term
   * @param {string} [clinicId] - Optional Clinic ID for backward compatibility
   * @returns {Promise<Doctor[]>} - Array of matching doctors
   */
  async searchDoctors(
    searchTerm: string,
    clinicId?: string,
  ): Promise<Doctor[]> {
    try {
      const doctors = await this.getDoctors(clinicId);

      if (!searchTerm) {
        return doctors;
      }

      const term = searchTerm.toLowerCase();

      // (doctor.field || "") rather than a bare doctor.field.toLowerCase()
      // — createDoctor now validates these as required, but a record from
      // before that fix (or a direct Admin SDK write) missing one must
      // degrade gracefully here, not throw and break search clinic-wide.
      return doctors.filter(
        (doctor) =>
          (doctor.name || "").toLowerCase().includes(term) ||
          (doctor.speciality || "").toLowerCase().includes(term) ||
          (doctor.nmcNumber || "").toLowerCase().includes(term) ||
          (doctor.email && doctor.email.toLowerCase().includes(term)),
      );
    } catch (error) {
      console.error("Error searching doctors:", error);
      throw error;
    }
  },

  /**
   * Toggle doctor active status
   * @param {string} id - Doctor ID
   * @param {boolean} isActive - New active status
   * @returns {Promise<void>}
   */
  async toggleDoctorStatus(id: string, isActive: boolean): Promise<void> {
    try {
      const doctor = await this.getDoctorById(id);

      await this.updateDoctor(id, { isActive });

      // The reverse of userService's own sync (deactivating a login also
      // deactivates its matching clinical profile) — without this,
      // deactivating a doctor from the Doctors list left their login fully
      // functional, able to sign in and see their full dashboard as if
      // nothing had changed.
      if (doctor?.email) {
        try {
          const { userService } = await import("./userService");
          const loginUser = await userService.getUserByEmail(doctor.email);

          if (loginUser && loginUser.isActive !== isActive) {
            await userService.setUserActive(loginUser.id, isActive);
          }
        } catch (syncError) {
          console.error(
            `toggleDoctorStatus: failed to sync login status for ${doctor.email}`,
            syncError,
          );
        }
      }
    } catch (error) {
      console.error("Error toggling doctor status:", error);
      throw error;
    }
  },

  /**
   * Delete a doctor (soft delete - sets isDeleted to true)
   * Deleted doctors won't show in the list, but inactive doctors will still show
   * @param {string} id - Doctor ID
   * @returns {Promise<void>}
   */
  async deleteDoctor(id: string): Promise<void> {
    try {
      // Get doctor first to get clinicId for cache clearing
      const doctor = await this.getDoctorById(id);

      if (!doctor) {
        throw new Error("Doctor not found");
      }

      await this.updateDoctor(id, { isDeleted: true });

      // Clear cache to force refresh on next load
      if (doctor.clinicId) {
        const key = `clinic:${doctor.clinicId}`;

        this.__inflight.delete(key);
        // Clear from cache service by setting empty array (will be refreshed on next load)
        cacheService.setClinicDoctors(doctor.clinicId, []);
      }
    } catch (error) {
      console.error("Error deleting doctor:", error);
      throw error;
    }
  },
};

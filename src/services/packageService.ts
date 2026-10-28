import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  query,
  where,
  Timestamp,
} from "firebase/firestore";

import { db } from "../config/firebase";
import { TreatmentPackage } from "../types/models";
import { cacheService } from "@/services/cacheService";

const PACKAGES_COLLECTION = "treatmentPackages";
// Cache entity key (cacheService.getClinicList/setClinicList/
// invalidateClinicList) — the 2026-10-23 performance round cached every
// other clinic-wide catalogue of this exact shape (medicines, staff,
// pathology items) but missed this one, even though it's called on
// front-office-desk.tsx's main mount effect — the busiest page in the app.
const PACKAGES_CACHE_ENTITY = "treatment_packages";

function revivePackage(pkg: TreatmentPackage): TreatmentPackage {
  return {
    ...pkg,
    createdAt: new Date(pkg.createdAt),
    updatedAt: new Date(pkg.updatedAt),
  };
}

export const packageService = {
  /**
   * Get all active packages for a clinic
   */
  async getPackagesByClinic(
    clinicId: string,
  ): Promise<TreatmentPackage[]> {
    try {
      const cached = cacheService.getClinicList<TreatmentPackage>(
        PACKAGES_CACHE_ENTITY,
        clinicId,
        revivePackage,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // hrService.getStaffByClinic for the rationale.
      if (cached && cached.length > 0) return cached;

      const constraints = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(collection(db, PACKAGES_COLLECTION), ...constraints);
      const snapshot = await getDocs(q);
      const packages = snapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate() || new Date(),
          updatedAt: data.updatedAt?.toDate() || new Date(),
        } as TreatmentPackage;
      });

      cacheService.setClinicList(PACKAGES_CACHE_ENTITY, clinicId, packages);

      return packages;
    } catch (error) {
      console.error("Error fetching packages:", error);
      throw error;
    }
  },

  /**
   * Create a new package
   */
  async createPackage(
    pkgData: Omit<TreatmentPackage, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const now = new Date();
      const data = {
        ...pkgData,
        createdAt: Timestamp.fromDate(now),
        updatedAt: Timestamp.fromDate(now),
      };

      const docRef = await addDoc(collection(db, PACKAGES_COLLECTION), data);

      if (pkgData.clinicId) {
        cacheService.invalidateClinicList(
          PACKAGES_CACHE_ENTITY,
          pkgData.clinicId,
        );
      }

      return docRef.id;
    } catch (error) {
      console.error("Error creating package:", error);
      throw error;
    }
  },

  /**
   * Update an existing package
   */
  async updatePackage(
    id: string,
    updates: Partial<TreatmentPackage>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PACKAGES_COLLECTION, id);
      const data = {
        ...updates,
        updatedAt: Timestamp.now(),
      };

      // Remove id if present to avoid storing it in the document
      delete (data as any).id;

      await updateDoc(docRef, data);

      const clinicId = updates.clinicId || (await getDoc(docRef)).data()?.clinicId;

      if (clinicId) {
        cacheService.invalidateClinicList(PACKAGES_CACHE_ENTITY, clinicId);
      }
    } catch (error) {
      console.error("Error updating package:", error);
      throw error;
    }
  },

  /**
   * Delete a package (soft delete by setting isActive = false)
   */
  async deletePackage(id: string): Promise<void> {
    try {
      const docRef = doc(db, PACKAGES_COLLECTION, id);
      const clinicId = (await getDoc(docRef)).data()?.clinicId;

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: Timestamp.now(),
      });

      if (clinicId) {
        cacheService.invalidateClinicList(PACKAGES_CACHE_ENTITY, clinicId);
      }
    } catch (error) {
      console.error("Error deleting package:", error);
      throw error;
    }
  },
};

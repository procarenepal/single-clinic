import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  Timestamp,
  runTransaction,
} from "firebase/firestore";

import { db } from "../config/firebase";
import { Bed, BedCategory, BedAllotment } from "../types/models";
import { resolveClinicId } from "./currentClinic";

const BED_CATEGORIES_COLLECTION = "bedCategories";
const BEDS_COLLECTION = "beds";
const BED_ALLOTMENTS_COLLECTION = "bedAllotments";

// Helper to strip out undefined values before sending data to Firestore
function removeUndefinedFields<T extends Record<string, any>>(obj: T): T {
  const cleaned: Record<string, any> = {};

  Object.entries(obj).forEach(([key, value]) => {
    if (value !== undefined) {
      cleaned[key] = value;
    }
  });

  return cleaned as T;
}

/**
 * Service for managing bed data
 */
export const bedService = {
  // ============= BED CATEGORIES =============

  /**
   * Get all bed categories for a specific clinic
   */
  async getCategoriesByClinic(
    clinicId: string,
  ): Promise<BedCategory[]> {
    try {
      const categoriesRef = collection(db, BED_CATEGORIES_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(categoriesRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const categories: BedCategory[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedCategory;
      });

      // Sort by name in memory
      return categories.sort((a, b) =>
        (a.name || "").localeCompare(b.name || ""),
      );
    } catch (error) {
      console.error("Error getting bed categories by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a bed category by ID
   */
  async getCategoryById(id: string): Promise<BedCategory | null> {
    try {
      const categoryRef = doc(db, BED_CATEGORIES_COLLECTION, id);
      const categorySnap = await getDoc(categoryRef);

      if (categorySnap.exists()) {
        const data = categorySnap.data();

        return {
          id: categorySnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedCategory;
      }

      return null;
    } catch (error) {
      console.error("Error getting bed category by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new bed category
   */
  async createCategory(
    categoryData: Omit<BedCategory, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const categoriesRef = collection(db, BED_CATEGORIES_COLLECTION);
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...categoryData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(categoriesRef, data);

      console.log("Bed category created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating bed category:", error);
      throw error;
    }
  },

  /**
   * Update a bed category
   */
  async updateCategory(
    id: string,
    categoryData: Partial<Omit<BedCategory, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const categoryRef = doc(db, BED_CATEGORIES_COLLECTION, id);
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...categoryData,
        updatedAt: now,
      });

      await updateDoc(categoryRef, data);
      console.log("Bed category updated successfully");
    } catch (error) {
      console.error("Error updating bed category:", error);
      throw error;
    }
  },

  /**
   * Delete a bed category (soft delete)
   */
  async deleteCategory(id: string): Promise<void> {
    try {
      const categoryRef = doc(db, BED_CATEGORIES_COLLECTION, id);

      await updateDoc(categoryRef, {
        isActive: false,
        updatedAt: Timestamp.now(),
      });
      console.log("Bed category deleted successfully");
    } catch (error) {
      console.error("Error deleting bed category:", error);
      throw error;
    }
  },

  // ============= BEDS =============

  /**
   * Get all beds for a specific clinic
   */
  async getBedsByClinic(clinicId: string): Promise<Bed[]> {
    try {
      const bedsRef = collection(db, BEDS_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(bedsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const beds: Bed[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as Bed;
      });

      // Sort by bedNumber in memory
      return beds.sort((a, b) =>
        (a.bedNumber || "").localeCompare(b.bedNumber || ""),
      );
    } catch (error) {
      console.error("Error getting beds by clinic:", error);
      throw error;
    }
  },

  /**
   * Get available beds for a specific clinic
   */
  async getAvailableBedsByClinic(
    clinicId: string,
  ): Promise<Bed[]> {
    try {
      const bedsRef = collection(db, BEDS_COLLECTION);
      const constraints: any[] = [
        where("status", "==", "available"),
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(bedsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const beds: Bed[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as Bed;
      });

      // Sort by bedNumber in memory
      return beds.sort((a, b) =>
        (a.bedNumber || "").localeCompare(b.bedNumber || ""),
      );
    } catch (error) {
      console.error("Error getting available beds by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a bed by ID
   */
  async getBedById(id: string): Promise<Bed | null> {
    try {
      const bedRef = doc(db, BEDS_COLLECTION, id);
      const bedSnap = await getDoc(bedRef);

      if (bedSnap.exists()) {
        const data = bedSnap.data();

        return {
          id: bedSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as Bed;
      }

      return null;
    } catch (error) {
      console.error("Error getting bed by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new bed
   */
  async createBed(
    bedData: Omit<Bed, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const bedsRef = collection(db, BEDS_COLLECTION);
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...bedData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(bedsRef, data);

      console.log("Bed created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating bed:", error);
      throw error;
    }
  },

  /**
   * Update a bed
   */
  async updateBed(
    id: string,
    bedData: Partial<Omit<Bed, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const bedRef = doc(db, BEDS_COLLECTION, id);
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...bedData,
        updatedAt: now,
      });

      await updateDoc(bedRef, data);
      console.log("Bed updated successfully");
    } catch (error) {
      console.error("Error updating bed:", error);
      throw error;
    }
  },

  /**
   * Update bed status
   */
  async updateBedStatus(
    id: string,
    status: "available" | "occupied" | "maintenance",
  ): Promise<void> {
    try {
      const bedRef = doc(db, BEDS_COLLECTION, id);

      await updateDoc(bedRef, {
        status,
        updatedAt: Timestamp.now(),
      });
      console.log("Bed status updated successfully");
    } catch (error) {
      console.error("Error updating bed status:", error);
      throw error;
    }
  },

  /**
   * Delete a bed (soft delete)
   */
  async deleteBed(id: string): Promise<void> {
    try {
      const activeAllotmentsQuery = query(
        collection(db, BED_ALLOTMENTS_COLLECTION),
        where("bedId", "==", id),
        where("clinicId", "==", resolveClinicId()),
        where("status", "==", "active"),
      );
      const activeAllotmentsSnap = await getDocs(activeAllotmentsQuery);

      if (!activeAllotmentsSnap.empty) {
        throw new Error(
          "Cannot delete a bed with an active allotment — discharge the patient first.",
        );
      }

      const bedRef = doc(db, BEDS_COLLECTION, id);

      await updateDoc(bedRef, {
        isActive: false,
        updatedAt: Timestamp.now(),
      });
      console.log("Bed deleted successfully");
    } catch (error) {
      console.error("Error deleting bed:", error);
      throw error;
    }
  },

  // ============= BED ALLOTMENTS =============

  /**
   * Get all bed allotments for a specific clinic
   */
  async getAllotmentsByClinic(
    clinicId: string,
  ): Promise<BedAllotment[]> {
    try {
      const allotmentsRef = collection(db, BED_ALLOTMENTS_COLLECTION);
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(allotmentsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const allotments: BedAllotment[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          allotmentDate: data.allotmentDate?.toDate(),
          dischargeDate: data.dischargeDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedAllotment;
      });

      // Sort by createdAt desc in memory
      return allotments.sort((a, b) => {
        const dateA = a.createdAt
          ? a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : new Date(a.createdAt).getTime()
          : 0;
        const dateB = b.createdAt
          ? b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : new Date(b.createdAt).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting bed allotments by clinic:", error);
      throw error;
    }
  },

  /**
   * Get active bed allotments for a specific clinic
   */
  async getActiveAllotmentsByClinic(
    clinicId: string,
  ): Promise<BedAllotment[]> {
    try {
      const allotmentsRef = collection(db, BED_ALLOTMENTS_COLLECTION);
      const constraints: any[] = [
        where("status", "==", "active"),
        where("clinicId", "==", clinicId),
      ];

      const q = query(allotmentsRef, ...constraints);
      const querySnapshot = await getDocs(q);
      const allotments: BedAllotment[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          allotmentDate: data.allotmentDate?.toDate(),
          dischargeDate: data.dischargeDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedAllotment;
      });

      // Sort by createdAt desc in memory
      return allotments.sort((a, b) => {
        const dateA = a.createdAt
          ? a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : new Date(a.createdAt).getTime()
          : 0;
        const dateB = b.createdAt
          ? b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : new Date(b.createdAt).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting active bed allotments by clinic:", error);
      throw error;
    }
  },

  /**
   * Get bed allotments for a specific bed
   */
  async getAllotmentsByBed(bedId: string): Promise<BedAllotment[]> {
    try {
      const allotmentsRef = collection(db, BED_ALLOTMENTS_COLLECTION);
      // Clinic-scoped: the security rule authorises a list only when the
      // query itself proves it cannot return another clinic's rows, so a
      // query without this predicate was rejected for every non-admin.
      const q = query(
        allotmentsRef,
        where("bedId", "==", bedId),
        where("clinicId", "==", resolveClinicId()),
      );

      const querySnapshot = await getDocs(q);
      const allotments: BedAllotment[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          allotmentDate: data.allotmentDate?.toDate(),
          dischargeDate: data.dischargeDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedAllotment;
      });

      // Sort by createdAt desc in memory
      return allotments.sort((a, b) => {
        const dateA = a.createdAt
          ? a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : new Date(a.createdAt).getTime()
          : 0;
        const dateB = b.createdAt
          ? b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : new Date(b.createdAt).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting bed allotments by bed:", error);
      throw error;
    }
  },

  /**
   * Get bed allotments for a specific patient
   */
  async getAllotmentsByPatient(patientId: string): Promise<BedAllotment[]> {
    try {
      const allotmentsRef = collection(db, BED_ALLOTMENTS_COLLECTION);
      const q = query(
        allotmentsRef,
        where("patientId", "==", patientId),
        where("clinicId", "==", resolveClinicId()),
      );

      const querySnapshot = await getDocs(q);
      const allotments: BedAllotment[] = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          allotmentDate: data.allotmentDate?.toDate(),
          dischargeDate: data.dischargeDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedAllotment;
      });

      // Sort by createdAt desc in memory
      return allotments.sort((a, b) => {
        const dateA = a.createdAt
          ? a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : new Date(a.createdAt).getTime()
          : 0;
        const dateB = b.createdAt
          ? b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : new Date(b.createdAt).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting bed allotments by patient:", error);
      throw error;
    }
  },

  /**
   * Get a bed allotment by ID
   */
  async getAllotmentById(id: string): Promise<BedAllotment | null> {
    try {
      const allotmentRef = doc(db, BED_ALLOTMENTS_COLLECTION, id);
      const allotmentSnap = await getDoc(allotmentRef);

      if (allotmentSnap.exists()) {
        const data = allotmentSnap.data();

        return {
          id: allotmentSnap.id,
          ...data,
          allotmentDate: data.allotmentDate?.toDate(),
          dischargeDate: data.dischargeDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as BedAllotment;
      }

      return null;
    } catch (error) {
      console.error("Error getting bed allotment by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new bed allotment (also updates bed status to 'occupied')
   */
  async createAllotment(
    allotmentData: Omit<BedAllotment, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const bedRef = doc(db, BEDS_COLLECTION, allotmentData.bedId);
      const allotmentRef = doc(collection(db, BED_ALLOTMENTS_COLLECTION));
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...allotmentData,
        status: "active",
        createdAt: now,
        updatedAt: now,
        allotmentDate: Timestamp.fromDate(allotmentData.allotmentDate),
        dischargeDate: allotmentData.dischargeDate
          ? Timestamp.fromDate(allotmentData.dischargeDate)
          : undefined,
      });

      // Transaction closes the double-booking gap: previously the
      // allotment doc was written and the bed status updated as two
      // separate, non-atomic calls with no check the bed wasn't already
      // occupied — two concurrent allotment attempts for the same bed
      // could both succeed. Reading + checking + writing both docs inside
      // one transaction makes this atomic and rejects the second attempt.
      await runTransaction(db, async (transaction) => {
        const bedSnap = await transaction.get(bedRef);

        if (!bedSnap.exists()) {
          throw new Error("Bed not found");
        }
        if (bedSnap.data().status === "occupied") {
          throw new Error(
            "This bed is already occupied. Please choose a different bed.",
          );
        }

        transaction.set(allotmentRef, data);
        transaction.update(bedRef, {
          status: "occupied",
          updatedAt: now,
        });
      });

      console.log("Bed allotment created with ID:", allotmentRef.id);

      const { auditLogService } = await import("./auditLogService");

      auditLogService
        .logEvent("bed_allotment_created", allotmentData.clinicId, {
          allotmentId: allotmentRef.id,
          bedId: allotmentData.bedId,
          bedNumber: allotmentData.bedNumber,
          patientId: allotmentData.patientId,
          patientName: allotmentData.patientName,
        })
        .catch((err) =>
          console.error("Failed to audit-log bed allotment creation:", err),
        );

      return allotmentRef.id;
    } catch (error) {
      console.error("Error creating bed allotment:", error);
      throw error;
    }
  },

  /**
   * Update a bed allotment
   */
  async updateAllotment(
    id: string,
    allotmentData: Partial<
      Omit<BedAllotment, "id" | "createdAt" | "updatedAt">
    >,
  ): Promise<void> {
    try {
      const allotmentRef = doc(db, BED_ALLOTMENTS_COLLECTION, id);
      const now = Timestamp.now();

      const data: any = {
        ...allotmentData,
        updatedAt: now,
      };

      // Convert dates to Timestamps if present
      if (allotmentData.allotmentDate) {
        data.allotmentDate = Timestamp.fromDate(allotmentData.allotmentDate);
      }
      if (allotmentData.dischargeDate !== undefined) {
        data.dischargeDate = allotmentData.dischargeDate
          ? Timestamp.fromDate(allotmentData.dischargeDate)
          : null;
      }

      const cleanedData = removeUndefinedFields(data);

      await updateDoc(allotmentRef, cleanedData);
      console.log("Bed allotment updated successfully");
    } catch (error) {
      console.error("Error updating bed allotment:", error);
      throw error;
    }
  },

  /**
   * Update an allotment that may change which bed it occupies, or flip it
   * back to "active" (e.g. an admin clearing a discharge date to correct a
   * mistake) — both need to be synced with the `beds` collection
   * atomically, or a bed can end up double-booked (new bed never marked
   * occupied) or permanently stranded "occupied" with no active allotment
   * left pointing at it (old bed never freed). Does NOT handle the
   * active → discharged transition — that stays `dischargeAllotment`'s job.
   */
  async updateActiveAllotment(
    id: string,
    allotmentData: Partial<
      Omit<BedAllotment, "id" | "createdAt" | "updatedAt">
    >,
  ): Promise<void> {
    try {
      const allotmentRef = doc(db, BED_ALLOTMENTS_COLLECTION, id);
      const now = Timestamp.now();

      await runTransaction(db, async (transaction) => {
        const allotmentSnap = await transaction.get(allotmentRef);

        if (!allotmentSnap.exists()) {
          throw new Error("Bed allotment not found");
        }

        const current = allotmentSnap.data() as BedAllotment;
        const nextBedId = allotmentData.bedId ?? current.bedId;
        const nextStatus = allotmentData.status ?? current.status;
        const bedIsChanging = nextBedId !== current.bedId;
        const isReactivating =
          current.status !== "active" && nextStatus === "active";

        if (bedIsChanging || isReactivating) {
          const newBedRef = doc(db, BEDS_COLLECTION, nextBedId);
          const newBedSnap = await transaction.get(newBedRef);

          if (!newBedSnap.exists()) {
            throw new Error("Selected bed not found.");
          }
          if (newBedSnap.data().status === "occupied") {
            throw new Error(
              "Selected bed is already occupied. Please choose a different bed.",
            );
          }
        }

        // Free the old bed if this allotment was actively holding it and
        // it's either moving to a different bed or no longer active.
        if (
          current.status === "active" &&
          (bedIsChanging || nextStatus !== "active")
        ) {
          transaction.update(doc(db, BEDS_COLLECTION, current.bedId), {
            status: "available",
            updatedAt: now,
          });
        }

        // Occupy the (possibly new) bed if the allotment is active as of
        // this update and either the bed changed or it's being reactivated.
        if (nextStatus === "active" && (bedIsChanging || isReactivating)) {
          transaction.update(doc(db, BEDS_COLLECTION, nextBedId), {
            status: "occupied",
            updatedAt: now,
          });
        }

        const data: any = { ...allotmentData, updatedAt: now };

        if (allotmentData.allotmentDate) {
          data.allotmentDate = Timestamp.fromDate(allotmentData.allotmentDate);
        }
        if (allotmentData.dischargeDate !== undefined) {
          data.dischargeDate = allotmentData.dischargeDate
            ? Timestamp.fromDate(allotmentData.dischargeDate)
            : null;
        }

        transaction.update(allotmentRef, removeUndefinedFields(data));
      });

      console.log("Bed allotment updated successfully");
    } catch (error) {
      console.error("Error updating active bed allotment:", error);
      throw error;
    }
  },

  /**
   * Discharge a bed allotment (updates bed status to 'available')
   */
  async dischargeAllotment(id: string, dischargeDate: Date): Promise<void> {
    try {
      const allotmentRef = doc(db, BED_ALLOTMENTS_COLLECTION, id);
      const now = Timestamp.now();
      let dischargedAllotment: BedAllotment | null = null;

      // Transaction (mirroring the createAllotment fix): reads + guards +
      // writes both the allotment and its bed atomically, so a double
      // discharge (double-click, two tabs) can't decrement/free a bed twice
      // or re-fire discharge side effects, and a concurrent discharge can't
      // race with this one.
      await runTransaction(db, async (transaction) => {
        const allotmentSnap = await transaction.get(allotmentRef);

        if (!allotmentSnap.exists()) {
          throw new Error("Bed allotment not found");
        }

        const allotment = allotmentSnap.data() as BedAllotment;

        if (allotment.status !== "active") {
          throw new Error(
            `This allotment is already "${allotment.status}" — it cannot be discharged again.`,
          );
        }

        const bedRef = doc(db, BEDS_COLLECTION, allotment.bedId);

        transaction.update(allotmentRef, {
          status: "discharged",
          dischargeDate: Timestamp.fromDate(dischargeDate),
          updatedAt: now,
        });
        transaction.update(bedRef, {
          status: "available",
          updatedAt: now,
        });
        dischargedAllotment = allotment;
      });

      console.log("Bed allotment discharged successfully");

      if (dischargedAllotment) {
        const { auditLogService } = await import("./auditLogService");

        auditLogService
          .logEvent(
            "bed_allotment_discharged",
            dischargedAllotment.clinicId,
            {
              allotmentId: id,
              bedId: dischargedAllotment.bedId,
              bedNumber: dischargedAllotment.bedNumber,
              patientId: dischargedAllotment.patientId,
              patientName: dischargedAllotment.patientName,
            },
          )
          .catch((err) =>
            console.error(
              "Failed to audit-log bed allotment discharge:",
              err,
            ),
          );
      }
    } catch (error) {
      console.error("Error discharging bed allotment:", error);
      throw error;
    }
  },

  /**
   * Delete a bed allotment (updates bed status back to 'available')
   */
  async deleteAllotment(id: string): Promise<void> {
    try {
      const allotmentRef = doc(db, BED_ALLOTMENTS_COLLECTION, id);
      let deletedAllotment: BedAllotment | null = null;

      // Transaction, matching createAllotment/dischargeAllotment: deleting
      // the allotment and freeing the bed used to be two separate,
      // non-atomic writes — a failure between them (network drop, process
      // exit) left the bed permanently "occupied" with no active allotment
      // left to discharge, stranding it until someone manually patched the
      // bed's status.
      await runTransaction(db, async (transaction) => {
        const allotmentSnap = await transaction.get(allotmentRef);

        if (!allotmentSnap.exists()) {
          throw new Error("Bed allotment not found");
        }

        const allotment = allotmentSnap.data() as BedAllotment;

        transaction.delete(allotmentRef);

        if (allotment.status === "active") {
          const bedRef = doc(db, BEDS_COLLECTION, allotment.bedId);

          transaction.update(bedRef, {
            status: "available",
            updatedAt: Timestamp.now(),
          });
        }
        deletedAllotment = allotment;
      });

      console.log("Bed allotment deleted successfully");

      // A hard delete with no audit trail at all — the record itself is
      // gone, so this is the only place that can ever say who deleted
      // which allotment, and when.
      if (deletedAllotment) {
        const { auditLogService } = await import("./auditLogService");

        auditLogService
          .logEvent("bed_allotment_deleted", deletedAllotment.clinicId, {
            allotmentId: id,
            bedId: deletedAllotment.bedId,
            bedNumber: deletedAllotment.bedNumber,
            patientId: deletedAllotment.patientId,
            patientName: deletedAllotment.patientName,
            statusAtDeletion: deletedAllotment.status,
          })
          .catch((err) =>
            console.error("Failed to audit-log bed allotment deletion:", err),
          );
      }
    } catch (error) {
      console.error("Error deleting bed allotment:", error);
      throw error;
    }
  },
};

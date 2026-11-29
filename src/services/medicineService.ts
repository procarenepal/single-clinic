import {
  collection,
  doc,
  getDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  query,
  where,
  addDoc,
  serverTimestamp,
  runTransaction,
  writeBatch,
  QueryDocumentSnapshot,
} from "firebase/firestore";

import { db } from "../config/firebase";
import {
  Medicine,
  MedicineBrand,
  MedicineCategory,
  MedicineStock,
  StockTransaction,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
  SupplierPurchaseRecord,
} from "../types/models";
import { parseLocalDate } from "../utils/localDate";
import { cacheService } from "./cacheService";
import { resolveClinicId } from "./currentClinic";
import {
  sortLedgerEntriesChronologically,
  computeRunningBalances,
  sumSupplierBalance,
} from "./core/supplierLedgerCore";

const MEDICINES_COLLECTION = "medicines";
const MEDICINE_BRANDS_COLLECTION = "medicineBrands";
const MEDICINE_CATEGORIES_COLLECTION = "medicineCategories";
const MEDICINE_STOCK_COLLECTION = "medicineStock";
const STOCK_TRANSACTIONS_COLLECTION = "stockTransactions";

// Firestore document ids cannot contain "/"; a batch number otherwise is
// fine as-is.
const newBatchStockId = (medicineId: string, batchNumber: string) =>
  `${medicineId}_b_${batchNumber.replace(/\//g, "_")}`;
const SUPPLIERS_COLLECTION = "suppliers";
const PURCHASE_RECORDS_COLLECTION = "supplier_purchase_records";
const SUPPLIER_PAYMENTS_COLLECTION = "supplier_payments";
const SUPPLIER_LEDGER_ENTRIES_COLLECTION = "supplier_ledger_entries";

// ============= CATALOGUE LIST CACHE =============
// Brands, categories, suppliers and medicine definitions are catalogue data
// another user rarely changes under you, so each clinic list is cached via
// cacheService (default LIST_TTL) and invalidated by every write path below.
// Stock, stock transactions, purchase records, payments and ledger entries
// are transactional and deliberately stay live (getStockByMedicineIds keeps
// its own short-lived cache untouched).
const MEDICINE_BRANDS_ENTITY = "medicine_brands";
const MEDICINE_CATEGORIES_ENTITY = "medicine_categories";
const SUPPLIERS_ENTITY = "suppliers";

// isActive is part of a medicine list's identity — undefined / true / false
// are three different Firestore queries — so it is encoded in the entity key
// and every medicine write invalidates all three variants.
const medicinesEntity = (isActive?: boolean): string =>
  `medicines:${typeof isActive === "boolean" ? isActive : "all"}`;
const ALL_MEDICINES_ENTITIES = [
  medicinesEntity(undefined),
  medicinesEntity(true),
  medicinesEntity(false),
];

/**
 * cacheService persists lists to localStorage as JSON, so on a cold page load
 * a hit returns ISO strings where the getter produced Dates. Rebuild exactly
 * the fields the getter converts via .toDate() so a hit has the same shape as
 * a fresh fetch (fields the fetch left undefined stay undefined).
 */
const reviveDates = <T>(item: T, fields: (keyof T)[]): T => {
  const revived: any = { ...item };

  for (const field of fields) {
    revived[field] = revived[field] ? new Date(revived[field]) : undefined;
  }

  return revived as T;
};

const reviveBrand = (b: MedicineBrand): MedicineBrand =>
  reviveDates(b, ["createdAt", "updatedAt"]);
const reviveCategory = (c: MedicineCategory): MedicineCategory =>
  reviveDates(c, ["createdAt", "updatedAt"]);
const reviveSupplier = (s: Supplier): Supplier =>
  reviveDates(s, ["createdAt", "updatedAt"]);
const reviveMedicine = (m: Medicine): Medicine =>
  reviveDates(m, ["createdAt", "updatedAt", "expiryDate"]);

/**
 * Drop one cached catalogue list after a write. Update/delete paths only
 * receive a document id, so they fall back to the signed-in clinic — this is
 * a single-clinic deployment, so that is the clinic the record belongs to.
 */
const invalidateCatalogueList = (
  entity: string,
  clinicId?: string | null,
): void => {
  const resolved = resolveClinicId(clinicId);

  if (resolved) cacheService.invalidateClinicList(entity, resolved);
};

const invalidateMedicineLists = (clinicId?: string | null): void => {
  for (const entity of ALL_MEDICINES_ENTITIES) {
    invalidateCatalogueList(entity, clinicId);
  }
};

export const medicineService = {
  // ============= MEDICINE BRANDS =============
  async createMedicineBrand(
    brandData: Omit<MedicineBrand, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const brandsRef = collection(db, MEDICINE_BRANDS_COLLECTION);
      const docRef = await addDoc(brandsRef, {
        ...brandData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(MEDICINE_BRANDS_ENTITY, brandData.clinicId);

      return docRef.id;
    } catch (error) {
      console.error("Error creating medicine brand:", error);
      throw error;
    }
  },

  async getMedicineBrandsByClinic(
    clinicId: string,
  ): Promise<MedicineBrand[]> {
    try {
      const cached = cacheService.getClinicList<MedicineBrand>(
        MEDICINE_BRANDS_ENTITY,
        clinicId,
        reviveBrand,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the rationale (a transient
      // empty read must not be frozen for the TTL).
      if (cached && cached.length > 0) return cached;

      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, MEDICINE_BRANDS_COLLECTION),
        ...constraints,
      );
      const querySnapshot = await getDocs(q);

      const brands = querySnapshot.docs.map((doc) => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate(),
        updatedAt: doc.data().updatedAt?.toDate(),
      })) as MedicineBrand[];

      // Sort in memory by name
      const sortedBrands = brands.sort((a, b) => a.name.localeCompare(b.name));

      cacheService.setClinicList(MEDICINE_BRANDS_ENTITY, clinicId, sortedBrands);

      return sortedBrands;
    } catch (error) {
      console.error("Error fetching medicine brands:", error);
      throw error;
    }
  },

  async updateMedicineBrand(
    id: string,
    updateData: Partial<MedicineBrand>,
  ): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_BRANDS_COLLECTION, id);

      await updateDoc(docRef, {
        ...updateData,
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(MEDICINE_BRANDS_ENTITY, updateData.clinicId);
    } catch (error) {
      console.error("Error updating medicine brand:", error);
      throw error;
    }
  },

  async deleteMedicineBrand(id: string): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_BRANDS_COLLECTION, id);

      await deleteDoc(docRef);

      invalidateCatalogueList(MEDICINE_BRANDS_ENTITY);
    } catch (error) {
      console.error("Error deleting medicine brand:", error);
      throw error;
    }
  },

  // ============= MEDICINE CATEGORIES =============
  async createMedicineCategory(
    categoryData: Omit<MedicineCategory, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const categoriesRef = collection(db, MEDICINE_CATEGORIES_COLLECTION);
      const docRef = await addDoc(categoriesRef, {
        ...categoryData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(
        MEDICINE_CATEGORIES_ENTITY,
        categoryData.clinicId,
      );

      return docRef.id;
    } catch (error) {
      console.error("Error creating medicine category:", error);
      throw error;
    }
  },

  async getMedicineCategoriesByClinic(
    clinicId: string,
  ): Promise<MedicineCategory[]> {
    try {
      const cached = cacheService.getClinicList<MedicineCategory>(
        MEDICINE_CATEGORIES_ENTITY,
        clinicId,
        reviveCategory,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the rationale (a transient
      // empty read must not be frozen for the TTL).
      if (cached && cached.length > 0) return cached;

      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, MEDICINE_CATEGORIES_COLLECTION),
        ...constraints,
      );
      const querySnapshot = await getDocs(q);

      const categories = querySnapshot.docs.map((doc) => ({
        id: doc.id,
        ...doc.data(),
        createdAt: doc.data().createdAt?.toDate(),
        updatedAt: doc.data().updatedAt?.toDate(),
      })) as MedicineCategory[];

      // Sort in memory by name
      const sortedCategories = categories.sort((a, b) =>
        a.name.localeCompare(b.name),
      );

      cacheService.setClinicList(
        MEDICINE_CATEGORIES_ENTITY,
        clinicId,
        sortedCategories,
      );

      return sortedCategories;
    } catch (error) {
      console.error("Error fetching medicine categories:", error);
      throw error;
    }
  },

  async updateMedicineCategory(
    id: string,
    updateData: Partial<MedicineCategory>,
  ): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_CATEGORIES_COLLECTION, id);

      await updateDoc(docRef, {
        ...updateData,
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(MEDICINE_CATEGORIES_ENTITY, updateData.clinicId);
    } catch (error) {
      console.error("Error updating medicine category:", error);
      throw error;
    }
  },

  async deleteMedicineCategory(id: string): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_CATEGORIES_COLLECTION, id);

      await deleteDoc(docRef);

      invalidateCatalogueList(MEDICINE_CATEGORIES_ENTITY);
    } catch (error) {
      console.error("Error deleting medicine category:", error);
      throw error;
    }
  },

  // ============= MEDICINES =============
  async createMedicine(
    medicineData: Omit<Medicine, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const medicinesRef = collection(db, MEDICINES_COLLECTION);
      const docRef = await addDoc(medicinesRef, {
        ...this.stripUndefined(medicineData),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // Clear cached medicine lists on mutation (all isActive variants)
      invalidateMedicineLists(medicineData.clinicId);

      return docRef.id;
    } catch (error) {
      console.error("Error creating medicine:", error);
      throw error;
    }
  },

  async getMedicinesByClinic(
    clinicId?: string,
    isActive?: boolean,
  ): Promise<Medicine[]> {
    try {
      // Always clinic-scoped — an unscoped read on this collection is
      // rejected for every non-admin caller, so making the filter optional
      // meant "omit it and get permission-denied", never "get everything".
      const resolvedClinicId = resolveClinicId(clinicId);
      const entity = medicinesEntity(isActive);

      if (resolvedClinicId) {
        const cached = cacheService.getClinicList<Medicine>(
          entity,
          resolvedClinicId,
          reviveMedicine,
        );

        // An empty array is deliberately NOT treated as a cache hit — see
        // patientService.getPatientsByClinic for the rationale (a transient
        // empty read must not be frozen for the TTL).
        if (cached && cached.length > 0) return cached;
      }

      const constraints: any[] = [where("clinicId", "==", resolvedClinicId)];
      if (typeof isActive === "boolean") {
        constraints.push(where("isActive", "==", isActive));
      }

      const q = query(collection(db, MEDICINES_COLLECTION), ...constraints);

      const querySnapshot = await getDocs(q);
      const medicines = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          expiryDate: data.expiryDate?.toDate(),
        } as Medicine;
      });

      const sortedMedicines = medicines.sort((a, b) => a.name.localeCompare(b.name));

      if (resolvedClinicId) {
        cacheService.setClinicList(entity, resolvedClinicId, sortedMedicines);
      }

      return sortedMedicines;
    } catch (error) {
      console.error("Error fetching medicines:", error);
      throw error;
    }
  },

  async getMedicinesByClinicPaginated(
    clinicId?: string,
    options: {
      pageSize: number;
      lastDoc?: QueryDocumentSnapshot | null;
      searchPrefix?: string;
      branchId?: string;
    } = {} as any,
  ): Promise<{ medicines: Medicine[]; lastDoc: QueryDocumentSnapshot | null }> {
    try {
      const { pageSize, lastDoc, searchPrefix, branchId } = options;
      const baseConstraints: any[] = [];

      baseConstraints.push(where("clinicId", "==", resolveClinicId(clinicId)));

      if (branchId) {
        baseConstraints.push(where("branchId", "==", branchId));
      }

      // Fetch all to handle in-memory search and pagination without composite indices
      const q = query(collection(db, MEDICINES_COLLECTION), ...baseConstraints);

      const querySnapshot = await getDocs(q);
      let allMedicines = querySnapshot.docs.map((d) => {
        const data = d.data();

        return {
          id: d.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          expiryDate: data.expiryDate?.toDate(),
        } as Medicine;
      });

      // Handle search in memory
      if (searchPrefix != null && searchPrefix !== "") {
        const prefix = searchPrefix.toLowerCase().trim();

        allMedicines = allMedicines.filter((m) =>
          m.name.toLowerCase().startsWith(prefix),
        );
      }

      // Sort by name in memory
      allMedicines.sort((a, b) => (a.name || "").localeCompare(b.name || ""));

      // Handle pagination in memory
      let startIndex = 0;

      if (lastDoc) {
        startIndex = allMedicines.findIndex((m) => m.id === lastDoc.id) + 1;
      }

      const paginatedMedicines = allMedicines.slice(
        startIndex,
        startIndex + pageSize,
      );
      const last =
        paginatedMedicines.length === pageSize
          ? querySnapshot.docs.find(
            (d) =>
              d.id === paginatedMedicines[paginatedMedicines.length - 1].id,
          ) || null
          : null;

      return { medicines: paginatedMedicines, lastDoc: last as any };
    } catch (error) {
      console.error("Error fetching medicines (paginated):", error);
      throw error;
    }
  },

  async getMedicinesCountByClinic(
    clinicId?: string,
    searchPrefix?: string,
  ): Promise<number> {
    try {
      const baseConstraints: any[] = [];

      baseConstraints.push(where("clinicId", "==", resolveClinicId(clinicId)));

      const q = query(collection(db, MEDICINES_COLLECTION), ...baseConstraints);

      const querySnapshot = await getDocs(q);
      let count = querySnapshot.size;

      if (searchPrefix != null && searchPrefix !== "") {
        const prefix = searchPrefix.toLowerCase().trim();

        count = querySnapshot.docs.filter((doc) =>
          (doc.data().name || "").toLowerCase().startsWith(prefix),
        ).length;
      }

      return count;
    } catch (error) {
      console.error("Error fetching medicines count:", error);
      throw error;
    }
  },

  async getMedicineById(id: string): Promise<Medicine | null> {
    try {
      const docRef = doc(db, MEDICINES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
          expiryDate: data.expiryDate?.toDate(),
        } as Medicine;
      }

      return null;
    } catch (error) {
      console.error("Error fetching medicine:", error);
      throw error;
    }
  },

  async updateMedicine(
    id: string,
    updateData: Partial<Medicine>,
  ): Promise<void> {
    try {
      const docRef = doc(db, MEDICINES_COLLECTION, id);

      await updateDoc(docRef, {
        ...this.stripUndefined(updateData),
        updatedAt: serverTimestamp(),
      });

      // Clear cached medicine lists on mutation — createMedicine/deleteMedicine
      // already did this; updateMedicine was once missing it, so an edit
      // (e.g. toggling Apply VAT) saved correctly to Firestore but the next
      // getMedicinesByClinic() call kept serving the stale pre-edit cached
      // list, making the edit look like it "didn't stick" in the list and in
      // the Edit modal's own pre-fill.
      invalidateMedicineLists(updateData.clinicId);
    } catch (error) {
      console.error("Error updating medicine:", error);
      throw error;
    }
  },

  async deleteMedicine(id: string): Promise<void> {
    try {
      const docRef = doc(db, MEDICINES_COLLECTION, id);
      await deleteDoc(docRef);

      // Clear cached medicine lists on mutation (all isActive variants)
      invalidateMedicineLists();
    } catch (error) {
      console.error("Error deleting medicine:", error);
      throw error;
    }
  },

  async searchMedicines(
    clinicId: string,
    searchTerm: string,
    limit: number = 10,
  ): Promise<Medicine[]> {
    try {
      // For now, we'll get all medicines and filter client-side
      // In production, you might want to use Algolia or similar for better search
      const medicines = await this.getMedicinesByClinic(clinicId, true);
      const filteredMedicines = medicines
        .filter(
          (medicine) =>
            medicine.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            medicine.genericName
              ?.toLowerCase()
              .includes(searchTerm.toLowerCase()),
        )
        .slice(0, limit);

      return filteredMedicines;
    } catch (error) {
      console.error("Error searching medicines:", error);
      throw error;
    }
  },

  // ============= MEDICINE STOCK =============
  async createMedicineStock(
    stockData: Omit<MedicineStock, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const stockRef = collection(db, MEDICINE_STOCK_COLLECTION);
      const docRef = await addDoc(stockRef, {
        ...this.stripUndefined(stockData),
        schemeStock: stockData.schemeStock ?? 0, // Default to 0 if not provided
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return docRef.id;
    } catch (error) {
      console.error("Error creating medicine stock:", error);
      throw error;
    }
  },

  async getMedicineStock(
    medicineId: string,
    clinicId?: string,
  ): Promise<MedicineStock | null> {
    try {
      let q;

      // The unscoped branch could only ever fail: this collection's rule
      // matches resource.data.clinicId, so always scope the read.
      q = query(
        collection(db, MEDICINE_STOCK_COLLECTION),
        where("medicineId", "==", medicineId),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );
      const querySnapshot = await getDocs(q);

      if (querySnapshot.empty) return null;

      // Aggregate all active stock entries for this medicine
      const stocks: MedicineStock[] = querySnapshot.docs.map((d) => {
        const data = d.data() as any;

        return {
          id: d.id,
          ...data,
          currentStock: data.currentStock ?? 0,
          schemeStock: data.schemeStock ?? 0,
          expiryDate: data.expiryDate?.toDate
            ? data.expiryDate.toDate()
            : data.expiryDate
              ? parseLocalDate(data.expiryDate)
              : undefined,
          manufactureDate: data.manufactureDate?.toDate
            ? data.manufactureDate.toDate()
            : data.manufactureDate
              ? parseLocalDate(data.manufactureDate)
              : undefined,
          lastRestocked: data.lastRestocked?.toDate
            ? data.lastRestocked.toDate()
            : data.lastRestocked
              ? new Date(data.lastRestocked)
              : undefined,
          createdAt: data.createdAt?.toDate
            ? data.createdAt.toDate()
            : data.createdAt
              ? new Date(data.createdAt)
              : undefined,
          updatedAt: data.updatedAt?.toDate
            ? data.updatedAt.toDate()
            : data.updatedAt
              ? new Date(data.updatedAt)
              : undefined,
        } as MedicineStock;
      });

      // Sum up regular and scheme stocks
      const totalCurrentStock = stocks.reduce(
        (acc, curr) => acc + curr.currentStock,
        0,
      );
      const totalSchemeStock = stocks.reduce(
        (acc, curr) => acc + curr.schemeStock,
        0,
      );

      // Which batch's own fields (expiryDate, manufactureDate, id, ...)
      // represent "the" stock entry when a medicine has several — picking
      // stocks[0] relied on Firestore's query order, which has no
      // guaranteed stability without an explicit orderBy, so the same
      // medicine could show a different batch's expiry date from one
      // call to the next. Earliest-expiry-first is also the useful
      // choice for expiry alerting (FEFO), not just a deterministic one.
      const sortedByExpiry = [...stocks].sort((a, b) => {
        if (!a.expiryDate && !b.expiryDate) return 0;
        if (!a.expiryDate) return 1;
        if (!b.expiryDate) return -1;

        return a.expiryDate.getTime() - b.expiryDate.getTime();
      });
      const baseStock = sortedByExpiry[0];

      return {
        ...baseStock,
        currentStock: totalCurrentStock,
        schemeStock: totalSchemeStock,
      };
    } catch (error) {
      console.error("Error fetching medicine stock:", error);
      throw error;
    }
  },

  async getMedicineStocks(
    medicineId: string,
    clinicId?: string,
  ): Promise<MedicineStock[]> {
    try {
      let q;

      // The unscoped branch could only ever fail: this collection's rule
      // matches resource.data.clinicId, so always scope the read.
      q = query(
        collection(db, MEDICINE_STOCK_COLLECTION),
        where("medicineId", "==", medicineId),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );
      const querySnapshot = await getDocs(q);

      return querySnapshot.docs.map((d) => {
        const data = d.data() as any;

        return {
          id: d.id,
          ...data,
          expiryDate: data.expiryDate?.toDate
            ? data.expiryDate.toDate()
            : data.expiryDate
              ? parseLocalDate(data.expiryDate)
              : undefined,
          manufactureDate: data.manufactureDate?.toDate
            ? data.manufactureDate.toDate()
            : data.manufactureDate
              ? parseLocalDate(data.manufactureDate)
              : undefined,
          lastRestocked: data.lastRestocked?.toDate
            ? data.lastRestocked.toDate()
            : data.lastRestocked
              ? new Date(data.lastRestocked)
              : undefined,
          createdAt: data.createdAt?.toDate
            ? data.createdAt.toDate()
            : data.createdAt
              ? new Date(data.createdAt)
              : undefined,
          updatedAt: data.updatedAt?.toDate
            ? data.updatedAt.toDate()
            : data.updatedAt
              ? new Date(data.updatedAt)
              : undefined,
        } as MedicineStock;
      });
    } catch (error) {
      console.error("Error fetching medicine stocks:", error);
      throw error;
    }
  },

  async getMedicineStockByBatch(
    medicineId: string,
    batchNumber: string,
    clinicId: string,
  ): Promise<MedicineStock | null> {
    try {
      const q = query(
        collection(db, MEDICINE_STOCK_COLLECTION),
        where("medicineId", "==", medicineId),
        where("batchNumber", "==", batchNumber),
        where("clinicId", "==", clinicId),
      );
      const querySnapshot = await getDocs(q);

      if (querySnapshot.empty) return null;

      const docVal = querySnapshot.docs[0];
      const data = docVal.data();

      return {
        id: docVal.id,
        ...data,
        expiryDate: data.expiryDate?.toDate(),
        manufactureDate: data.manufactureDate?.toDate(),
        lastRestocked: data.lastRestocked?.toDate(),
        createdAt: data.createdAt?.toDate(),
        updatedAt: data.updatedAt?.toDate(),
      } as MedicineStock;
    } catch (error) {
      console.error("Error getting medicine stock by batch:", error);
      throw error;
    }
  },

  async getStockByClinic(
    clinicId: string,
  ): Promise<(MedicineStock & { medicine: Medicine })[]> {
    try {
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, MEDICINE_STOCK_COLLECTION),
        ...constraints,
      );
      const querySnapshot = await getDocs(q);

      // Fetch all medicines once (this is cached) instead of N+1 individual queries
      const allMedicines = await this.getMedicinesByClinic(clinicId, undefined);
      const medicinesMap = new Map(allMedicines.map(m => [m.id, m]));

      const stockWithMedicines = querySnapshot.docs.map((stockDoc) => {
        const stockData = stockDoc.data();
        const medicine = medicinesMap.get(stockData.medicineId);

        return {
          id: stockDoc.id,
          ...stockData,
          schemeStock: stockData.schemeStock ?? 0, // Default to 0 for backward compatibility
          createdAt: stockData.createdAt?.toDate(),
          updatedAt: stockData.updatedAt?.toDate(),
          lastRestocked: stockData.lastRestocked?.toDate(),
          medicine: medicine!,
        } as MedicineStock & { medicine: Medicine };
      });

      return stockWithMedicines.filter((item) => item.medicine); // Filter out items where medicine is null
    } catch (error) {
      console.error("Error fetching stock by clinic:", error);
      throw error;
    }
  },

  async getStockByMedicineIds(
    clinicId: string,
    medicineIds: string[],
    forceRefresh: boolean = false,
  ): Promise<
    { medicineId: string; currentStock: number; schemeStock: number }[]
  > {
    if (medicineIds.length === 0) return [];
    try {
      // Create a deterministic cache key
      const sortedIds = [...medicineIds].sort().join(",");
      // Use a hashing mechanism for the cache key to avoid excessively long strings in sessionStorage
      let hash = 0;
      for (let i = 0; i < sortedIds.length; i++) {
        const char = sortedIds.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
      }
      const cacheKey = `cache_stock_${clinicId}_${hash}`;

      if (!forceRefresh && typeof window !== "undefined") {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
          const { data, timestamp } = JSON.parse(cached);
          // 2-minute cache for stock quantities 
          // (Safe because actual checkout reads live DB inside runTransaction anyway)
          if (Date.now() - timestamp < 2 * 60 * 1000) {
            return data;
          }
        }
      }

      const BATCH_SIZE = 30; // Firestore 'in' query limit
      const results: {
        medicineId: string;
        currentStock: number;
        schemeStock: number;
      }[] = [];

      const promises = [];

      for (let i = 0; i < medicineIds.length; i += BATCH_SIZE) {
        const batch = medicineIds.slice(i, i + BATCH_SIZE);
        const constraints: any[] = [
          where("medicineId", "in", batch),
          where("clinicId", "==", resolveClinicId(clinicId)),
        ];

        const q = query(
          collection(db, MEDICINE_STOCK_COLLECTION),
          ...constraints,
        );

        promises.push(getDocs(q));
      }

      const snapshots = await Promise.all(promises);

      snapshots.forEach((snapshot) => {
        snapshot.docs.forEach((d) => {
          const data = d.data();
          const existing = results.find(
            (r) => r.medicineId === data.medicineId,
          );

          if (existing) {
            existing.currentStock += data.currentStock ?? 0;
            existing.schemeStock += data.schemeStock ?? 0;
          } else {
            results.push({
              medicineId: data.medicineId,
              currentStock: data.currentStock ?? 0,
              schemeStock: data.schemeStock ?? 0,
            });
          }
        });
      });

      if (typeof window !== "undefined") {
        sessionStorage.setItem(cacheKey, JSON.stringify({
          data: results,
          timestamp: Date.now()
        }));
      }

      return results;
    } catch (error) {
      console.error("Error fetching stock by medicine IDs:", error);
      throw error;
    }
  },

  // Helper to remove undefined fields before sending to Firestore
  stripUndefined(obj: any): any {
    const newObj: any = {};

    Object.keys(obj).forEach((key) => {
      if (obj[key] !== undefined) {
        newObj[key] = obj[key];
      }
    });

    return newObj;
  },

  async updateMedicineStock(
    id: string,
    updateData: Partial<MedicineStock>,
  ): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_STOCK_COLLECTION, id);

      // Edit Stock lets staff rename a batch's number with no uniqueness
      // check at all — renaming it to one that already exists for this
      // medicine left two docs claiming the same batch number, and a
      // future refill/lookup by batch number (getMedicineStockByBatch)
      // would non-deterministically hit whichever one Firestore returned
      // first.
      if (updateData.batchNumber) {
        const currentSnap = await getDoc(docRef);

        if (currentSnap.exists()) {
          const current = currentSnap.data();

          if (current.batchNumber !== updateData.batchNumber) {
            const existing = await this.getMedicineStockByBatch(
              current.medicineId,
              updateData.batchNumber,
              current.clinicId,
            );

            if (existing && existing.id !== id) {
              throw new Error(
                `Batch number "${updateData.batchNumber}" is already used by another stock entry for this medicine. Choose a different batch number.`,
              );
            }
          }
        }
      }

      await updateDoc(docRef, {
        ...this.stripUndefined(updateData),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      console.error("Error updating medicine stock:", error);
      throw error;
    }
  },

  /**
   * Atomically adjust a medicine's stock across its branch stock docs.
   * Previously (pharmacy.tsx handleSaveStockAdjustment) this same logic ran
   * client-side against stock docs read before the modal was even opened:
   * two concurrent adjustments (or an adjustment racing a real sale) could
   * both read the same stale currentStock and one write would silently
   * clobber the other's change (lost update). Re-reading every involved
   * stock doc inside a transaction and computing the diff from that fresh
   * data closes the gap, matching the pattern already used for bed
   * allotments and package sessions.
   */
  async adjustStock(params: {
    medicineId: string;
    clinicId: string;
    branchId: string;
    stockDocIds: string[];
    type: "add" | "deduct" | "set";
    regularInput: number;
    schemeInput: number;
    reason: string;
    unitPrice: number;
    createdBy: string;
  }): Promise<{ oldTotal: number; newTotal: number; totalDiff: number }> {
    const {
      medicineId,
      clinicId,
      branchId,
      stockDocIds,
      type,
      regularInput,
      schemeInput,
      reason,
      unitPrice,
      createdBy,
    } = params;

    return runTransaction(db, async (transaction) => {
      const stockRefs = stockDocIds.map((id) =>
        doc(db, MEDICINE_STOCK_COLLECTION, id),
      );
      const stockSnaps = await Promise.all(
        stockRefs.map((ref) => transaction.get(ref)),
      );
      const docs = stockSnaps
        .map((snap, i) => ({ id: stockRefs[i].id, ref: stockRefs[i], data: snap.data() }))
        .filter((d) => d.data !== undefined) as {
        id: string;
        ref: ReturnType<typeof doc>;
        data: any;
      }[];

      const totalCurrentRegular = docs.reduce(
        (sum, d) => sum + (d.data.currentStock || 0),
        0,
      );
      const totalCurrentScheme = docs.reduce(
        (sum, d) => sum + (d.data.schemeStock || 0),
        0,
      );

      const inputReg = Math.abs(regularInput || 0);
      const inputSch = Math.abs(schemeInput || 0);

      let diffReg = 0;
      let diffSch = 0;

      if (type === "add") {
        diffReg = inputReg;
        diffSch = inputSch;
      } else if (type === "deduct") {
        diffReg = -Math.min(inputReg, totalCurrentRegular);
        diffSch = -Math.min(inputSch, totalCurrentScheme);
      } else if (type === "set") {
        diffReg = Math.max(0, regularInput) - totalCurrentRegular;
        diffSch = Math.max(0, schemeInput) - totalCurrentScheme;
      }

      const totalDiff = diffReg + diffSch;

      if (totalDiff !== 0) {
        // A "set" adjustment can raise regular stock while lowering scheme
        // stock (or vice versa) on the SAME doc when there's only one stock
        // record for this medicine/branch — the common case. Issuing two
        // separate transaction.update() calls on that one doc (one from the
        // add-branch below, one from the deduct-branch) throws at runtime
        // ("a document cannot be updated twice in the same transaction"), so
        // every doc's net delta is accumulated here first and applied with
        // exactly one update() per doc.
        const deltaByDocId = new Map<string, { reg: number; sch: number }>();
        const addDelta = (docId: string, reg: number, sch: number) => {
          const existing = deltaByDocId.get(docId) || { reg: 0, sch: 0 };

          deltaByDocId.set(docId, {
            reg: existing.reg + reg,
            sch: existing.sch + sch,
          });
        };
        let newStockToCreate: { reg: number; sch: number } | null = null;

        if (diffReg > 0 || diffSch > 0) {
          const firstDoc = docs[0];

          if (firstDoc) {
            addDelta(
              firstDoc.id,
              diffReg > 0 ? diffReg : 0,
              diffSch > 0 ? diffSch : 0,
            );
          } else {
            newStockToCreate = {
              reg: diffReg > 0 ? diffReg : 0,
              sch: diffSch > 0 ? diffSch : 0,
            };
          }
        }

        if (diffReg < 0 || diffSch < 0) {
          let remainingRegToDeduct = Math.abs(diffReg < 0 ? diffReg : 0);
          let remainingSchToDeduct = Math.abs(diffSch < 0 ? diffSch : 0);

          const sortedDocs = [...docs].sort((a, b) => {
            const timeA = a.data.createdAt?.toMillis
              ? a.data.createdAt.toMillis()
              : 0;
            const timeB = b.data.createdAt?.toMillis
              ? b.data.createdAt.toMillis()
              : 0;

            return timeA - timeB;
          });

          for (const d of sortedDocs) {
            if (remainingRegToDeduct === 0 && remainingSchToDeduct === 0) break;

            const deductReg = Math.min(
              d.data.currentStock || 0,
              remainingRegToDeduct,
            );
            const deductSch = Math.min(
              d.data.schemeStock || 0,
              remainingSchToDeduct,
            );

            if (deductReg > 0 || deductSch > 0) {
              addDelta(d.id, -deductReg, -deductSch);
              remainingRegToDeduct -= deductReg;
              remainingSchToDeduct -= deductSch;
            }
          }
        }

        for (const [docId, delta] of deltaByDocId.entries()) {
          const d = docs.find((doc) => doc.id === docId)!;

          transaction.update(d.ref, {
            currentStock: (d.data.currentStock || 0) + delta.reg,
            schemeStock: (d.data.schemeStock || 0) + delta.sch,
            updatedAt: serverTimestamp(),
          });
        }

        if (newStockToCreate) {
          const newStockRef = doc(collection(db, MEDICINE_STOCK_COLLECTION));

          transaction.set(newStockRef, {
            medicineId,
            currentStock: newStockToCreate.reg,
            schemeStock: newStockToCreate.sch,
            minimumStock: 10,
            reorderLevel: 20,
            clinicId,
            branchId: branchId || "",
            updatedBy: createdBy,
            updatedAt: serverTimestamp(),
            createdAt: serverTimestamp(),
          });
        }

        const oldTotal = totalCurrentRegular + totalCurrentScheme;
        const newTotal = oldTotal + totalDiff;

        const txRef = doc(collection(db, STOCK_TRANSACTIONS_COLLECTION));

        transaction.set(txRef, {
          medicineId,
          type: totalDiff > 0 ? "adjustment" : "deduction",
          quantity: totalDiff,
          previousStock: oldTotal,
          newStock: newTotal,
          unitPrice,
          totalAmount: Math.abs(totalDiff) * unitPrice,
          referenceId: "MANUAL-ADJUST",
          reason: reason || "Manual Inventory Reconciliation",
          clinicId,
          branchId: branchId || "",
          createdBy,
          createdAt: serverTimestamp(),
        });

        return { oldTotal, newTotal, totalDiff };
      }

      const oldTotal = totalCurrentRegular + totalCurrentScheme;

      return { oldTotal, newTotal: oldTotal, totalDiff: 0 };
    });
  },

  /**
   * Atomically refill (or deduct from) ONE specific batch's stock record,
   * identified by medicineId+batchNumber+clinicId. Previously
   * (MedicinesTab.tsx handleRefillStock) the current stock was read with a
   * plain getMedicineStockByBatch() call, then written back with a separate
   * updateMedicineStock/createMedicineStock call — the exact stale-read
   * race the rest of this file's transactional helpers (adjustStock,
   * recordStockTransaction) were written to close. Also clamps a "deduct"
   * at 0 so an over-large deduction can't leave the batch at negative
   * stock (it previously wrote `current - qty` unclamped).
   */
  async refillBatchStock(params: {
    medicineId: string;
    batchNumber: string;
    clinicId: string;
    branchId: string;
    isAdd: boolean;
    regularQty: number;
    schemeQty: number;
    updatedBy: string;
    expiryDate?: Date;
    costPrice?: number;
    salePrice?: number;
    supplierId?: string;
    invoiceNumber?: string;
    /** Legacy per-unit price, kept on the movement log only. */
    unitPrice?: number;
    schemePrice?: number;
    schemeCostPrice?: number;
    /** Stock-record settings: used when the batch is created, and applied
     * on an existing batch when given. */
    minimumStock?: number;
    maximumStock?: number;
    reorderLevel?: number;
    location?: string;
  }): Promise<{
    stockId: string;
    previousRegularStock: number;
    previousSchemeStock: number;
    newRegularStock: number;
    newSchemeStock: number;
  }> {
    // Transactions can't run arbitrary queries — resolve which stock doc
    // (if any) matches this batch first, then re-read THAT doc
    // transactionally so the actual math is computed from data at the
    // moment of commit, not the point the refill modal was opened.
    const existingQuery = query(
      collection(db, MEDICINE_STOCK_COLLECTION),
      where("medicineId", "==", params.medicineId),
      where("batchNumber", "==", params.batchNumber),
      where("clinicId", "==", params.clinicId),
    );
    const existingSnapshot = await getDocs(existingQuery);
    // A batch that doesn't exist yet gets a deterministic id, so two
    // refills racing to create the same new batch contend on one document
    // inside the transaction instead of each creating their own.
    const stockRef = existingSnapshot.empty
      ? doc(
          db,
          MEDICINE_STOCK_COLLECTION,
          newBatchStockId(params.medicineId, params.batchNumber),
        )
      : existingSnapshot.docs[0].ref;

    return runTransaction(db, async (transaction) => {
      const existingSnap = await transaction.get(stockRef);
      const existingData = existingSnap.exists() ? existingSnap.data() : null;

      const currentRegularStock = existingData?.currentStock || 0;
      const currentSchemeStock = existingData?.schemeStock || 0;

      // Math.max(0, ...) on both branches: a negative qty slipping past a
      // caller's own validation must never produce negative stock, whether
      // it's being added (currentStock + a negative qty) or subtracted
      // (double-negation: subtracting a negative qty is itself an add).
      const newRegularStock = params.isAdd
        ? Math.max(0, currentRegularStock + params.regularQty)
        : Math.max(0, currentRegularStock - params.regularQty);
      const newSchemeStock = params.isAdd
        ? Math.max(0, currentSchemeStock + params.schemeQty)
        : Math.max(0, currentSchemeStock - params.schemeQty);

      if (existingData) {
        transaction.update(stockRef, {
          ...this.stripUndefined({
            currentStock: newRegularStock,
            schemeStock: newSchemeStock,
            lastRestocked: serverTimestamp(),
            updatedBy: params.updatedBy,
            expiryDate: params.expiryDate,
            costPrice: params.costPrice,
            salePrice: params.salePrice,
            supplierId: params.supplierId,
            minimumStock: params.minimumStock,
            maximumStock: params.maximumStock,
            reorderLevel: params.reorderLevel,
            location: params.location,
          }),
          updatedAt: serverTimestamp(),
        });
      } else {
        transaction.set(stockRef, {
          ...this.stripUndefined({
            medicineId: params.medicineId,
            batchNumber: params.batchNumber,
            currentStock: newRegularStock,
            schemeStock: newSchemeStock,
            minimumStock: params.minimumStock ?? 10,
            maximumStock: params.maximumStock,
            reorderLevel: params.reorderLevel ?? 20,
            location: params.location,
            clinicId: params.clinicId,
            branchId: params.branchId || "",
            updatedBy: params.updatedBy,
            expiryDate: params.expiryDate,
            costPrice: params.costPrice,
            salePrice: params.salePrice,
            supplierId: params.supplierId,
          }),
          updatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
        });
      }

      // The movement log is written in the same transaction as the stock
      // change. Stock Book and the Daily Sales Report's historical stock
      // both read it as the ledger, so a refill that changed stock but
      // failed to log it was invisible to both.
      const logBase = {
        medicineId: params.medicineId,
        type: params.isAdd ? ("purchase" as const) : ("adjustment" as const),
        batchNumber: params.batchNumber,
        expiryDate: params.expiryDate,
        supplierId: params.supplierId,
        invoiceNumber: params.invoiceNumber,
        clinicId: params.clinicId,
        branchId: params.branchId || "",
        createdBy: params.updatedBy,
      };

      if (params.regularQty !== 0) {
        const unit = params.unitPrice ?? params.salePrice;

        transaction.set(doc(collection(db, STOCK_TRANSACTIONS_COLLECTION)), {
          ...this.stripUndefined({
            ...logBase,
            quantity: params.isAdd ? params.regularQty : -params.regularQty,
            previousStock: currentRegularStock,
            newStock: newRegularStock,
            isSchemeStock: false,
            salePrice: params.salePrice,
            costPrice: params.costPrice,
            unitPrice: params.unitPrice,
            totalAmount:
              unit !== undefined ? unit * params.regularQty : undefined,
          }),
          createdAt: serverTimestamp(),
        });
      }

      if (params.schemeQty !== 0) {
        transaction.set(doc(collection(db, STOCK_TRANSACTIONS_COLLECTION)), {
          ...this.stripUndefined({
            ...logBase,
            quantity: params.isAdd ? params.schemeQty : -params.schemeQty,
            previousStock: currentSchemeStock,
            newStock: newSchemeStock,
            isSchemeStock: true,
            schemePrice: params.schemePrice,
            salePrice: params.schemePrice,
            costPrice: params.schemeCostPrice,
            totalAmount:
              params.schemePrice !== undefined
                ? params.schemePrice * params.schemeQty
                : undefined,
          }),
          createdAt: serverTimestamp(),
        });
      }

      return {
        stockId: stockRef.id,
        previousRegularStock: currentRegularStock,
        previousSchemeStock: currentSchemeStock,
        newRegularStock,
        newSchemeStock,
      };
    });
  },

  /**
   * Atomically record a stock transaction (purchase/sale/adjustment) and
   * apply it to the linked stock doc. Previously (StockTab.tsx
   * handleSaveTransaction) currentStock was read from already-loaded
   * component state, then a separate updateMedicineStock call applied
   * newStock computed from that stale value — a concurrent transaction on
   * the same medicine could be lost. Re-reading the stock doc inside a
   * transaction closes that gap.
   */
  async recordStockTransaction(
    stockDocId: string | null,
    transactionData: Omit<
      StockTransaction,
      "id" | "createdAt" | "previousStock" | "newStock"
    > & { quantity: number },
    lastRestockedOnPurchase: boolean,
  ): Promise<void> {
    await runTransaction(db, async (transaction) => {
      let currentStock = 0;
      let stockRef: ReturnType<typeof doc> | null = null;

      if (stockDocId) {
        stockRef = doc(db, MEDICINE_STOCK_COLLECTION, stockDocId);
        const stockSnap = await transaction.get(stockRef);

        currentStock = stockSnap.exists()
          ? stockSnap.data().currentStock || 0
          : 0;
      }

      let newStock = currentStock;

      if (transactionData.type === "purchase" || transactionData.type === "returned") {
        // "returned" here is a patient returning medicine to the pharmacy —
        // same direction as a purchase. (Previously this branch didn't
        // exist at all, so selecting "Returned" wrote a transaction record
        // claiming stock moved while currentStock stayed unchanged — a
        // silent no-op.)
        newStock = currentStock + transactionData.quantity;
      } else if (
        transactionData.type === "sale" ||
        transactionData.type === "expired" ||
        transactionData.type === "damaged" ||
        transactionData.type === "purchaseReturn"
      ) {
        // Same direction as a sale: this quantity has left the sellable
        // pool. Without this, selecting "Expired"/"Damaged" here wrote a
        // transaction record claiming stock was written off while
        // currentStock stayed completely unchanged — the expired batch
        // stayed fully sellable. "purchaseReturn" (stock going back to the
        // supplier) moves the same direction.
        newStock = Math.max(0, currentStock - transactionData.quantity);
      } else if (transactionData.type === "adjustment") {
        newStock = transactionData.quantity;
      }

      const txRef = doc(collection(db, STOCK_TRANSACTIONS_COLLECTION));

      transaction.set(txRef, {
        ...this.stripUndefined(transactionData),
        previousStock: currentStock,
        newStock,
        createdAt: serverTimestamp(),
      });

      if (stockRef) {
        transaction.update(stockRef, {
          currentStock: newStock,
          ...(lastRestockedOnPurchase && transactionData.type === "purchase"
            ? { lastRestocked: serverTimestamp() }
            : {}),
          updatedAt: serverTimestamp(),
        });
      }
    });
  },

  // ============= STOCK TRANSACTIONS =============
  async createStockTransaction(
    transactionData: Omit<StockTransaction, "id" | "createdAt">,
  ): Promise<string> {
    try {
      const transactionsRef = collection(db, STOCK_TRANSACTIONS_COLLECTION);
      const docRef = await addDoc(transactionsRef, {
        ...this.stripUndefined(transactionData),
        createdAt: serverTimestamp(),
      });

      return docRef.id;
    } catch (error) {
      console.error("Error creating stock transaction:", error);
      throw error;
    }
  },

  async getStockTransactions(
    medicineId: string,
    limitCount: number = 50,
  ): Promise<StockTransaction[]> {
    try {
      const constraints: any[] = [
        where("medicineId", "==", medicineId),
        where("clinicId", "==", resolveClinicId()),
      ];

      const q = query(
        collection(db, STOCK_TRANSACTIONS_COLLECTION),
        ...constraints,
      );
      const querySnapshot = await getDocs(q);

      const transactions = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          expiryDate: data.expiryDate?.toDate(),
          isSchemeStock: data.isSchemeStock ?? false, // Default to false for backward compatibility
        } as StockTransaction;
      });

      // Sort in-memory to avoid compound index requirements
      transactions.sort((a, b) => {
        const timeA = a.createdAt?.getTime() || 0;
        const timeB = b.createdAt?.getTime() || 0;

        return timeB - timeA; // Descending
      });

      // Apply limit in memory
      return transactions.slice(0, limitCount);
    } catch (error: any) {
      console.error("Error fetching stock transactions:", error);
      throw error;
    }
  },

  async getExpiryDatesForMedicineIds(
    medicineIds: string[],
  ): Promise<Record<string, Date>> {
    const expiryMap: Record<string, Date> = {};

    if (medicineIds.length === 0) return expiryMap;
    try {
      await Promise.all(
        medicineIds.map(async (medicineId) => {
          try {
            const transactions = await this.getStockTransactions(
              medicineId,
              50,
            );
            const withExpiry = transactions
              .filter((t) => t.expiryDate)
              .sort(
                (a, b) =>
                  (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0),
              );

            if (withExpiry[0]?.expiryDate) {
              expiryMap[medicineId] = withExpiry[0].expiryDate;
            }
          } catch {
            // skip this medicine
          }
        }),
      );

      return expiryMap;
    } catch (error) {
      console.error("Error fetching expiry dates for medicine IDs:", error);

      return expiryMap;
    }
  },

  async getStockTransactionsByClinic(
    clinicId: string,
    type?:
      | "purchase"
      | "sale"
      | "adjustment"
      | "expired"
      | "damaged"
      | "returned"
      | "purchaseReturn",
    startDate?: Date,
    endDate?: Date,
  ): Promise<StockTransaction[]> {
    try {
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      if (type) {
        constraints.push(where("type", "==", type));
      }

      // We'll filter in memory

      const q = query(
        collection(db, STOCK_TRANSACTIONS_COLLECTION),
        ...constraints,
      );
      const querySnapshot = await getDocs(q);

      let transactions = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          expiryDate: data.expiryDate?.toDate(),
          isSchemeStock: data.isSchemeStock ?? false,
        } as StockTransaction;
      });

      // Sort by createdAt desc in memory
      transactions.sort((a, b) => {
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

      // Filter by date range if provided
      if (startDate || endDate) {
        transactions = transactions.filter((t) => {
          if (!t.createdAt) return false;
          const transactionDate =
            t.createdAt instanceof Date ? t.createdAt : new Date(t.createdAt);

          if (startDate && transactionDate < startDate) return false;
          if (endDate) {
            const endOfDay = new Date(endDate);

            endOfDay.setHours(23, 59, 59, 999);
            if (transactionDate > endOfDay) return false;
          }

          return true;
        });
      }

      return transactions;
    } catch (error) {
      console.error("Error fetching stock transactions by clinic:", error);
      throw error;
    }
  },

  // ============= SUPPLIERS =============
  async createSupplier(
    supplierData: Omit<Supplier, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const suppliersRef = collection(db, SUPPLIERS_COLLECTION);
      const docRef = await addDoc(suppliersRef, {
        ...this.stripUndefined(supplierData),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(SUPPLIERS_ENTITY, supplierData.clinicId);

      return docRef.id;
    } catch (error) {
      console.error("Error creating supplier:", error);
      throw error;
    }
  },

  async getSuppliersByClinic(
    clinicId: string,
  ): Promise<Supplier[]> {
    try {
      const cached = cacheService.getClinicList<Supplier>(
        SUPPLIERS_ENTITY,
        clinicId,
        reviveSupplier,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the rationale (a transient
      // empty read must not be frozen for the TTL).
      if (cached && cached.length > 0) return cached;

      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(collection(db, SUPPLIERS_COLLECTION), ...constraints);
      const querySnapshot = await getDocs(q);

      const suppliers = querySnapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as Supplier;
      });

      // Sort by name in memory
      const sortedSuppliers = suppliers.sort((a, b) =>
        (a.name || "").localeCompare(b.name || ""),
      );

      cacheService.setClinicList(SUPPLIERS_ENTITY, clinicId, sortedSuppliers);

      return sortedSuppliers;
    } catch (error) {
      console.error("Error fetching suppliers:", error);
      throw error;
    }
  },

  async updateSupplier(
    id: string,
    updateData: Partial<Supplier>,
  ): Promise<void> {
    try {
      const docRef = doc(db, SUPPLIERS_COLLECTION, id);

      await updateDoc(docRef, {
        ...this.stripUndefined(updateData),
        updatedAt: serverTimestamp(),
      });

      invalidateCatalogueList(SUPPLIERS_ENTITY, updateData.clinicId);
    } catch (error) {
      console.error("Error updating supplier:", error);
      throw error;
    }
  },

  async deleteSupplier(id: string): Promise<void> {
    try {
      const docRef = doc(db, SUPPLIERS_COLLECTION, id);

      await deleteDoc(docRef);

      invalidateCatalogueList(SUPPLIERS_ENTITY);
    } catch (error) {
      console.error("Error deleting supplier:", error);
      throw error;
    }
  },

  // ============= SUPPLIER PURCHASE RECORDS =============
  /**
   * Returns ledgerEntryFailed: true when the purchase record itself saved
   * but the matching supplier-ledger entry didn't. This intentionally
   * still does NOT throw in that case — the purchase (and the stock it
   * already moved) is real and shouldn't be rolled back over a secondary
   * bookkeeping write — but the caller gets to know a purchase can now
   * exist with no matching ledger entry, which used to be swallowed with
   * only a console.error, telling the user nothing while the supplier's
   * ledger silently fell out of sync with what was actually purchased.
   */
  async createSupplierPurchaseRecord(
    recordData: Omit<SupplierPurchaseRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<{ id: string; ledgerEntryFailed?: boolean }> {
    try {
      const recordsRef = collection(db, PURCHASE_RECORDS_COLLECTION);
      const docRef = await addDoc(recordsRef, {
        ...this.stripUndefined(recordData),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Also create a ledger entry for this purchase
      try {
        const ledgerEntryId = await this.createSupplierLedgerEntry({
          supplierId: recordData.supplierId,
          supplierName: recordData.supplierName,
          billNumber: recordData.billNumber,
          transactionDate:
            recordData.purchaseDate instanceof Date
              ? recordData.purchaseDate
              : parseLocalDate(recordData.purchaseDate),
          debitAmount: recordData.totalAmount,
          creditAmount: 0,
          type: "purchase",
          notes: recordData.notes,
          clinicId: recordData.clinicId,
          branchId: recordData.branchId,
          createdBy: recordData.createdBy,
        });

        // Linked back so a later edit or delete of this record can keep
        // the ledger entry in sync instead of leaving it to drift.
        await updateDoc(docRef, { ledgerEntryId });
      } catch (ledgerError) {
        console.error(
          "Error creating ledger entry for purchase record:",
          ledgerError,
        );

        // Don't throw - the purchase record is created and real; only the
        // secondary ledger write failed. The caller decides how to warn
        // the user (see ledgerEntryFailed above).
        return { id: docRef.id, ledgerEntryFailed: true };
      }

      return { id: docRef.id };
    } catch (error) {
      console.error("Error creating purchase record:", error);
      throw error;
    }
  },

  async getSupplierPurchaseRecords(
    clinicId: string,
  ): Promise<SupplierPurchaseRecord[]> {
    try {
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, PURCHASE_RECORDS_COLLECTION),
        ...constraints,
      );

      const querySnapshot = await getDocs(q);

      const records = querySnapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate.toDate(),
          createdAt: data.createdAt.toDate(),
          updatedAt: data.updatedAt.toDate(),
        } as SupplierPurchaseRecord;
      });

      // Sort by purchaseDate desc in memory
      return records.sort(
        (a, b) => b.purchaseDate.getTime() - a.purchaseDate.getTime(),
      );
    } catch (error) {
      console.error("Error fetching purchase records:", error);
      throw error;
    }
  },

  async updateSupplierPurchaseRecord(
    id: string,
    updateData: Partial<SupplierPurchaseRecord>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PURCHASE_RECORDS_COLLECTION, id);

      await updateDoc(docRef, {
        ...this.stripUndefined(updateData),
        updatedAt: new Date(),
      });

      // This record's own ledger debit entry was never kept in sync on
      // edit — changing the Total Amount here left the ledger carrying the
      // original figure forever, permanently misstating what's owed.
      if (
        updateData.totalAmount !== undefined ||
        updateData.purchaseDate !== undefined ||
        updateData.billNumber !== undefined ||
        updateData.notes !== undefined
      ) {
        try {
          const existingSnap = await getDoc(docRef);
          const ledgerEntryId = existingSnap.exists()
            ? (existingSnap.data() as SupplierPurchaseRecord).ledgerEntryId
            : undefined;

          if (ledgerEntryId) {
            const ledgerUpdate: Partial<SupplierLedgerEntry> = {};

            if (updateData.totalAmount !== undefined) {
              ledgerUpdate.debitAmount = updateData.totalAmount;
            }
            if (updateData.purchaseDate !== undefined) {
              ledgerUpdate.transactionDate = updateData.purchaseDate;
            }
            if (updateData.billNumber !== undefined) {
              ledgerUpdate.billNumber = updateData.billNumber;
            }
            if (updateData.notes !== undefined) {
              ledgerUpdate.notes = updateData.notes;
            }
            await this.updateSupplierLedgerEntry(ledgerEntryId, ledgerUpdate);
          }
        } catch (ledgerError) {
          // The purchase record itself is already saved and real; the
          // ledger just drifted out of sync with it — surfaced to the
          // caller to warn the user, not silently swallowed.
          console.error(
            "Error syncing purchase record edit to its ledger entry:",
            ledgerError,
          );
          throw new Error(
            "The purchase record was updated, but its supplier ledger entry could not be kept in sync. Check the Supplier Ledger manually.",
          );
        }
      }
    } catch (error) {
      console.error("Error updating purchase record:", error);
      throw error;
    }
  },

  async deleteSupplierPurchaseRecord(id: string): Promise<void> {
    try {
      const docRef = doc(db, PURCHASE_RECORDS_COLLECTION, id);
      const existingSnap = await getDoc(docRef);
      const ledgerEntryId = existingSnap.exists()
        ? (existingSnap.data() as SupplierPurchaseRecord).ledgerEntryId
        : undefined;

      await deleteDoc(docRef);

      // Without this, deleting a duplicate/mistaken purchase record left
      // its ledger debit entry behind forever — a phantom charge
      // permanently overstating what's owed to that supplier.
      if (ledgerEntryId) {
        try {
          await this.deleteSupplierLedgerEntry(ledgerEntryId);
        } catch (ledgerError) {
          console.error(
            "Error deleting the ledger entry for a removed purchase record:",
            ledgerError,
          );
          throw new Error(
            "The purchase record was deleted, but its supplier ledger entry could not be removed. Check the Supplier Ledger manually.",
          );
        }
      }
    } catch (error) {
      console.error("Error deleting purchase record:", error);
      throw error;
    }
  },

  async getPurchaseRecordsBySupplier(
    supplierId: string,
  ): Promise<SupplierPurchaseRecord[]> {
    try {
      const q = query(
        collection(db, PURCHASE_RECORDS_COLLECTION),
        where("supplierId", "==", supplierId),
        where("clinicId", "==", resolveClinicId()),
      );

      const querySnapshot = await getDocs(q);

      const records = querySnapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate.toDate(),
          createdAt: data.createdAt.toDate(),
          updatedAt: data.updatedAt.toDate(),
        } as SupplierPurchaseRecord;
      });

      // Sort by purchaseDate desc in memory
      return records.sort(
        (a, b) => b.purchaseDate.getTime() - a.purchaseDate.getTime(),
      );
    } catch (error) {
      console.error("Error fetching purchase records by supplier:", error);
      throw error;
    }
  },

  async getOverduePurchaseRecords(
    clinicId: string,
  ): Promise<SupplierPurchaseRecord[]> {
    try {
      const q = query(
        collection(db, PURCHASE_RECORDS_COLLECTION),

        where("paymentStatus", "in", ["pending", "partial"]),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );

      const querySnapshot = await getDocs(q);
      const records = querySnapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate.toDate(),
          createdAt: data.createdAt.toDate(),
          updatedAt: data.updatedAt.toDate(),
        } as SupplierPurchaseRecord;
      });

      // Sort by purchaseDate asc in memory
      records.sort(
        (a, b) => a.purchaseDate.getTime() - b.purchaseDate.getTime(),
      );

      // Filter for records that are overdue (older than 30 days and not paid)
      const thirtyDaysAgo = new Date();

      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      return records.filter(
        (record) => record.purchaseDate < thirtyDaysAgo && record.dueAmount > 0,
      );
    } catch (error) {
      console.error("Error fetching overdue purchase records:", error);
      throw error;
    }
  },

  // Get purchase records statistics for dashboard
  async getPurchaseRecordsStats(
    clinicId: string,
  ): Promise<{
    totalRecords: number;
    totalAmount: number;
    paidAmount: number;
    dueAmount: number;
    overdueCount: number;
  }> {
    try {
      const [allRecords, overdueRecords] = await Promise.all([
        this.getSupplierPurchaseRecords(clinicId),
        this.getOverduePurchaseRecords(clinicId),
      ]);

      const totalAmount = allRecords.reduce(
        (sum, record) => sum + record.totalAmount,
        0,
      );
      const paidAmount = allRecords.reduce(
        (sum, record) => sum + record.paidAmount,
        0,
      );
      const dueAmount = allRecords.reduce(
        (sum, record) => sum + record.dueAmount,
        0,
      );

      return {
        totalRecords: allRecords.length,
        totalAmount,
        paidAmount,
        dueAmount,
        overdueCount: overdueRecords.length,
      };
    } catch (error) {
      console.error("Error fetching purchase records stats:", error);
      throw error;
    }
  },

  // ============= SUPPLIER PAYMENTS / LEDGER =============
  async createSupplierPayment(
    paymentData: Omit<SupplierPayment, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const paymentsRef = collection(db, SUPPLIER_PAYMENTS_COLLECTION);
      const payload: Record<string, any> = this.stripUndefined({
        ...paymentData,
        date:
          paymentData.date instanceof Date
            ? paymentData.date
            : parseLocalDate(paymentData.date),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const docRef = await addDoc(paymentsRef, payload);

      return docRef.id;
    } catch (error) {
      console.error("Error recording supplier payment:", error);
      throw error;
    }
  },

  async getSupplierPayments(
    clinicId: string,
  ): Promise<SupplierPayment[]> {
    try {
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, SUPPLIER_PAYMENTS_COLLECTION),
        ...constraints,
      );

      const snapshot = await getDocs(q);

      const payments = snapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          date: data.date?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as SupplierPayment;
      });

      // Sort by date desc in memory
      return payments.sort((a, b) => {
        const dateA = a.date
          ? a.date instanceof Date
            ? a.date.getTime()
            : new Date(a.date).getTime()
          : 0;
        const dateB = b.date
          ? b.date instanceof Date
            ? b.date.getTime()
            : new Date(b.date).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error loading supplier payments:", error);
      throw error;
    }
  },

  async getSupplierPaymentsBySupplier(
    supplierId: string,
    clinicId: string,
  ): Promise<SupplierPayment[]> {
    try {
      let q;

      const constraints: any[] = [
        where("supplierId", "==", supplierId),
        where("clinicId", "==", clinicId),
      ];

      q = query(collection(db, SUPPLIER_PAYMENTS_COLLECTION), ...constraints);

      const snapshot = await getDocs(q);

      const payments = snapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          date: data.date?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as SupplierPayment;
      });

      // Sort by date desc in memory
      return payments.sort((a, b) => {
        const dateA = a.date
          ? a.date instanceof Date
            ? a.date.getTime()
            : new Date(a.date).getTime()
          : 0;
        const dateB = b.date
          ? b.date instanceof Date
            ? b.date.getTime()
            : new Date(b.date).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error loading supplier payments by supplier:", error);
      throw error;
    }
  },

  async deleteSupplierPayment(id: string): Promise<void> {
    try {
      const docRef = doc(db, SUPPLIER_PAYMENTS_COLLECTION, id);

      await deleteDoc(docRef);
    } catch (error) {
      console.error("Error deleting supplier payment:", error);
      throw error;
    }
  },

  async updateSupplierPayment(
    id: string,
    updateData: Partial<SupplierPayment>,
  ): Promise<void> {
    try {
      const docRef = doc(db, SUPPLIER_PAYMENTS_COLLECTION, id);
      const payload: Record<string, any> = {
        ...this.stripUndefined(updateData),
        updatedAt: serverTimestamp(),
      };

      await updateDoc(docRef, payload);
    } catch (error) {
      console.error("Error updating supplier payment:", error);
      throw error;
    }
  },

  // ============= SUPPLIER LEDGER ENTRIES =============
  async getSupplierLedgerEntries(
    supplierId: string,
    clinicId: string,
  ): Promise<SupplierLedgerEntry[]> {
    try {
      const q = query(
        collection(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION),
        where("supplierId", "==", supplierId),
        where("clinicId", "==", resolveClinicId(clinicId)),
      );

      const snapshot = await getDocs(q);

      const entries = snapshot.docs.map((doc) => {
        const data = doc.data() as any;

        return {
          id: doc.id,
          ...data,
          transactionDate: data.transactionDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as SupplierLedgerEntry;
      });

      // Sorted by when the transaction actually happened, not when it was
      // typed into the system — a bill entered today for a purchase dated
      // last week must land in last week's position, not at the end.
      // (In-memory sort, same as before, to avoid a composite index.)
      return sortLedgerEntriesChronologically(entries);
    } catch (error) {
      console.error("Error loading supplier ledger entries:", error);
      throw error;
    }
  },

  async getSupplierLedgerBalances(
    clinicId: string,
  ): Promise<Record<string, number>> {
    try {
      const constraints = [where("clinicId", "==", clinicId)];

      const q = query(
        collection(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION),
        ...constraints,
      );
      const snapshot = await getDocs(q);

      // A supplier's balance is a SUM of every entry's debit minus
      // credit — never a cached pointer to "whichever entry was created
      // last", which is what this used to trust verbatim. A sum can't be
      // corrupted by entries existing in the wrong order, and two
      // entries created seconds apart by different staff can't cause one
      // to be lost from the total, because each is counted independently
      // rather than computed from what the other one left behind. See
      // supplierLedgerCore.ts for the full reasoning.
      const entriesBySupplier: Record<
        string,
        Array<{ debitAmount: number; creditAmount: number }>
      > = {};

      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data() as any;
        const supplierId = data.supplierId as string;

        if (!supplierId) return;
        (entriesBySupplier[supplierId] ||= []).push({
          debitAmount: typeof data.debitAmount === "number" ? data.debitAmount : 0,
          creditAmount:
            typeof data.creditAmount === "number" ? data.creditAmount : 0,
        });
      });

      const result: Record<string, number> = {};

      Object.keys(entriesBySupplier).forEach((supplierId) => {
        result[supplierId] = sumSupplierBalance(entriesBySupplier[supplierId]);
      });

      return result;
    } catch (error) {
      console.error("Error loading supplier ledger balances:", error);
      throw error;
    }
  },

  async calculateSupplierBalance(
    supplierId: string,
    clinicId: string,
  ): Promise<number> {
    try {
      const entries = await this.getSupplierLedgerEntries(
        supplierId,
        clinicId,
      );

      // A pure sum, same as getSupplierLedgerBalances — see its comment.
      return sumSupplierBalance(entries);
    } catch (error) {
      console.error("Error calculating supplier balance:", error);
      throw error;
    }
  },

  /**
   * Recompute every ledger entry's own `balanceAmount` snapshot (the
   * running total shown per-row, and what "Pay Bill" pre-fills) from a
   * fresh chronological walk of ALL of this supplier's entries, and write
   * back only the ones whose stored value is now wrong — in one atomic
   * batch, so a resequence either fully lands or doesn't happen at all.
   *
   * This replaces three separate hand-rolled "walk forward from here"
   * loops that used to live in create/update/delete, each of which
   * assumed entries were already in the right order (they weren't,
   * see getSupplierLedgerEntries) and each of which left every entry
   * AFTER the touched one permanently wrong if a backdated entry was
   * ever inserted before them. Recomputing from scratch every time is
   * simpler and self-healing: whatever mistakes a past write made, the
   * very next write (create, update, or delete) fully corrects them.
   */
  async resequenceSupplierLedgerBalances(
    supplierId: string,
    clinicId: string,
    branchId?: string,
  ): Promise<void> {
    const entries = await this.getSupplierLedgerEntries(
      supplierId,
      clinicId,
      branchId,
    );
    const correct = computeRunningBalances(entries);
    const toUpdate = entries.filter(
      (entry) => entry.balanceAmount !== (correct.get(entry.id) ?? 0),
    );

    // Constructed lazily - a brand-new supplier (or one whose entries are
    // already correct) never touches writeBatch/Firestore at all here.
    if (toUpdate.length === 0) return;

    const batch = writeBatch(db);

    for (const entry of toUpdate) {
      batch.update(doc(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION, entry.id), {
        balanceAmount: correct.get(entry.id) ?? 0,
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  },

  async createSupplierLedgerEntry(
    entryData: Omit<
      SupplierLedgerEntry,
      "id" | "createdAt" | "updatedAt" | "balanceAmount"
    >,
  ): Promise<string> {
    try {
      const entriesRef = collection(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION);
      const payload: Record<string, any> = {
        ...entryData,
        // Placeholder: this entry's own delta. resequenceSupplierLedgerBalances
        // below immediately corrects it (and every other entry whose stored
        // snapshot is now stale) from a fresh chronological walk — this
        // entry might be backdated before entries that already exist, so
        // "previous entry's balance + this delta" can't be trusted here.
        balanceAmount:
          Math.round((entryData.debitAmount - entryData.creditAmount) * 100) /
          100,
        transactionDate:
          entryData.transactionDate instanceof Date
            ? entryData.transactionDate
            : parseLocalDate(entryData.transactionDate),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      // Remove undefined optional fields
      if (!payload.billNumber) {
        delete payload.billNumber;
      }
      if (!payload.notes) {
        delete payload.notes;
      }
      if (!payload.referenceNumber) {
        delete payload.referenceNumber;
      }

      const docRef = await addDoc(entriesRef, payload);

      await this.resequenceSupplierLedgerBalances(
        entryData.supplierId,
        entryData.clinicId,
        entryData.branchId,
      );

      return docRef.id;
    } catch (error) {
      console.error("Error creating supplier ledger entry:", error);
      throw error;
    }
  },

  async updateSupplierLedgerEntry(
    id: string,
    updateData: Partial<SupplierLedgerEntry>,
  ): Promise<void> {
    try {
      const entryDoc = await getDoc(
        doc(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION, id),
      );

      if (!entryDoc.exists()) {
        throw new Error("Ledger entry not found");
      }

      const entryData = entryDoc.data() as SupplierLedgerEntry;
      const supplierId = entryData.supplierId;
      const clinicId = entryData.clinicId;
      const branchId = entryData.branchId;

      const docRef = doc(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION, id);
      const payload: Record<string, any> = {
        ...updateData,
        updatedAt: serverTimestamp(),
      };

      if (payload.transactionDate) {
        payload.transactionDate =
          payload.transactionDate instanceof Date
            ? payload.transactionDate
            : parseLocalDate(payload.transactionDate);
      }
      if (payload.billNumber === undefined) {
        delete payload.billNumber;
      }
      if (payload.notes === undefined) {
        delete payload.notes;
      }
      if (payload.referenceNumber === undefined) {
        delete payload.referenceNumber;
      }

      await updateDoc(docRef, payload);

      // Any edit that can change this entry's position in the
      // chronological order (its own amounts or its transaction date)
      // needs every entry's snapshot re-walked, not just the ones that
      // happened to come after it in the OLD (possibly wrong) order.
      if (
        updateData.debitAmount !== undefined ||
        updateData.creditAmount !== undefined ||
        updateData.transactionDate
      ) {
        await this.resequenceSupplierLedgerBalances(
          supplierId,
          clinicId,
          branchId,
        );
      }
    } catch (error) {
      console.error("Error updating supplier ledger entry:", error);
      throw error;
    }
  },

  async deleteSupplierLedgerEntry(id: string): Promise<void> {
    try {
      const entryDoc = await getDoc(
        doc(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION, id),
      );

      if (!entryDoc.exists()) {
        throw new Error("Ledger entry not found");
      }

      const entryData = entryDoc.data() as SupplierLedgerEntry;
      const supplierId = entryData.supplierId;
      const clinicId = entryData.clinicId;
      const branchId = entryData.branchId;

      await deleteDoc(doc(db, SUPPLIER_LEDGER_ENTRIES_COLLECTION, id));

      await this.resequenceSupplierLedgerBalances(
        supplierId,
        clinicId,
        branchId,
      );
    } catch (error) {
      console.error("Error deleting supplier ledger entry:", error);
      throw error;
    }
  },

  // ============= UTILITY FUNCTIONS =============
  async getLowStockItems(
    clinicId: string,
  ): Promise<(MedicineStock & { medicine: Medicine })[]> {
    try {
      const stockItems = await this.getStockByClinic(clinicId);

      // Match StockTab.tsx's own low-stock definition (currentStock +
      // schemeStock vs. the per-item reorderLevel) — this used to compare
      // currentStock alone, ignoring schemeStock entirely, so a medicine
      // with 0 regular stock but plenty of scheme stock was wrongly
      // flagged as low/out of stock here while StockTab correctly showed
      // it as in-stock.
      return stockItems.filter((item) => {
        const totalStock = (item.currentStock || 0) + (item.schemeStock || 0);

        return totalStock <= item.reorderLevel;
      });
    } catch (error) {
      console.error("Error fetching low stock items:", error);
      throw error;
    }
  },

  async getExpiringMedicines(
    clinicId: string,
    daysAhead: number = 30,
  ): Promise<Medicine[]> {
    try {
      const medicines = await this.getMedicinesByClinic(clinicId, true);
      const cutoffDate = new Date();

      cutoffDate.setDate(cutoffDate.getDate() + daysAhead);

      return medicines.filter(
        (medicine) => medicine.expiryDate && medicine.expiryDate <= cutoffDate,
      );
    } catch (error) {
      console.error("Error fetching expiring medicines:", error);
      throw error;
    }
  },

  // ============= DAILY STOCK SNAPSHOTS =============
  // ============= SEEDING =============
  async seedDefaultMedicines(
    clinicId: string,
    branchId: string | undefined,
    userId: string,
  ): Promise<void> {
    try {
      // 1. Create categories
      const categories = [
        { name: "Analgesic", description: "Pain relief" },
        { name: "Antibiotic", description: "Infection treatment" },
        { name: "Antihistamine", description: "Allergy relief" },
        { name: "Supplements", description: "Vitamins and minerals" },
        { name: "Cardiovascular", description: "Heart and lipid medications" },
        {
          name: "Gastrointestinal",
          description: "Stomach and bowel medications",
        },
        { name: "Antidiabetic", description: "Blood sugar control" },
        { name: "Antihypertensive", description: "Blood pressure control" },
        { name: "Respiratory", description: "Asthma and allergy inhalers" },
        { name: "Dermatological", description: "Skin ointments and gels" },
        { name: "Pediatric", description: "Children suspensions and drops" },
      ];

      const catMap: Record<string, string> = {};

      for (const cat of categories) {
        const id = await this.createMedicineCategory({
          ...cat,
          clinicId,
          branchId: branchId || "",
          isActive: true,
          createdBy: userId,
        });

        catMap[cat.name] = id;
      }

      // 1.5. Create brands
      const brandsList = [
        { name: "GSK", description: "GlaxoSmithKline plc" },
        { name: "Pfizer", description: "Pfizer Inc." },
        { name: "Novartis", description: "Novartis International AG" },
        { name: "Cipla", description: "Cipla Limited" },
        { name: "Sun Pharma", description: "Sun Pharmaceutical Industries" },
        { name: "Abbott", description: "Abbott Laboratories" },
        { name: "Torrent", description: "Torrent Pharmaceuticals" },
        { name: "Alkem", description: "Alkem Laboratories" },
        { name: "Lupin", description: "Lupin Limited" },
        { name: "NPL", description: "Nepal Pharmaceuticals Laboratory" },
      ];

      const brandMap: Record<string, string> = {};

      for (const b of brandsList) {
        const id = await this.createMedicineBrand({
          ...b,
          clinicId,
          branchId: branchId || "",
          isActive: true,
          createdBy: userId,
        });

        brandMap[b.name] = id;
      }

      // 2. Create medicines (exactly 50 items)
      const meds = [
        // Analgesics (5)
        {
          name: "Paracetamol 500mg",
          genericName: "Paracetamol",
          categoryId: catMap["Analgesic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: false,
          price: 5,
          costPrice: 2,
          isActive: true,
        },
        {
          name: "Ibuprofen 400mg",
          genericName: "Ibuprofen",
          categoryId: catMap["Analgesic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "400mg",
          prescriptionRequired: false,
          price: 8,
          costPrice: 4,
          isActive: true,
        },
        {
          name: "Diclofenac Sodium 50mg",
          genericName: "Diclofenac",
          categoryId: catMap["Analgesic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "50mg",
          prescriptionRequired: true,
          price: 10,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Tramadol Hydrochloride 50mg",
          genericName: "Tramadol",
          categoryId: catMap["Analgesic"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "50mg",
          prescriptionRequired: true,
          price: 25,
          costPrice: 10,
          isActive: true,
        },
        {
          name: "Morphine Sulfate 10mg",
          genericName: "Morphine",
          categoryId: catMap["Analgesic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: true,
          price: 80,
          costPrice: 40,
          isActive: true,
        },
        // Antibiotics (5)
        {
          name: "Amoxicillin 250mg",
          genericName: "Amoxicillin",
          categoryId: catMap["Antibiotic"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "250mg",
          prescriptionRequired: true,
          price: 15,
          costPrice: 8,
          isActive: true,
        },
        {
          name: "Amoxicillin 500mg",
          genericName: "Amoxicillin",
          categoryId: catMap["Antibiotic"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "500mg",
          prescriptionRequired: true,
          price: 25,
          costPrice: 12,
          isActive: true,
        },
        {
          name: "Azithromycin 500mg",
          genericName: "Azithromycin",
          categoryId: catMap["Antibiotic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: true,
          price: 50,
          costPrice: 22,
          isActive: true,
        },
        {
          name: "Ciprofloxacin 500mg",
          genericName: "Ciprofloxacin",
          categoryId: catMap["Antibiotic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: true,
          price: 30,
          costPrice: 15,
          isActive: true,
        },
        {
          name: "Doxycycline 100mg",
          genericName: "Doxycycline",
          categoryId: catMap["Antibiotic"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "100mg",
          prescriptionRequired: true,
          price: 20,
          costPrice: 9,
          isActive: true,
        },
        // Antihistamines (4)
        {
          name: "Cetirizine 10mg",
          genericName: "Cetirizine",
          categoryId: catMap["Antihistamine"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: false,
          price: 8,
          costPrice: 3,
          isActive: true,
        },
        {
          name: "Loratadine 10mg",
          genericName: "Loratadine",
          categoryId: catMap["Antihistamine"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: false,
          price: 12,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Fexofenadine 120mg",
          genericName: "Fexofenadine",
          categoryId: catMap["Antihistamine"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "120mg",
          prescriptionRequired: false,
          price: 22,
          costPrice: 10,
          isActive: true,
        },
        {
          name: "Levocetirizine 5mg",
          genericName: "Levocetirizine",
          categoryId: catMap["Antihistamine"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "5mg",
          prescriptionRequired: false,
          price: 10,
          costPrice: 4,
          isActive: true,
        },
        // Supplements (5)
        {
          name: "Vitamin D3",
          genericName: "Cholecalciferol",
          categoryId: catMap["Supplements"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "60000 IU",
          prescriptionRequired: false,
          price: 25,
          costPrice: 12,
          isActive: true,
        },
        {
          name: "Vitamin C 500mg",
          genericName: "Ascorbic Acid",
          categoryId: catMap["Supplements"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: false,
          price: 6,
          costPrice: 2,
          isActive: true,
        },
        {
          name: "B-Complex with Zinc",
          genericName: "Multivitamin",
          categoryId: catMap["Supplements"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "Standard",
          prescriptionRequired: false,
          price: 10,
          costPrice: 4,
          isActive: true,
        },
        {
          name: "Calcium Carbonate 500mg",
          genericName: "Calcium",
          categoryId: catMap["Supplements"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: false,
          price: 12,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Iron Polymaltose 100mg",
          genericName: "Iron",
          categoryId: catMap["Supplements"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "100mg",
          prescriptionRequired: false,
          price: 18,
          costPrice: 8,
          isActive: true,
        },
        // Antidiabetic (5)
        {
          name: "Metformin 500mg",
          genericName: "Metformin",
          categoryId: catMap["Antidiabetic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "500mg",
          prescriptionRequired: true,
          price: 6,
          costPrice: 2,
          isActive: true,
        },
        {
          name: "Metformin 850mg",
          genericName: "Metformin",
          categoryId: catMap["Antidiabetic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "850mg",
          prescriptionRequired: true,
          price: 9,
          costPrice: 4,
          isActive: true,
        },
        {
          name: "Glimepiride 1mg",
          genericName: "Glimepiride",
          categoryId: catMap["Antidiabetic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "1mg",
          prescriptionRequired: true,
          price: 12,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Glimepiride 2mg",
          genericName: "Glimepiride",
          categoryId: catMap["Antidiabetic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "2mg",
          prescriptionRequired: true,
          price: 18,
          costPrice: 8,
          isActive: true,
        },
        {
          name: "Sitagliptin 50mg",
          genericName: "Sitagliptin",
          categoryId: catMap["Antidiabetic"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "50mg",
          prescriptionRequired: true,
          price: 35,
          costPrice: 15,
          isActive: true,
        },
        // Antihypertensive (5)
        {
          name: "Amlodipine 5mg",
          genericName: "Amlodipine",
          categoryId: catMap["Antihypertensive"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "5mg",
          prescriptionRequired: true,
          price: 5,
          costPrice: 2,
          isActive: true,
        },
        {
          name: "Amlodipine 10mg",
          genericName: "Amlodipine",
          categoryId: catMap["Antihypertensive"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: true,
          price: 8,
          costPrice: 3,
          isActive: true,
        },
        {
          name: "Losartan 50mg",
          genericName: "Losartan",
          categoryId: catMap["Antihypertensive"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "50mg",
          prescriptionRequired: true,
          price: 12,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Losartan 100mg",
          genericName: "Losartan",
          categoryId: catMap["Antihypertensive"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "100mg",
          prescriptionRequired: true,
          price: 20,
          costPrice: 9,
          isActive: true,
        },
        {
          name: "Telmisartan 40mg",
          genericName: "Telmisartan",
          categoryId: catMap["Antihypertensive"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "40mg",
          prescriptionRequired: true,
          price: 15,
          costPrice: 6,
          isActive: true,
        },
        // Cardiovascular (4)
        {
          name: "Atorvastatin 10mg",
          genericName: "Atorvastatin",
          categoryId: catMap["Cardiovascular"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: true,
          price: 18,
          costPrice: 8,
          isActive: true,
        },
        {
          name: "Atorvastatin 20mg",
          genericName: "Atorvastatin",
          categoryId: catMap["Cardiovascular"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "20mg",
          prescriptionRequired: true,
          price: 28,
          costPrice: 12,
          isActive: true,
        },
        {
          name: "Rosuvastatin 10mg",
          genericName: "Rosuvastatin",
          categoryId: catMap["Cardiovascular"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: true,
          price: 25,
          costPrice: 10,
          isActive: true,
        },
        {
          name: "Clopidogrel 75mg",
          genericName: "Clopidogrel",
          categoryId: catMap["Cardiovascular"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "75mg",
          prescriptionRequired: true,
          price: 16,
          costPrice: 7,
          isActive: true,
        },
        // Gastrointestinal (5)
        {
          name: "Pantoprazole 40mg",
          genericName: "Pantoprazole",
          categoryId: catMap["Gastrointestinal"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "40mg",
          prescriptionRequired: false,
          price: 12,
          costPrice: 5,
          isActive: true,
        },
        {
          name: "Omeprazole 20mg",
          genericName: "Omeprazole",
          categoryId: catMap["Gastrointestinal"],
          type: "capsule" as const,
          unit: "capsule" as const,
          strength: "20mg",
          prescriptionRequired: false,
          price: 8,
          costPrice: 3,
          isActive: true,
        },
        {
          name: "Ranitidine 150mg",
          genericName: "Ranitidine",
          categoryId: catMap["Gastrointestinal"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "150mg",
          prescriptionRequired: false,
          price: 5,
          costPrice: 2,
          isActive: true,
        },
        {
          name: "Domperidone 10mg",
          genericName: "Domperidone",
          categoryId: catMap["Gastrointestinal"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: false,
          price: 7,
          costPrice: 3,
          isActive: true,
        },
        {
          name: "Oral Rehydration Salts (ORS)",
          genericName: "Sachet",
          categoryId: catMap["Gastrointestinal"],
          type: "sachet" as const,
          unit: "sachet" as const,
          strength: "20.5g",
          prescriptionRequired: false,
          price: 15,
          costPrice: 5,
          isActive: true,
        },
        // Respiratory (3)
        {
          name: "Montelukast 10mg",
          genericName: "Montelukast",
          categoryId: catMap["Respiratory"],
          type: "tablet" as const,
          unit: "tablet" as const,
          strength: "10mg",
          prescriptionRequired: true,
          price: 20,
          costPrice: 8,
          isActive: true,
        },
        {
          name: "Salbutamol Inhaler 100mcg",
          genericName: "Salbutamol",
          categoryId: catMap["Respiratory"],
          type: "inhaler" as const,
          unit: "device" as const,
          strength: "100mcg",
          prescriptionRequired: true,
          price: 280,
          costPrice: 150,
          isActive: true,
        },
        {
          name: "Levosalbutamol 1.25mg",
          genericName: "Levosalbutamol",
          categoryId: catMap["Respiratory"],
          type: "respules" as const,
          unit: "vial" as const,
          strength: "1.25mg",
          prescriptionRequired: true,
          price: 15,
          costPrice: 6,
          isActive: true,
        },
        // Dermatological (5)
        {
          name: "Hydrocortisone Cream 1%",
          genericName: "Hydrocortisone",
          categoryId: catMap["Dermatological"],
          type: "cream" as const,
          unit: "tube" as const,
          strength: "1%",
          prescriptionRequired: false,
          price: 60,
          costPrice: 25,
          isActive: true,
        },
        {
          name: "Ketoconazole Cream 2%",
          genericName: "Ketoconazole",
          categoryId: catMap["Dermatological"],
          type: "cream" as const,
          unit: "tube" as const,
          strength: "2%",
          prescriptionRequired: false,
          price: 110,
          costPrice: 50,
          isActive: true,
        },
        {
          name: "Mupirocin Ointment 2%",
          genericName: "Mupirocin",
          categoryId: catMap["Dermatological"],
          type: "ointment" as const,
          unit: "tube" as const,
          strength: "2%",
          prescriptionRequired: true,
          price: 180,
          costPrice: 80,
          isActive: true,
        },
        {
          name: "Salicylic Acid Gel 2%",
          genericName: "Salicylic Acid",
          categoryId: catMap["Dermatological"],
          type: "gel" as const,
          unit: "tube" as const,
          strength: "2%",
          prescriptionRequired: false,
          price: 140,
          costPrice: 60,
          isActive: true,
        },
        {
          name: "Clindamycin Gel 1%",
          genericName: "Clindamycin",
          categoryId: catMap["Dermatological"],
          type: "gel" as const,
          unit: "tube" as const,
          strength: "1%",
          prescriptionRequired: true,
          price: 160,
          costPrice: 70,
          isActive: true,
        },
        // Pediatric (4)
        {
          name: "Paracetamol Syrup 125mg/5ml",
          genericName: "Paracetamol",
          categoryId: catMap["Pediatric"],
          type: "syrup" as const,
          unit: "bottle" as const,
          strength: "125mg/5ml",
          prescriptionRequired: false,
          price: 45,
          costPrice: 20,
          isActive: true,
        },
        {
          name: "Ibuprofen Suspension 100mg/5ml",
          genericName: "Ibuprofen",
          categoryId: catMap["Pediatric"],
          type: "suspension" as const,
          unit: "bottle" as const,
          strength: "100mg/5ml",
          prescriptionRequired: false,
          price: 55,
          costPrice: 25,
          isActive: true,
        },
        {
          name: "Multivitamin Drops",
          genericName: "Vitamin Drops",
          categoryId: catMap["Pediatric"],
          type: "drops" as const,
          unit: "bottle" as const,
          strength: "Standard",
          prescriptionRequired: false,
          price: 90,
          costPrice: 40,
          isActive: true,
        },
        {
          name: "Zinc Sulfate Syrup 20mg/5ml",
          genericName: "Zinc Sulfate",
          categoryId: catMap["Pediatric"],
          type: "syrup" as const,
          unit: "bottle" as const,
          strength: "20mg/5ml",
          prescriptionRequired: false,
          price: 65,
          costPrice: 30,
          isActive: true,
        },
      ];

      let index = 0;
      const brandKeys = Object.keys(brandMap);

      for (const med of meds) {
        // Clinically assign a brand or fallback to random
        let brandName = "GSK";

        if (med.categoryId === catMap["Analgesic"])
          brandName = index % 2 === 0 ? "GSK" : "Novartis";
        else if (med.categoryId === catMap["Antibiotic"])
          brandName = index % 2 === 0 ? "GSK" : "Pfizer";
        else if (med.categoryId === catMap["Antihistamine"])
          brandName = index % 2 === 0 ? "GSK" : "Pfizer";
        else if (med.categoryId === catMap["Supplements"])
          brandName = index % 2 === 0 ? "Abbott" : "Pfizer";
        else if (med.categoryId === catMap["Antidiabetic"])
          brandName = index % 2 === 0 ? "Sun Pharma" : "Novartis";
        else if (med.categoryId === catMap["Antihypertensive"])
          brandName = index % 2 === 0 ? "Sun Pharma" : "Torrent";
        else if (med.categoryId === catMap["Cardiovascular"])
          brandName = index % 2 === 0 ? "Lupin" : "Sun Pharma";
        else if (med.categoryId === catMap["Gastrointestinal"])
          brandName = index % 2 === 0 ? "Alkem" : "NPL";
        else if (med.categoryId === catMap["Respiratory"]) brandName = "Cipla";
        else if (med.categoryId === catMap["Dermatological"])
          brandName = index % 2 === 0 ? "Pfizer" : "Alkem";
        else if (med.categoryId === catMap["Pediatric"]) brandName = "NPL";

        const brandId =
          brandMap[brandName] || brandKeys[index % brandKeys.length];

        const medicineId = await this.createMedicine({
          ...med,
          brandId,
          manufacturer: brandName,
          clinicId,
          branchId: branchId || "",
          createdBy: userId,
        });

        // Determine a realistic stock count (make 5 items low stock, others high stock)
        const isLowStockItem = index < 5;
        const currentStock = isLowStockItem
          ? Math.floor(3 + Math.random() * 6)
          : Math.floor(100 + Math.random() * 150);

        // Generate a future expiry date (e.g. 1 to 2 years from now)
        const futureExpiry = new Date();

        futureExpiry.setMonth(
          futureExpiry.getMonth() + Math.floor(12 + Math.random() * 12),
        );

        const seededBatchNumber =
          "B" + Math.floor(100000 + Math.random() * 900000);

        // Create Stock Record
        await this.createMedicineStock({
          medicineId,
          currentStock,
          schemeStock: 0,
          minimumStock: 10,
          reorderLevel: 20,
          clinicId,
          branchId: branchId || "",
          updatedBy: userId,
          batchNumber: seededBatchNumber,
          expiryDate: futureExpiry,
          costPrice: med.costPrice,
          salePrice: med.price,
        });

        // Create Stock Transaction for Audit Trail
        await this.createStockTransaction({
          medicineId,
          type: "purchase" as const,
          quantity: currentStock,
          previousStock: 0,
          newStock: currentStock,
          batchNumber: seededBatchNumber,
          expiryDate: futureExpiry,
          costPrice: med.costPrice,
          salePrice: med.price,
          clinicId,
          branchId: branchId || "",
          createdBy: userId,
        });

        index++;
      }
    } catch (error) {
      console.error("Error seeding medicines:", error);
      throw error;
    }
  },
};

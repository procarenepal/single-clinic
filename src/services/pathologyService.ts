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
import {
  PathologyTest,
  PathologyCategory,
  PathologyUnit,
  PathologyParameter,
  PathologyTestType,
} from "../types/models";

import { cacheService } from "./cacheService";
import { resolveClinicId } from "./currentClinic";

const PATHOLOGY_TESTS_COLLECTION = "pathologyTests";
const PATHOLOGY_CATEGORIES_COLLECTION = "pathologyCategories";
const PATHOLOGY_UNITS_COLLECTION = "pathologyUnits";
const PATHOLOGY_PARAMETERS_COLLECTION = "pathologyParameters";
const PATHOLOGY_TEST_TYPES_COLLECTION = "pathologyTestTypes";

// Per-clinic list-cache entity keys for the pathology CATALOGUE (the static
// configuration staff rarely change under each other). Deliberately no key
// for pathologyTests: that collection holds per-patient test records with
// results, sample numbers and technician assignments — transactional data
// that must stay live (a result entered on one workstation has to show up
// on the next without waiting out a TTL).
const CACHE_PATHOLOGY_CATEGORIES = "pathology_categories";
const CACHE_PATHOLOGY_UNITS = "pathology_units";
const CACHE_PATHOLOGY_PARAMETERS = "pathology_parameters";
const CACHE_PATHOLOGY_TEST_TYPES = "pathology_test_types";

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
 * Cache entries round-trip through localStorage as JSON, so on a cold page
 * load the Date fields the getters build via `.toDate()` come back as ISO
 * strings. This rebuilds them so a cache hit has the same shape as a fresh
 * fetch. Catalogue items only carry createdAt/updatedAt as Dates.
 */
function reviveCatalogueDates<T extends { createdAt?: Date; updatedAt?: Date }>(
  item: T,
): T {
  return {
    ...item,
    createdAt: toDateOrUndefined(item.createdAt),
    updatedAt: toDateOrUndefined(item.updatedAt),
  };
}

function toDateOrUndefined(value: unknown): Date | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(value as string | number);

  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/**
 * Read a catalogue document's clinicId so an id-only write (update/delete)
 * knows which clinic's cached list to drop. Returns undefined on a miss or
 * read failure — the caller falls back to the current clinic.
 */
async function readDocClinicId(
  collectionName: string,
  id: string,
): Promise<string | undefined> {
  try {
    const snap = await getDoc(doc(db, collectionName, id));

    return snap.exists()
      ? (snap.data().clinicId as string | undefined)
      : undefined;
  } catch (error) {
    console.warn(
      `Could not read ${collectionName}/${id} to resolve clinicId for cache invalidation:`,
      error,
    );

    return undefined;
  }
}

/**
 * Drop the cached list for `entity` in every clinic a write could have
 * touched. Falls back to the current clinic (single-clinic deployment) when
 * no clinicId could be determined from the write or the document.
 */
function invalidateCatalogue(
  entity: string,
  ...clinicIds: Array<string | null | undefined>
): void {
  const targets = new Set<string>();

  clinicIds.forEach((clinicId) => {
    if (clinicId) targets.add(clinicId);
  });

  if (targets.size === 0) {
    const fallback = resolveClinicId(undefined);

    if (fallback) targets.add(fallback);
  }

  targets.forEach((clinicId) =>
    cacheService.invalidateClinicList(entity, clinicId),
  );
}

/**
 * Service for managing pathology data
 */
export const pathologyService = {
  // ============= PATHOLOGY TESTS =============

  /**
   * Get all pathology tests for a specific clinic
   * Note: patientId is now optional, patientName is required
   */
  async getTestsByClinic(
    clinicId: string,
  ): Promise<PathologyTest[]> {
    try {
      const testsRef = collection(db, PATHOLOGY_TESTS_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(testsRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const tests: PathologyTest[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        tests.push({
          id: doc.id,
          ...data,
          // Ensure patientId is optional (may not exist in older records)
          patientId: data.patientId || undefined,
          // Ensure patientName exists (required field)
          patientName: data.patientName || "Unknown",
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyTest);
      });

      // Sort by createdAt descending in memory to avoid index error
      return tests.sort((a, b) => {
        const dateA = a.createdAt?.getTime() || 0;
        const dateB = b.createdAt?.getTime() || 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting pathology tests by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a pathology test by ID
   */
  async getTestById(id: string): Promise<PathologyTest | null> {
    try {
      const docRef = doc(db, PATHOLOGY_TESTS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyTest;
      }

      return null;
    } catch (error) {
      console.error("Error getting pathology test by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new pathology test
   */
  async createTest(
    testData: Omit<PathologyTest, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const testsRef = collection(db, PATHOLOGY_TESTS_COLLECTION);

      const now = Timestamp.now();
      const data = removeUndefinedFields({
        ...testData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(testsRef, data);

      console.log("Pathology test created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating pathology test:", error);
      throw error;
    }
  },

  /**
   * Update a pathology test
   */
  async updateTest(
    id: string,
    updates: Partial<Omit<PathologyTest, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_TESTS_COLLECTION, id);
      const now = Timestamp.now();

      const data = removeUndefinedFields({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, data);

      console.log("Pathology test updated successfully");
    } catch (error) {
      console.error("Error updating pathology test:", error);
      throw error;
    }
  },

  /**
   * Delete a pathology test (soft delete)
   */
  async deleteTest(id: string): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_TESTS_COLLECTION, id);
      const now = Timestamp.now();

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      console.log("Pathology test deleted successfully");
    } catch (error) {
      console.error("Error deleting pathology test:", error);
      throw error;
    }
  },

  // ============= PATHOLOGY CATEGORIES =============

  /**
   * Get all pathology categories for a specific clinic
   */
  async getCategoriesByClinic(
    clinicId: string,
  ): Promise<PathologyCategory[]> {
    try {
      const cached = cacheService.getClinicList<PathologyCategory>(
        CACHE_PATHOLOGY_CATEGORIES,
        clinicId,
        reviveCatalogueDates,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the same fix and rationale.
      if (cached && cached.length > 0) return cached;

      const categoriesRef = collection(db, PATHOLOGY_CATEGORIES_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(categoriesRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const categories: PathologyCategory[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        categories.push({
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyCategory);
      });

      // Sort by name ascending in memory
      categories.sort((a, b) => a.name.localeCompare(b.name));

      cacheService.setClinicList(
        CACHE_PATHOLOGY_CATEGORIES,
        clinicId,
        categories,
      );

      return categories;
    } catch (error) {
      console.error("Error getting pathology categories by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a pathology category by ID
   */
  async getCategoryById(id: string): Promise<PathologyCategory | null> {
    try {
      const docRef = doc(db, PATHOLOGY_CATEGORIES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyCategory;
      }

      return null;
    } catch (error) {
      console.error("Error getting pathology category by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new pathology category
   */
  async createCategory(
    categoryData: Omit<PathologyCategory, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const categoriesRef = collection(db, PATHOLOGY_CATEGORIES_COLLECTION);

      const now = Timestamp.now();
      const data = removeUndefinedFields({
        ...categoryData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(categoriesRef, data);

      invalidateCatalogue(CACHE_PATHOLOGY_CATEGORIES, categoryData.clinicId);

      console.log("Pathology category created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating pathology category:", error);
      throw error;
    }
  },

  /**
   * Update a pathology category
   */
  async updateCategory(
    id: string,
    updates: Partial<Omit<PathologyCategory, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_CATEGORIES_COLLECTION, id);
      const now = Timestamp.now();
      const existingClinicId = await readDocClinicId(
        PATHOLOGY_CATEGORIES_COLLECTION,
        id,
      );

      const data = removeUndefinedFields({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, data);

      invalidateCatalogue(
        CACHE_PATHOLOGY_CATEGORIES,
        existingClinicId,
        updates.clinicId,
      );

      console.log("Pathology category updated successfully");
    } catch (error) {
      console.error("Error updating pathology category:", error);
      throw error;
    }
  },

  /**
   * Delete a pathology category (soft delete)
   */
  async deleteCategory(id: string): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_CATEGORIES_COLLECTION, id);
      const now = Timestamp.now();
      const clinicId = await readDocClinicId(
        PATHOLOGY_CATEGORIES_COLLECTION,
        id,
      );

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      invalidateCatalogue(CACHE_PATHOLOGY_CATEGORIES, clinicId);

      console.log("Pathology category deleted successfully");
    } catch (error) {
      console.error("Error deleting pathology category:", error);
      throw error;
    }
  },

  // ============= PATHOLOGY UNITS =============

  /**
   * Get all pathology units for a specific clinic
   */
  async getUnitsByClinic(
    clinicId: string,
  ): Promise<PathologyUnit[]> {
    try {
      const cached = cacheService.getClinicList<PathologyUnit>(
        CACHE_PATHOLOGY_UNITS,
        clinicId,
        reviveCatalogueDates,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the same fix and rationale.
      if (cached && cached.length > 0) return cached;

      const unitsRef = collection(db, PATHOLOGY_UNITS_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(unitsRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const units: PathologyUnit[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        units.push({
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyUnit);
      });

      // Sort by name ascending in memory
      units.sort((a, b) => a.name.localeCompare(b.name));

      cacheService.setClinicList(CACHE_PATHOLOGY_UNITS, clinicId, units);

      return units;
    } catch (error) {
      console.error("Error getting pathology units by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a pathology unit by ID
   */
  async getUnitById(id: string): Promise<PathologyUnit | null> {
    try {
      const docRef = doc(db, PATHOLOGY_UNITS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyUnit;
      }

      return null;
    } catch (error) {
      console.error("Error getting pathology unit by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new pathology unit
   */
  async createUnit(
    unitData: Omit<PathologyUnit, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const unitsRef = collection(db, PATHOLOGY_UNITS_COLLECTION);

      const now = Timestamp.now();
      const data = removeUndefinedFields({
        ...unitData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(unitsRef, data);

      invalidateCatalogue(CACHE_PATHOLOGY_UNITS, unitData.clinicId);

      console.log("Pathology unit created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating pathology unit:", error);
      throw error;
    }
  },

  /**
   * Update a pathology unit
   */
  async updateUnit(
    id: string,
    updates: Partial<Omit<PathologyUnit, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_UNITS_COLLECTION, id);
      const now = Timestamp.now();
      const existingClinicId = await readDocClinicId(
        PATHOLOGY_UNITS_COLLECTION,
        id,
      );

      const data = removeUndefinedFields({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, data);

      invalidateCatalogue(
        CACHE_PATHOLOGY_UNITS,
        existingClinicId,
        updates.clinicId,
      );

      console.log("Pathology unit updated successfully");
    } catch (error) {
      console.error("Error updating pathology unit:", error);
      throw error;
    }
  },

  /**
   * Delete a pathology unit (soft delete)
   */
  async deleteUnit(id: string): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_UNITS_COLLECTION, id);
      const now = Timestamp.now();
      const clinicId = await readDocClinicId(PATHOLOGY_UNITS_COLLECTION, id);

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      invalidateCatalogue(CACHE_PATHOLOGY_UNITS, clinicId);

      console.log("Pathology unit deleted successfully");
    } catch (error) {
      console.error("Error deleting pathology unit:", error);
      throw error;
    }
  },

  // ============= PATHOLOGY PARAMETERS =============

  /**
   * Get all pathology parameters for a specific clinic
   */
  async getParametersByClinic(
    clinicId: string,
  ): Promise<PathologyParameter[]> {
    try {
      const cached = cacheService.getClinicList<PathologyParameter>(
        CACHE_PATHOLOGY_PARAMETERS,
        clinicId,
        reviveCatalogueDates,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the same fix and rationale.
      if (cached && cached.length > 0) return cached;

      const parametersRef = collection(db, PATHOLOGY_PARAMETERS_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(parametersRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const parameters: PathologyParameter[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        parameters.push({
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyParameter);
      });

      // Sort by name ascending in memory
      parameters.sort((a, b) => a.name.localeCompare(b.name));

      cacheService.setClinicList(
        CACHE_PATHOLOGY_PARAMETERS,
        clinicId,
        parameters,
      );

      return parameters;
    } catch (error) {
      console.error("Error getting pathology parameters by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a pathology parameter by ID
   */
  async getParameterById(id: string): Promise<PathologyParameter | null> {
    try {
      const docRef = doc(db, PATHOLOGY_PARAMETERS_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyParameter;
      }

      return null;
    } catch (error) {
      console.error("Error getting pathology parameter by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new pathology parameter
   */
  async createParameter(
    parameterData: Omit<PathologyParameter, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const parametersRef = collection(db, PATHOLOGY_PARAMETERS_COLLECTION);

      const now = Timestamp.now();
      const data = removeUndefinedFields({
        ...parameterData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(parametersRef, data);

      invalidateCatalogue(CACHE_PATHOLOGY_PARAMETERS, parameterData.clinicId);

      console.log("Pathology parameter created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating pathology parameter:", error);
      throw error;
    }
  },

  /**
   * Update a pathology parameter
   */
  async updateParameter(
    id: string,
    updates: Partial<
      Omit<PathologyParameter, "id" | "createdAt" | "updatedAt">
    >,
  ): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_PARAMETERS_COLLECTION, id);
      const now = Timestamp.now();
      const existingClinicId = await readDocClinicId(
        PATHOLOGY_PARAMETERS_COLLECTION,
        id,
      );

      const data = removeUndefinedFields({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, data);

      invalidateCatalogue(
        CACHE_PATHOLOGY_PARAMETERS,
        existingClinicId,
        updates.clinicId,
      );

      console.log("Pathology parameter updated successfully");
    } catch (error) {
      console.error("Error updating pathology parameter:", error);
      throw error;
    }
  },

  /**
   * Delete a pathology parameter (soft delete)
   */
  async deleteParameter(id: string): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_PARAMETERS_COLLECTION, id);
      const now = Timestamp.now();
      const clinicId = await readDocClinicId(
        PATHOLOGY_PARAMETERS_COLLECTION,
        id,
      );

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      invalidateCatalogue(CACHE_PATHOLOGY_PARAMETERS, clinicId);

      console.log("Pathology parameter deleted successfully");
    } catch (error) {
      console.error("Error deleting pathology parameter:", error);
      throw error;
    }
  },

  // ============= PATHOLOGY TEST TYPES =============

  /**
   * Get all pathology test types for a specific clinic
   */
  async getTestTypesByClinic(
    clinicId: string,
  ): Promise<PathologyTestType[]> {
    try {
      const cached = cacheService.getClinicList<PathologyTestType>(
        CACHE_PATHOLOGY_TEST_TYPES,
        clinicId,
        reviveCatalogueDates,
      );

      // An empty array is deliberately NOT treated as a cache hit — see
      // patientService.getPatientsByClinic for the same fix and rationale.
      if (cached && cached.length > 0) return cached;

      const testTypesRef = collection(db, PATHOLOGY_TEST_TYPES_COLLECTION);
      const constraints: any[] = [
        where("isActive", "==", true),
        where("clinicId", "==", clinicId),
      ];

      const q = query(testTypesRef, ...constraints);

      const querySnapshot = await getDocs(q);
      const testTypes: PathologyTestType[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        testTypes.push({
          id: doc.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyTestType);
      });

      // Sort by name ascending in memory
      testTypes.sort((a, b) => a.name.localeCompare(b.name));

      cacheService.setClinicList(
        CACHE_PATHOLOGY_TEST_TYPES,
        clinicId,
        testTypes,
      );

      return testTypes;
    } catch (error) {
      console.error("Error getting pathology test types by clinic:", error);
      throw error;
    }
  },

  /**
   * Get a pathology test type by ID
   */
  async getTestTypeById(id: string): Promise<PathologyTestType | null> {
    try {
      const docRef = doc(db, PATHOLOGY_TEST_TYPES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PathologyTestType;
      }

      return null;
    } catch (error) {
      console.error("Error getting pathology test type by ID:", error);
      throw error;
    }
  },

  /**
   * Create a new pathology test type
   */
  async createTestType(
    testTypeData: Omit<PathologyTestType, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const testTypesRef = collection(db, PATHOLOGY_TEST_TYPES_COLLECTION);

      const now = Timestamp.now();
      const data = removeUndefinedFields({
        ...testTypeData,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      const docRef = await addDoc(testTypesRef, data);

      invalidateCatalogue(CACHE_PATHOLOGY_TEST_TYPES, testTypeData.clinicId);

      console.log("Pathology test type created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating pathology test type:", error);
      throw error;
    }
  },

  /**
   * Update a pathology test type
   */
  async updateTestType(
    id: string,
    updates: Partial<Omit<PathologyTestType, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_TEST_TYPES_COLLECTION, id);
      const now = Timestamp.now();
      const existingClinicId = await readDocClinicId(
        PATHOLOGY_TEST_TYPES_COLLECTION,
        id,
      );

      const data = removeUndefinedFields({
        ...updates,
        updatedAt: now,
      });

      await updateDoc(docRef, data);

      invalidateCatalogue(
        CACHE_PATHOLOGY_TEST_TYPES,
        existingClinicId,
        updates.clinicId,
      );

      console.log("Pathology test type updated successfully");
    } catch (error) {
      console.error("Error updating pathology test type:", error);
      throw error;
    }
  },

  /**
   * Delete a pathology test type (soft delete)
   */
  async deleteTestType(id: string): Promise<void> {
    try {
      const docRef = doc(db, PATHOLOGY_TEST_TYPES_COLLECTION, id);
      const now = Timestamp.now();
      const clinicId = await readDocClinicId(
        PATHOLOGY_TEST_TYPES_COLLECTION,
        id,
      );

      await updateDoc(docRef, {
        isActive: false,
        updatedAt: now,
      });

      invalidateCatalogue(CACHE_PATHOLOGY_TEST_TYPES, clinicId);

      console.log("Pathology test type deleted successfully");
    } catch (error) {
      console.error("Error deleting pathology test type:", error);
      throw error;
    }
  },
};

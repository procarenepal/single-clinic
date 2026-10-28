import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  getDocs,
  getDoc,
  serverTimestamp,
} from "firebase/firestore";

import { db } from "@/config/firebase";
import { LeaveType } from "@/types/models";
import { resolveClinicId } from "./currentClinic";
import { cacheService } from "./cacheService";

const LEAVE_TYPES_COL = "leaveTypes";

// Cache entity key (cacheService.getClinicList / setClinicList /
// invalidateClinicList). Leave types are seeded-once catalogue data.
const LEAVE_TYPES_CACHE_ENTITY = "leave_types";

function mapLeaveType(docId: string, data: any): LeaveType {
  return {
    ...data,
    id: docId,
    createdAt: data.createdAt?.toDate ? data.createdAt.toDate() : new Date(),
    updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate() : new Date(),
  } as LeaveType;
}

/**
 * Cache entries persist to localStorage as JSON, so on a cold page load the
 * Date fields come back as ISO strings. Rebuilds exactly the fields
 * mapLeaveType converts, so a cache hit has the same shape as a fresh fetch.
 */
function reviveLeaveType(type: LeaveType): LeaveType {
  return {
    ...type,
    createdAt: new Date(type.createdAt),
    updatedAt: new Date(type.updatedAt),
  };
}

function invalidateLeaveTypes(clinicId: string | null | undefined): void {
  if (clinicId) {
    cacheService.invalidateClinicList(LEAVE_TYPES_CACHE_ENTITY, clinicId);
  }
}

/**
 * The clinic a leave type belongs to, for writes that only receive the doc
 * id but must invalidate that clinic's cached list. Reads the doc; falls back
 * to the signed-in clinic (single-clinic deployment, so that is the right
 * answer whenever the read is unavailable or the doc has no clinicId).
 */
async function clinicIdOfLeaveType(id: string): Promise<string | null> {
  try {
    const snap = await getDoc(doc(db, LEAVE_TYPES_COL, id));
    const clinicId = snap.exists() ? snap.data()?.clinicId : undefined;

    return resolveClinicId(typeof clinicId === "string" ? clinicId : undefined);
  } catch {
    return resolveClinicId(undefined);
  }
}

export const leaveTypeService = {
  async getLeaveTypes(clinicId: string): Promise<LeaveType[]> {
    // Bug fix: this previously queried the collection with no clinicId
    // filter at all, so any clinic saw every clinic's leave types (and the
    // "seed defaults if empty" check only ever fired for the very first
    // clinic ever created — after that, the global collection was never
    // empty, so no other clinic got its own defaults).
    const cached = cacheService.getClinicList<LeaveType>(
      LEAVE_TYPES_CACHE_ENTITY,
      clinicId,
      reviveLeaveType,
    );

    // An empty array is deliberately NOT treated as a cache hit — see
    // patientService.getPatientsByClinic for the rationale.
    if (cached && cached.length > 0) return cached;

    const q = query(
      collection(db, LEAVE_TYPES_COL),
      where("clinicId", "==", clinicId),
    );
    const snap = await getDocs(q);

    // Default leaves if none exist for this clinic specifically. Seeding is
    // a write and returns placeholder dates (serverTimestamp has no value
    // client-side yet), so its result is deliberately not cached - the next
    // read caches the real documents.
    if (snap.empty) {
      return this.seedDefaultLeaveTypes(clinicId);
    }

    const types = snap.docs.map((d) => mapLeaveType(d.id, d.data()));

    cacheService.setClinicList(LEAVE_TYPES_CACHE_ENTITY, clinicId, types);

    return types;
  },

  async seedDefaultLeaveTypes(clinicId: string): Promise<LeaveType[]> {
    const defaultTypes = [
      {
        name: "Annual Leave",
        defaultDays: 18,
        color: "bg-blue-500",
        isPaid: true,
      },
      {
        name: "Sick Leave",
        defaultDays: 12,
        color: "bg-rose-500",
        isPaid: true,
      },
      {
        name: "Casual Leave",
        defaultDays: 6,
        color: "bg-violet-500",
        isPaid: true,
      },
      {
        name: "Maternity Leave",
        defaultDays: 90,
        color: "bg-pink-500",
        isPaid: true,
      },
      {
        name: "Paternity Leave",
        defaultDays: 10,
        color: "bg-sky-500",
        isPaid: true,
      },
    ];

    const types: LeaveType[] = [];

    for (const dt of defaultTypes) {
      const typeData = {
        clinicId,
        ...dt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const docRef = await addDoc(collection(db, LEAVE_TYPES_COL), typeData);

      types.push(mapLeaveType(docRef.id, typeData));
    }

    invalidateLeaveTypes(resolveClinicId(clinicId));

    return types;
  },

  async addLeaveType(
    data: Omit<LeaveType, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    const docRef = await addDoc(collection(db, LEAVE_TYPES_COL), {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    invalidateLeaveTypes(resolveClinicId(data.clinicId));

    return docRef.id;
  },

  async updateLeaveType(
    id: string,
    updates: Partial<Omit<LeaveType, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    const ref = doc(db, LEAVE_TYPES_COL, id);

    await updateDoc(ref, {
      ...updates,
      updatedAt: serverTimestamp(),
    });

    invalidateLeaveTypes(
      updates.clinicId || (await clinicIdOfLeaveType(id)),
    );
  },

  async deleteLeaveType(id: string): Promise<void> {
    const ref = doc(db, LEAVE_TYPES_COL, id);

    // Resolve the clinic before the doc is gone, so its cached list can be
    // invalidated afterwards.
    const clinicId = await clinicIdOfLeaveType(id);

    // Staff leave-balance assignments store leaveTypeId, looked up live
    // against the current leaveTypes list (hr/index.tsx) — a hard delete
    // here orphans those references: the balance-management UI filters
    // against the now-shrunk leaveTypes list, so an orphaned assignment
    // becomes unmanageable from that screen while still silently counting
    // toward the employee's leave entitlement. assignments is an array
    // field, so this has to be checked client-side rather than queried —
    // an acceptable cost for a rare admin action, not a hot path.
    if (clinicId) {
      const balancesSnap = await getDocs(
        query(collection(db, "leaveBalances"), where("clinicId", "==", clinicId)),
      );
      const stillReferenced = balancesSnap.docs.some((d) =>
        (d.data().assignments || []).some((a: any) => a.leaveTypeId === id),
      );

      if (stillReferenced) {
        throw new Error(
          "This leave type is still assigned to one or more staff members' leave balances. Remove those assignments first, or leave this type in place.",
        );
      }
    }

    await deleteDoc(ref);

    invalidateLeaveTypes(clinicId);
  },
};

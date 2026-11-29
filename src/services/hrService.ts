import {
  collection,
  addDoc,
  updateDoc,
  doc,
  query,
  where,
  getDocs,
  serverTimestamp,
  Timestamp,
  getDoc,
  QueryDocumentSnapshot,
  DocumentData,
} from "firebase/firestore";

import { db } from "@/config/firebase";
import { StaffMember, StaffAttendance, ClinicHoliday } from "@/types/models";
import { parseLocalDate } from "@/utils/localDate";
import { resolveClinicId } from "./currentClinic";
import { cacheService } from "./cacheService";

const STAFF_COLLECTION = "staff";
const ATTENDANCE_COLLECTION = "staff_attendance";
const HOLIDAY_COLLECTION = "clinic_holidays";

// Cache entity keys (cacheService.getClinicList / setClinicList /
// invalidateClinicList). Only the two catalogue lists are cached - the staff
// roster and the holiday calendar. Attendance is transactional and stays live.
const STAFF_CACHE_ENTITY = "staff";
const HOLIDAY_CACHE_ENTITY = "holidays";

/**
 * Cache entries persist to localStorage as JSON, so on a cold page load the
 * Date fields come back as ISO strings. Each reviver rebuilds exactly the
 * fields its getter converts from Firestore Timestamps, so a cache hit has
 * the same shape as a fresh fetch.
 */
function reviveStaffMember(staff: StaffMember): StaffMember {
  return {
    ...staff,
    joiningDate: new Date(staff.joiningDate),
    createdAt: new Date(staff.createdAt),
    updatedAt: new Date(staff.updatedAt),
  };
}

function reviveHoliday(holiday: ClinicHoliday): ClinicHoliday {
  return { ...holiday, date: new Date(holiday.date) };
}

/**
 * The clinic a staff/holiday doc belongs to, for writes that only receive the
 * doc id but must invalidate that clinic's cached list. Reads the doc; falls
 * back to the signed-in clinic (single-clinic deployment, so that is the
 * right answer whenever the read is unavailable or the doc has no clinicId).
 */
async function clinicIdOfDoc(
  collectionName: string,
  id: string,
): Promise<string | null> {
  try {
    const snap = await getDoc(doc(db, collectionName, id));
    const clinicId = snap.exists() ? snap.data()?.clinicId : undefined;

    return resolveClinicId(typeof clinicId === "string" ? clinicId : undefined);
  } catch {
    return resolveClinicId(undefined);
  }
}

export const hrService = {
  // --- Staff Operations ---

  async createStaff(
    staff: Omit<StaffMember, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    const docRef = await addDoc(collection(db, STAFF_COLLECTION), {
      ...staff,
      joiningDate: Timestamp.fromDate(parseLocalDate(staff.joiningDate)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const clinicId = resolveClinicId(staff.clinicId);

    if (clinicId) {
      cacheService.invalidateClinicList(STAFF_CACHE_ENTITY, clinicId);

      const { auditLogService } = await import("./auditLogService");

      auditLogService
        .logEvent("staff_created", clinicId, {
          staffId: docRef.id,
          name: staff.name,
          role: staff.role,
          salary: staff.salary,
        })
        .catch((err) => console.error("Failed to log staff creation:", err));
    }

    return docRef.id;
  },

  async updateStaff(id: string, staff: Partial<StaffMember>): Promise<void> {
    const docRef = doc(db, STAFF_COLLECTION, id);
    const updateData: any = { ...staff, updatedAt: serverTimestamp() };

    if (staff.joiningDate) {
      updateData.joiningDate = Timestamp.fromDate(parseLocalDate(staff.joiningDate));
    }

    await updateDoc(docRef, updateData);

    const clinicId =
      staff.clinicId || (await clinicIdOfDoc(STAFF_COLLECTION, id));

    if (clinicId) {
      cacheService.invalidateClinicList(STAFF_CACHE_ENTITY, clinicId);

      // Covers exactly the sensitive-action list the audit flagged as
      // unlogged: who edited a staff member's salary, role, or status
      // (incl. setting it to "resigned"), and when — previously nothing
      // recorded this anywhere.
      const { auditLogService } = await import("./auditLogService");

      auditLogService
        .logEvent("staff_updated", clinicId, {
          staffId: id,
          changes: Object.keys(staff),
          role: staff.role,
          status: staff.status,
          salary: staff.salary,
        })
        .catch((err) => console.error("Failed to log staff update:", err));
    }
  },

  async getStaffByClinic(
    clinicId: string,
  ): Promise<StaffMember[]> {
    const cached = cacheService.getClinicList<StaffMember>(
      STAFF_CACHE_ENTITY,
      clinicId,
      reviveStaffMember,
    );

    // An empty array is deliberately NOT treated as a cache hit — see
    // patientService.getPatientsByClinic / doctorService.getDoctors for the
    // rationale (a transient empty read must not be frozen for the TTL).
    if (cached && cached.length > 0) return cached;

    const q = query(
      collection(db, STAFF_COLLECTION),
      where("clinicId", "==", clinicId),
    );

    const querySnapshot = await getDocs(q);
    const staff = querySnapshot.docs.map((doc) => {
      const data = doc.data();

      return {
        ...data,
        id: doc.id,
        joiningDate: data.joiningDate?.toDate
          ? data.joiningDate.toDate()
          : parseLocalDate(data.joiningDate),
        createdAt: data.createdAt?.toDate
          ? data.createdAt.toDate()
          : new Date(data.createdAt),
        updatedAt: data.updatedAt?.toDate
          ? data.updatedAt.toDate()
          : new Date(data.updatedAt),
      } as StaffMember;
    });

    // Sort in-memory to avoid needing a Firestore composite index
    const sorted = staff.sort((a, b) => a.name.localeCompare(b.name));

    cacheService.setClinicList(STAFF_CACHE_ENTITY, clinicId, sorted);

    return sorted;
  },

  // --- Attendance Operations ---

  async markAttendance(
    attendance: Omit<StaffAttendance, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    // Fetch attendance for this staff member to check for duplicates
    const q = query(
      collection(db, ATTENDANCE_COLLECTION),
      where("staffId", "==", attendance.staffId),
      // Required for Firestore to authorise the read (see currentClinic.ts).
      where("clinicId", "==", resolveClinicId(attendance.clinicId)),
    );

    const startOfDay = parseLocalDate(attendance.date);

    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = parseLocalDate(attendance.date);

    endOfDay.setHours(23, 59, 59, 999);

    const querySnapshot = await getDocs(q);
    const existingDoc = querySnapshot.docs.find((doc) => {
      const date = doc.data().date?.toDate
        ? doc.data().date.toDate()
        : parseLocalDate(doc.data().date);

      return date >= startOfDay && date <= endOfDay;
    });

    if (existingDoc) {
      const existingId = existingDoc.id;
      const docRef = doc(db, ATTENDANCE_COLLECTION, existingId);

      await updateDoc(docRef, {
        ...attendance,
        date: Timestamp.fromDate(parseLocalDate(attendance.date)),
        checkIn: attendance.checkIn
          ? Timestamp.fromDate(new Date(attendance.checkIn))
          : null,
        checkOut: attendance.checkOut
          ? Timestamp.fromDate(new Date(attendance.checkOut))
          : null,
        updatedAt: serverTimestamp(),
      });

      return existingId;
    }

    const docRef = await addDoc(collection(db, ATTENDANCE_COLLECTION), {
      ...attendance,
      date: Timestamp.fromDate(parseLocalDate(attendance.date)),
      checkIn: attendance.checkIn
        ? Timestamp.fromDate(new Date(attendance.checkIn))
        : null,
      checkOut: attendance.checkOut
        ? Timestamp.fromDate(new Date(attendance.checkOut))
        : null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return docRef.id;
  },

  async getAttendanceByDate(
    clinicId: string,
    date: Date,
  ): Promise<StaffAttendance[]> {
    const startOfDay = new Date(date);

    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);

    endOfDay.setHours(23, 59, 59, 999);

    return this.getAttendanceByRange(clinicId, startOfDay, endOfDay);
  },

  async getAttendanceByRange(
    clinicId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<StaffAttendance[]> {
    const mapDoc = (
      docSnap: QueryDocumentSnapshot<DocumentData>,
    ): StaffAttendance => {
      const data = docSnap.data();

      return {
        ...data,
        id: docSnap.id,
        date: data.date?.toDate ? data.date.toDate() : parseLocalDate(data.date),
        checkIn: data.checkIn?.toDate
          ? data.checkIn.toDate()
          : data.checkIn
            ? new Date(data.checkIn)
            : null,
        checkOut: data.checkOut?.toDate
          ? data.checkOut.toDate()
          : data.checkOut
            ? new Date(data.checkOut)
            : null,
        createdAt: data.createdAt?.toDate
          ? data.createdAt.toDate()
          : new Date(data.createdAt),
        updatedAt: data.updatedAt?.toDate
          ? data.updatedAt.toDate()
          : new Date(data.updatedAt),
      } as StaffAttendance;
    };

    // `date` is always written as a Timestamp (markAttendance/updateAttendance
    // both do Timestamp.fromDate — no legacy string-date rows in this
    // collection), so a server-side range on it is safe. The caller's own
    // startDate/endDate used to be accepted and then silently ignored by the
    // query, downloading every attendance record the clinic has ever logged
    // on every call — HR's own page loads a 5-YEAR window on every mount.
    //
    // Tries the bounded query first; if the composite index
    // (clinicId ASC, date ASC — see firestore.indexes.json) isn't live yet,
    // falls back to the exact previous behaviour (fetch all + filter in
    // memory) rather than throwing, same pattern as
    // auditLogService.getClinicLogs's index-missing fallback.
    try {
      const boundedSnapshot = await getDocs(
        query(
          collection(db, ATTENDANCE_COLLECTION),
          where("clinicId", "==", clinicId),
          where("date", ">=", Timestamp.fromDate(startDate)),
          where("date", "<=", Timestamp.fromDate(endDate)),
        ),
      );

      return boundedSnapshot.docs.map(mapDoc);
    } catch (error: any) {
      if (!error?.message?.includes("requires an index")) throw error;

      console.warn(
        "staff_attendance composite index (clinicId, date) not yet live — falling back to a full-collection fetch. See firestore.indexes.json.",
        error,
      );

      const fallbackSnapshot = await getDocs(
        query(
          collection(db, ATTENDANCE_COLLECTION),
          where("clinicId", "==", clinicId),
        ),
      );
      const attendance = fallbackSnapshot.docs.map(mapDoc);

      return attendance.filter((a) => a.date >= startDate && a.date <= endDate);
    }
  },

  async updateAttendance(
    id: string,
    attendance: Partial<StaffAttendance>,
  ): Promise<void> {
    const docRef = doc(db, ATTENDANCE_COLLECTION, id);
    const updateData: any = { ...attendance, updatedAt: serverTimestamp() };

    if (attendance.date) {
      updateData.date = Timestamp.fromDate(parseLocalDate(attendance.date));
    }
    if (attendance.checkIn) {
      updateData.checkIn = Timestamp.fromDate(new Date(attendance.checkIn));
    }
    if (attendance.checkOut) {
      const checkOutDate = new Date(attendance.checkOut);

      updateData.checkOut = Timestamp.fromDate(checkOutDate);

      // Calculate totalHours if checkIn is available
      if (attendance.checkIn) {
        const checkInDate = new Date(attendance.checkIn);
        const diffMs = checkOutDate.getTime() - checkInDate.getTime();

        updateData.totalHours = parseFloat(
          (diffMs / (1000 * 60 * 60)).toFixed(2),
        );
      } else {
        // Try to fetch current doc to get existing checkIn
        try {
          const docSnap = await getDoc(docRef);

          if (docSnap.exists()) {
            const existingData = docSnap.data();
            const existingCheckIn = existingData.checkIn?.toDate
              ? existingData.checkIn.toDate()
              : existingData.checkIn
                ? new Date(existingData.checkIn)
                : null;

            if (existingCheckIn) {
              const diffMs = checkOutDate.getTime() - existingCheckIn.getTime();

              updateData.totalHours = parseFloat(
                (diffMs / (1000 * 60 * 60)).toFixed(2),
              );
            }
          }
        } catch (e) {
          console.error("Error fetching attendance for hour calculation:", e);
        }
      }
    }

    await updateDoc(docRef, updateData);
  },

  // --- Holiday Operations ---

  async getHolidays(clinicId: string): Promise<ClinicHoliday[]> {
    const cached = cacheService.getClinicList<ClinicHoliday>(
      HOLIDAY_CACHE_ENTITY,
      clinicId,
      reviveHoliday,
    );

    // An empty array is deliberately NOT treated as a cache hit — see
    // patientService.getPatientsByClinic for the rationale.
    if (cached && cached.length > 0) return cached;

    const q = query(
      collection(db, HOLIDAY_COLLECTION),
      where("clinicId", "==", clinicId),
    );
    const querySnapshot = await getDocs(q);

    const holidays = querySnapshot.docs.map((doc) => {
      const data = doc.data();

      return {
        id: doc.id,
        clinicId: data.clinicId || clinicId,
        name: data.name,
        date: data.date?.toDate ? data.date.toDate() : parseLocalDate(data.date),
        type: data.type || "paid",
      };
    });

    cacheService.setClinicList(HOLIDAY_CACHE_ENTITY, clinicId, holidays);

    return holidays;
  },

  async addHoliday(
    clinicId: string,
    name: string,
    date: Date,
    type: "paid" | "unpaid" = "paid",
  ): Promise<string> {
    const docRef = await addDoc(collection(db, HOLIDAY_COLLECTION), {
      clinicId,
      name,
      type,
      date: Timestamp.fromDate(new Date(date)),
      createdAt: serverTimestamp(),
    });

    const scopedClinicId = resolveClinicId(clinicId);

    if (scopedClinicId) {
      cacheService.invalidateClinicList(HOLIDAY_CACHE_ENTITY, scopedClinicId);
    }

    return docRef.id;
  },

  async deleteHoliday(id: string): Promise<void> {
    const { deleteDoc } = await import("firebase/firestore");
    const docRef = doc(db, HOLIDAY_COLLECTION, id);

    // Resolve the clinic before the doc is gone, so its cached holiday list
    // can be invalidated afterwards.
    const clinicId = await clinicIdOfDoc(HOLIDAY_COLLECTION, id);

    await deleteDoc(docRef);

    if (clinicId) {
      cacheService.invalidateClinicList(HOLIDAY_CACHE_ENTITY, clinicId);
    }
  },
};

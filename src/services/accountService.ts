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
  writeBatch,
  runTransaction,
} from "firebase/firestore";

import { db } from "@/config/firebase";
import { AccountBill, Vendor } from "@/types/models";

const BILLS_COLLECTION = "account_bills";
const VENDORS_COLLECTION = "vendors";

// Mirrors paymentApplicationCore's convention — avoids a fully-settled bill
// getting stuck on a tiny floating-point epsilon (e.g. dueAmount: 0.0000001)
// forever showing "Partial" with a stray "Pay Due" button.
const round2 = (n: number) => Math.round(n * 100) / 100;

export const accountService = {
  // --- Bill Operations ---

  async createBill(
    bill: Omit<AccountBill, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    const docRef = await addDoc(collection(db, BILLS_COLLECTION), {
      ...bill,
      billDate: Timestamp.fromDate(new Date(bill.billDate)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("account_bill_created", bill.clinicId, {
        billId: docRef.id,
        billNumber: bill.billNumber,
        vendorName: bill.vendorName,
        category: bill.category,
        totalAmount: bill.totalAmount,
        paidAmount: bill.paidAmount,
      })
      .catch(console.error);

    return docRef.id;
  },

  /**
   * Record a payment against a bill. Reads the bill INSIDE the transaction
   * (not from a possibly-stale caller-held copy) so two staff recording a
   * payment on the same bill around the same time can't silently lose one
   * payment's amount/entry to a last-write-wins race.
   */
  async recordPayment(
    billId: string,
    payment: { amount: number; method: string; recordedBy: string },
  ): Promise<void> {
    const billRef = doc(db, BILLS_COLLECTION, billId);

    const result = await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(billRef);

      if (!snap.exists()) throw new Error("Bill not found.");

      const data = snap.data();
      const dueAmount = round2(data.dueAmount ?? 0);

      if (payment.amount <= 0) {
        throw new Error("Payment amount must be greater than zero.");
      }
      if (payment.amount > dueAmount) {
        throw new Error("Payment cannot exceed due amount.");
      }

      const newPaidAmount = round2((data.paidAmount ?? 0) + payment.amount);
      const newDueAmount = Math.max(0, round2(dueAmount - payment.amount));
      const newStatus = newDueAmount <= 0 ? "paid" : "partial";
      const existingPayments = Array.isArray(data.payments)
        ? data.payments
        : [];

      transaction.update(billRef, {
        paidAmount: newPaidAmount,
        dueAmount: newDueAmount,
        paymentStatus: newStatus,
        payments: [
          ...existingPayments,
          {
            amount: payment.amount,
            method: payment.method,
            date: Timestamp.now(),
            recordedBy: payment.recordedBy,
          },
        ],
        updatedAt: serverTimestamp(),
      });

      return { clinicId: data.clinicId as string, newPaidAmount, newStatus };
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("account_bill_payment_recorded", result.clinicId, {
        billId,
        amount: payment.amount,
        method: payment.method,
        newPaidAmount: result.newPaidAmount,
        newStatus: result.newStatus,
      })
      .catch(console.error);
  },

  /**
   * Correct a bill the IRD-compliant way (Electronic Invoice Procedure 6(ख)/6(ट)):
   * nothing is edited in place or deleted. The corrected bill is saved as a NEW
   * record and the original is marked no longer effective, with who/when/why.
   * Both writes land together or not at all. Returns the new bill's id.
   */
  async correctBill(
    original: AccountBill,
    corrected: Omit<AccountBill, "id" | "createdAt" | "updatedAt">,
    correction: { reason: string; correctedBy: string; correctedByName?: string },
  ): Promise<string> {
    const newRef = doc(collection(db, BILLS_COLLECTION));
    const batch = writeBatch(db);

    batch.set(newRef, {
      ...corrected,
      billDate: Timestamp.fromDate(new Date(corrected.billDate)),
      correctsBillId: original.id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, BILLS_COLLECTION, original.id), {
      isEffective: false,
      correction: {
        reason: correction.reason,
        correctedBy: correction.correctedBy,
        ...(correction.correctedByName && {
          correctedByName: correction.correctedByName,
        }),
        correctedAt: Timestamp.now(),
        replacedByBillId: newRef.id,
        replacedByBillNumber: corrected.billNumber,
      },
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("account_bill_corrected", corrected.clinicId, {
        originalBillId: original.id,
        originalBillNumber: original.billNumber,
        newBillId: newRef.id,
        newBillNumber: corrected.billNumber,
        reason: correction.reason,
      })
      .catch(console.error);

    return newRef.id;
  },

  async updateBill(id: string, bill: Partial<AccountBill>): Promise<void> {
    const docRef = doc(db, BILLS_COLLECTION, id);
    const updateData: any = { ...bill, updatedAt: serverTimestamp() };

    if (bill.billDate) {
      updateData.billDate = Timestamp.fromDate(new Date(bill.billDate));
    }

    await updateDoc(docRef, updateData);
  },

  async getBillsByClinic(
    clinicId: string,
    category?: AccountBill["category"],
  ): Promise<AccountBill[]> {
    // account_bills is shared across appointments/pharmacy/pathology/
    // HR/vendor bills — a caller that only ever cares about one category
    // (e.g. HR only ever needs "salary") can filter server-side instead
    // of pulling the clinic's entire cross-module bill history just to
    // throw most of it away client-side.
    const q = category
      ? query(
          collection(db, BILLS_COLLECTION),
          where("clinicId", "==", clinicId),
          where("category", "==", category),
        )
      : query(
          collection(db, BILLS_COLLECTION),
          where("clinicId", "==", clinicId),
        );

    const querySnapshot = await getDocs(q);
    const bills = querySnapshot.docs.map((doc) => {
      const data = doc.data();

      return {
        id: doc.id,
        ...data,
        billDate: data.billDate?.toDate
          ? data.billDate.toDate()
          : new Date(data.billDate),
        createdAt: data.createdAt?.toDate
          ? data.createdAt.toDate()
          : new Date(data.createdAt),
        updatedAt: data.updatedAt?.toDate
          ? data.updatedAt.toDate()
          : new Date(data.updatedAt),
        ...(Array.isArray(data.payments) && {
          payments: data.payments.map((p: any) => ({
            ...p,
            date: p.date?.toDate ? p.date.toDate() : new Date(p.date),
          })),
        }),
        ...(data.correction && {
          correction: {
            ...data.correction,
            correctedAt: data.correction.correctedAt?.toDate
              ? data.correction.correctedAt.toDate()
              : new Date(data.correction.correctedAt),
          },
        }),
      } as AccountBill;
    });

    // Sort by billDate desc in-memory to avoid composite index requirement
    return bills.sort((a, b) => b.billDate.getTime() - a.billDate.getTime());
  },

  // --- Vendor Operations ---

  async createVendor(
    vendor: Omit<Vendor, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    const docRef = await addDoc(collection(db, VENDORS_COLLECTION), {
      ...vendor,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const { auditLogService } = await import("./auditLogService");

    auditLogService
      .logEvent("vendor_created", vendor.clinicId, {
        vendorId: docRef.id,
        name: vendor.name,
      })
      .catch(console.error);

    return docRef.id;
  },

  async getVendorsByClinic(
    clinicId: string,
  ): Promise<Vendor[]> {
    const q = query(
      collection(db, VENDORS_COLLECTION),
      where("clinicId", "==", clinicId),
    );

    const querySnapshot = await getDocs(q);
    const vendors = querySnapshot.docs.map((doc) => {
      const data = doc.data();

      return {
        id: doc.id,
        ...data,
        createdAt: data.createdAt?.toDate
          ? data.createdAt.toDate()
          : new Date(data.createdAt),
        updatedAt: data.updatedAt?.toDate
          ? data.updatedAt.toDate()
          : new Date(data.updatedAt),
      } as Vendor;
    });

    // Sort by name asc in-memory to avoid composite index requirement
    return vendors.sort((a, b) => a.name.localeCompare(b.name));
  },

  async updateVendor(
    id: string,
    vendor: Partial<Vendor>,
    clinicId?: string,
  ): Promise<void> {
    const docRef = doc(db, VENDORS_COLLECTION, id);

    await updateDoc(docRef, { ...vendor, updatedAt: serverTimestamp() });

    if (clinicId) {
      const { auditLogService } = await import("./auditLogService");

      auditLogService
        .logEvent("vendor_updated", clinicId, { vendorId: id, changes: vendor })
        .catch(console.error);
    }
  },
};

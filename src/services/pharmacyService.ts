import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  Timestamp,
  runTransaction,
  serverTimestamp,
  increment,
} from "firebase/firestore";

import { db } from "../config/firebase";
import {
  MedicinePurchase,
  MedicinePurchaseReturn,
  MedicineUsage,
  PharmacySettings,
  PaymentMethod,
} from "../types/models";
import { calculateTaxInclusiveBreakdown } from "../utils/taxEngine";
import { computeReturnTaxSplit } from "./core/pharmacyReturnTaxCore";
import { formatLocalDate, parseLocalDate } from "../utils/localDate";
import { planStockDeduction } from "./core/stockFefoCore";

const MEDICINE_PURCHASES_COLLECTION = "medicinePurchases";
/**
 * Sales that still have to reach the official MySQL/IRD ledger. An entry is
 * created in the same transaction as the irreversible stock deduction and
 * cleared once the ledger row exists, so a failed sync is a queued job
 * rather than a silently lost filing.
 */
const BILLING_SYNC_OUTBOX_COLLECTION = "billingSyncOutbox";
const MEDICINE_USAGE_COLLECTION = "medicineUsage";
const PHARMACY_SETTINGS_COLLECTION = "pharmacySettings";

/**
 * Service for managing pharmacy operations including purchases, usage tracking, and settings
 */
export const pharmacyService = {
  // =================== MEDICINE PURCHASES ===================

  /**
   * Create a new medicine purchase record. Also decreases stock for medicine
   * items and creates stock transactions (all atomic, inside one Firestore
   * transaction). The Java backend + MySQL ledger/IRD sync happens after
   * that transaction commits — see the inline comment at the sync call site
   * for why a sync failure here doesn't throw, unlike appointment/pathology
   * billing.
   */
  async createMedicinePurchase(
    purchaseData: Omit<MedicinePurchase, "id" | "createdAt" | "updatedAt"> & {
      purchaseNo?: string;
    },
  ): Promise<{
    id: string;
    purchaseNo: string;
    irdSynced: boolean;
    javaInvoiceId?: number;
    javaSyncError?: string;
  }> {
    try {
      const { getNepaliFiscalYear } = await import("./irdCbmsService");
      const currentRealFiscalYear = getNepaliFiscalYear(new Date());

      // Reserve the receipt number from the SAME shared Java-side invoice
      // sequence used by appointment/pathology billing (InvoiceSequenceService),
      // so pharmacy sales interleave into the one gapless per-clinic sequence
      // IRD expects instead of a separate, pharmacy-only Firestore counter
      // (which is what this used to do — pharmacy invoice numbers never lined
      // up with the rest of the clinic's numbering). This is reserved BEFORE
      // the stock-deduction transaction below because that transaction is
      // irreversible once committed and must not block on this backend being
      // reachable — see the Java sync comment further down for the same
      // reasoning. If reservation fails (Java down/network issue), the
      // transaction below falls back to the old local counter for just this
      // one purchase rather than blocking a real sale.
      let reservedInvoiceNumber: string | undefined;

      try {
        const { billingApi } = await import("./api/billingApi");
        const settingsSnapForPrefix = await getDoc(
          doc(db, PHARMACY_SETTINGS_COLLECTION, purchaseData.clinicId),
        );
        const prefixForReservation =
          (settingsSnapForPrefix.exists()
            ? (settingsSnapForPrefix.data() as PharmacySettings).invoicePrefix
            : undefined) || "PUR";

        reservedInvoiceNumber = await billingApi.reserveInvoiceNumber({
          fiscalYear: currentRealFiscalYear,
          prefix: prefixForReservation,
        });
      } catch (reserveError) {
        console.error(
          "Failed to reserve a shared invoice number for this pharmacy purchase — falling back to the local counter for this sale only:",
          reserveError,
        );
      }

      const medicineItems = purchaseData.items.filter(
        (item) => item.type === "medicine" || !item.type,
      );

      // Pre-fetch all active stock batch document references for the medicine IDs
      const medicineIds = Array.from(
        new Set(medicineItems.map((item) => item.medicineId)),
      );
      const allStockRefs: Record<string, { docRef: any; id: string }[]> = {};

      // One round trip per medicine, run concurrently instead of one at a
      // time — a purchase with many distinct line items previously paid a
      // full sequential network round trip per medicine before the
      // transaction below could even start.
      await Promise.all(
        medicineIds.map(async (medicineId) => {
          const q = query(
            collection(db, "medicineStock"),
            where("medicineId", "==", medicineId),
            where("clinicId", "==", purchaseData.clinicId),
          );
          const snap = await getDocs(q);

          allStockRefs[medicineId] = snap.docs.map((docVal) => ({
            docRef: docVal.ref,
            id: docVal.id,
          }));
        }),
      );

      // Hoisted above the transaction so the outbox entry can be written
      // INSIDE it: a Firestore transaction may not perform reads of its own
      // after writes, and these are needed to build the payload.
      const { buildInvoicePayload } = await import("./api/billingApi");
      const { clinicService: clinicSvcForSale } = await import("./clinicService");
      const clinicForSale = await clinicSvcForSale
        .getClinicById(purchaseData.clinicId)
        .catch(() => null);

      const purchaseIdObj = await runTransaction(db, async (transaction) => {
        // 1. Read all active stock documents for transaction consistency
        const activeBatchesByMedicine: Record<
          string,
          { id: string; docRef: any; data: any }[]
        > = {};

        for (const medicineId of medicineIds) {
          const refs = allStockRefs[medicineId] || [];
          const loadedBatches = [];

          for (const ref of refs) {
            const snap = await transaction.get(ref.docRef);

            if (snap.exists()) {
              loadedBatches.push({
                id: ref.id,
                docRef: ref.docRef,
                data: snap.data(),
              });
            }
          }
          activeBatchesByMedicine[medicineId] = loadedBatches;
        }

        // 1.5. Determine the purchase/receipt number. The normal path uses
        // reservedInvoiceNumber, already atomically allocated above from the
        // SHARED Java-side sequence — this old Firestore-only counter is now
        // only a degraded fallback for the rare case that reservation failed
        // (Java unreachable), so a real backend outage can't block the sale.
        let generatedPurchaseNo =
          reservedInvoiceNumber || purchaseData.purchaseNo;

        if (!generatedPurchaseNo) {
          const settingsRef = doc(
            db,
            PHARMACY_SETTINGS_COLLECTION,
            purchaseData.clinicId,
          );
          const settingsSnap = await transaction.get(settingsRef);
          const settings = settingsSnap.exists()
            ? (settingsSnap.data() as PharmacySettings)
            : null;

          if (settings) {
            let nextInvoiceNum = settings.nextInvoiceNumber || 1;
            const settingsUpdates: any = { updatedAt: serverTimestamp() };

            if (settings.currentFiscalYear !== currentRealFiscalYear) {
              nextInvoiceNum = 1;
              settingsUpdates.currentFiscalYear = currentRealFiscalYear;
              settingsUpdates.nextInvoiceNumber = 2;
            } else {
              settingsUpdates.nextInvoiceNumber = nextInvoiceNum + 1;
            }

            const formattedFiscalYear = currentRealFiscalYear
              .substring(2)
              .replace(".", "/");
            const prefix = settings.invoicePrefix || "PUR";

            generatedPurchaseNo = `${formattedFiscalYear}-${prefix}-${nextInvoiceNum.toString().padStart(4, "0")}`;

            transaction.update(settingsRef, settingsUpdates);
          } else {
            generatedPurchaseNo = `PUR-${Date.now()}`;
          }
        }

        // 2. Prepare data for updates
        const stockUpdates: { docRef: any; data: any }[] = [];
        const medicineTotalUpdates: Record<
          string,
          { regularQty: number; schemeQty: number }
        > = {};
        const transactionLogs: any[] = [];
        const updatedPurchaseItems: any[] = [];
        let newGrossTotal = 0;

        for (const item of purchaseData.items) {
          if (item.type !== "medicine" && item.type !== undefined) {
            // Pass-through non-medicine items
            updatedPurchaseItems.push(item);
            newGrossTotal += item.amount || 0;
            continue;
          }

          const batches = activeBatchesByMedicine[item.medicineId] || [];
          const stockType = (item as any).stockType || "regular";

          // Expiry handling, FEFO ordering, scheme vs regular pool, per-batch
          // pricing and the refusal to dispense a partial quantity all live in
          // stockFefoCore now, so anything that dispenses medicine makes the
          // same decisions (see that module's header). It writes the
          // post-deduction figures back onto the batch working copies held in
          // activeBatchesByMedicine, which is what lets two cart lines for the
          // same medicine draw down the same stock instead of both reading the
          // opening balance.
          const itemWithPrices = item as any;
          const regularSalePrice =
            itemWithPrices.regularSalePrice || item.salePrice;
          const schemeSalePrice =
            itemWithPrices.schemeSalePrice || item.salePrice;

          const plan = planStockDeduction(
            {
              medicineName: item.medicineName,
              quantity: item.quantity,
              stockType,
              fallbackPrice:
                stockType === "scheme" ? schemeSalePrice : regularSalePrice,
            },
            batches,
          );

          const batchById = new Map(batches.map((b) => [b.id, b]));
          const batchesUsed = plan.allocations.map((a) => ({
            batchNumber: a.batchNumber,
            qty: a.qty,
            price: a.price,
            expiryDate: a.expiryDate,
            stockDocId: a.stockDocId,
          }));
          let itemTotalAmount = plan.totalAmount;

          for (const alloc of plan.allocations) {
            const batch = batchById.get(alloc.stockDocId)!;

            if (!medicineTotalUpdates[item.medicineId]) {
              medicineTotalUpdates[item.medicineId] = {
                regularQty: 0,
                schemeQty: 0,
              };
            }
            if (alloc.isSchemeStock) {
              medicineTotalUpdates[item.medicineId].schemeQty += alloc.qty;
            } else {
              medicineTotalUpdates[item.medicineId].regularQty += alloc.qty;
            }

            stockUpdates.push({
              docRef: batch.docRef,
              data: {
                currentStock: alloc.newRegularStock,
                schemeStock: alloc.newSchemeStock,
                lastRestocked: batch.data.lastRestocked || null,
                updatedBy: purchaseData.createdBy,
                updatedAt: serverTimestamp(),
              },
            });

            transactionLogs.push({
              medicineId: item.medicineId,
              type: "sale",
              quantity: alloc.qty,
              previousStock: alloc.previousStock,
              newStock: alloc.newStock,
              isSchemeStock: alloc.isSchemeStock,
              salePrice: alloc.price,
              unitPrice: alloc.price,
              costPrice: alloc.costPrice,
              totalAmount: alloc.price * alloc.qty,
              batchNumber: alloc.batchNumber,
              expiryDate: alloc.expiryDate,
              referenceId: generatedPurchaseNo,
              clinicId: purchaseData.clinicId,
              branchId: purchaseData.branchId,
              createdBy: purchaseData.createdBy,
            });
          }

          // D2. Apply this item's own discount to its FEFO-resolved gross
          // amount before it's added to the purchase's running total —
          // per-item discount must be applied to the batch-resolved price,
          // not the client's pre-submission estimate, since batch prices can
          // legitimately differ from what the cart showed.
          const rawItemTotalAmount = itemTotalAmount;
          const itemDiscountType = (item as any).discountType || "flat";
          const itemDiscountValue = (item as any).discountValue || 0;
          let itemDiscountAmount =
            itemDiscountType === "percentage"
              ? (rawItemTotalAmount * itemDiscountValue) / 100
              : itemDiscountValue;

          itemDiscountAmount = Math.max(
            0,
            Math.min(itemDiscountAmount, rawItemTotalAmount),
          );
          itemTotalAmount = rawItemTotalAmount - itemDiscountAmount;

          newGrossTotal += itemTotalAmount;

          // E. Record exact batch numbers and prices sold in purchase item metadata
          const batchString = batchesUsed
            .map((b) => {
              let expStr = "";

              if (b.expiryDate) {
                try {
                  const d =
                    typeof b.expiryDate.toDate === "function"
                      ? b.expiryDate.toDate()
                      : parseLocalDate(b.expiryDate);

                  // A calendar date in and out: stock expiry is now stored
                  // as local midnight, which the UTC date rendered as the
                  // previous day.
                  if (d && !isNaN(d.getTime())) {
                    expStr = formatLocalDate(d);
                  }
                } catch (e) {
                  console.error("Error formatting expiry date:", e);
                }
              }
              const expPart = expStr ? `|Exp: ${expStr}` : "";

              return `${b.batchNumber}${expPart} (x${b.qty} @ NPR ${b.price})`;
            })
            .join(", ");

          const weightedSalePrice =
            item.quantity > 0
              ? rawItemTotalAmount / item.quantity
              : item.salePrice;

          let finalExpiryDate = item.expiryDate;

          if (batchesUsed.length === 1 && batchesUsed[0].expiryDate) {
            try {
              const d =
                typeof batchesUsed[0].expiryDate.toDate === "function"
                  ? batchesUsed[0].expiryDate.toDate()
                  : parseLocalDate(batchesUsed[0].expiryDate);

              if (d && !isNaN(d.getTime())) {
                finalExpiryDate = formatLocalDate(d);
              }
            } catch (e) {
              console.error("Error parsing single batch expiry date:", e);
            }
          }

          updatedPurchaseItems.push({
            ...item,
            salePrice: weightedSalePrice,
            amount: itemTotalAmount,
            discountType: itemDiscountType,
            discountValue: itemDiscountValue,
            discountAmount: itemDiscountAmount,
            batchNumber: batchString || "DEFAULT",
            expiryDate: finalExpiryDate,
            // Structured per-batch breakdown (batchNumber above is only a
            // display string) — lets a later return restore quantity to
            // the SPECIFIC batch doc(s) this sale actually deducted from,
            // instead of guessing at whichever medicineStock doc a plain
            // medicineId query happens to return first.
            batchAllocations: batchesUsed.map((b) => ({
              stockDocId: b.stockDocId,
              quantity: b.qty,
              // Which pool this quantity left. Without it a return credited
              // currentStock unconditionally, quietly turning
              // doctor-received scheme stock into bought stock.
              isSchemeStock: stockType === "scheme",
            })),
          });
        }

        // F. Calculate final consistent parent totals based on dynamic batch
        // items. `newGrossTotal` here is already net of each item's OWN
        // discount (see D2 above). Sale prices are MRP, which is already
        // tax-INCLUSIVE per Nepal pharmacy convention — VAT must be backed
        // OUT of each item's own MRP-inclusive amount at that item's own
        // rate (never added on top, and never folding a 0%-rate/exempt
        // item's amount into the taxable base), via the SAME shared
        // tax-inclusive engine `pharmacy.tsx`'s live preview uses, instead
        // of a separately hand-maintained copy of this math.
        const finalDiscount = Math.min(
          purchaseData.discount || 0,
          newGrossTotal,
        );

        const breakdown = calculateTaxInclusiveBreakdown({
          items: updatedPurchaseItems.map((item: any) => {
            const rate =
              typeof item.taxRate === "number"
                ? item.taxRate
                : purchaseData.taxPercentage || 0;

            return {
              itemName: item.medicineName || item.description || "Item",
              quantity: 1,
              price: item.amount || 0,
              isTaxable: rate > 0,
              taxRate: rate,
            };
          }),
          discountType: "flat",
          discountValue: finalDiscount,
          isTaxEnabled: true,
        });

        const taxableAmount = breakdown.taxableAmount;
        const exemptAmount = breakdown.exemptAmount;
        const finalTaxAmount = breakdown.taxAmount;
        const finalNetAmount = breakdown.totalAmount;

        // 3. Perform Writes
        // Create Purchase/Invoice with batch-filled items and dynamically computed totals
        const purchaseRef = doc(collection(db, MEDICINE_PURCHASES_COLLECTION));

        transaction.set(purchaseRef, {
          ...purchaseData,
          purchaseNo: generatedPurchaseNo,
          items: updatedPurchaseItems,
          total: newGrossTotal,
          discount: finalDiscount,
          taxAmount: finalTaxAmount,
          taxableAmount,
          exemptAmount,
          netAmount: finalNetAmount,
          id: purchaseRef.id,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        // Durable record that this sale still has to reach the official
        // ledger. Written INSIDE the same transaction as the stock
        // deduction, because that deduction is irreversible: once it
        // commits, the sale has happened and must eventually be filed with
        // IRD. Previously a failed Java call left nothing behind at all, so
        // the sale simply never got filed and nobody found out.
        //
        // It deliberately does not touch stock, so draining it can never
        // double-deduct. The idempotencyKey inside the payload is what stops
        // a retry from creating a second ledger row.
        const outboxRef = doc(collection(db, BILLING_SYNC_OUTBOX_COLLECTION));
        const outboxPayload = buildInvoicePayload({
          clinicId: purchaseData.clinicId,
          patientId: (purchaseData as any).patientId,
          patientName: purchaseData.patientName,
          patientPanVat: (purchaseData as any).patientPanVat,
          totalAmount: finalNetAmount,
          taxableAmount,
          taxAmount: finalTaxAmount,
          exemptAmount,
          discountAmount: finalDiscount,
          paymentMethod: purchaseData.paymentType,
          irdEnabled: Boolean(clinicForSale?.irdEnabled),
          // The sale's own date, not today's — a sale filed late still
          // belongs to the fiscal year it happened in.
          fiscalYear: getNepaliFiscalYear(
            purchaseData.purchaseDate || new Date(),
          ),
          preAssignedInvoiceNumber: generatedPurchaseNo,
          sourceCollection: MEDICINE_PURCHASES_COLLECTION,
          sourceDocId: purchaseRef.id,
          items: updatedPurchaseItems.map((item: any) => ({
            itemName:
              item.medicineName || item.description || "Medicine",
            quantity: item.quantity || 1,
            rate: item.amount / item.quantity || 0,
            totalAmount: item.amount || 0,
            isTaxable: (item.taxRate ?? purchaseData.taxPercentage ?? 0) > 0,
            hsCode: item.hsCode,
          })),
        });

        transaction.set(outboxRef, {
          id: outboxRef.id,
          // buildInvoicePayload leaves optional fields undefined, which
          // Firestore rejects outright — and this write sits inside the
          // stock-deduction transaction, so an undefined value here fails
          // the whole sale. The payload is plain JSON (no Dates), so a
          // round-trip is a safe way to drop them.
          payload: JSON.parse(JSON.stringify(outboxPayload)),
          clinicId: purchaseData.clinicId,
          status: "pending",
          attempts: 0,
          lastError: null,
          sourceCollection: MEDICINE_PURCHASES_COLLECTION,
          sourceDocId: purchaseRef.id,
          invoiceNumber: generatedPurchaseNo,
          createdAt: serverTimestamp(),
          nextAttemptAt: serverTimestamp(),
        });

        // Update Parent Medicine Totals
        for (const [medId, deductions] of Object.entries(
          medicineTotalUpdates,
        )) {
          const medRef = doc(collection(db, "medicines"), medId);
          const updates: any = {};

          if (deductions.regularQty > 0)
            updates.totalStock = increment(-deductions.regularQty);
          if (deductions.schemeQty > 0)
            updates.totalSchemeStock = increment(-deductions.schemeQty);
          if (Object.keys(updates).length > 0)
            transaction.update(medRef, updates);
        }

        // Update Stock Batch Documents. Two cart lines for the same
        // medicine can both draw from the same batch (stockFefoCore's
        // working-copy mutation is what makes that correct), which pushes
        // two entries here for the same docRef — each already reflecting
        // the cumulative post-deduction state, so the LAST one for a given
        // doc is the correct final write. Applying every entry as its own
        // transaction.update() throws at runtime ("a document cannot be
        // updated twice in the same transaction") — the same failure mode
        // medicineService.adjustStock was fixed for; this merges the same
        // way, by doc id, right before the writes happen.
        const updateByDocId = new Map<string, { docRef: any; data: any }>();

        for (const update of stockUpdates) {
          updateByDocId.set(update.docRef.id, update);
        }
        for (const update of updateByDocId.values()) {
          transaction.update(update.docRef, update.data);
        }

        // Create Stock Transactions
        for (const log of transactionLogs) {
          const logRef = doc(collection(db, "stockTransactions"));

          transaction.set(logRef, {
            ...log,
            createdAt: serverTimestamp(),
          });
        }

        return {
          id: purchaseRef.id,
          outboxId: outboxRef.id,
          purchaseNo: generatedPurchaseNo,
          items: updatedPurchaseItems,
          total: newGrossTotal,
          discount: finalDiscount,
          taxAmount: finalTaxAmount,
          taxableAmount,
          exemptAmount,
          netAmount: finalNetAmount,
        };
      });

      // Auto-create follow-up if paid
      if (purchaseData.paymentStatus === "paid" && purchaseData.patientName) {
        try {
          const { followupService } = await import("./followupService");

          const products = purchaseData.items
            .map((item) => item.medicineName || (item as any).description)
            .filter(Boolean)
            .join(", ");

          // A shared constant "walk-in-pharmacy" patientId collapsed every
          // walk-in customer's follow-ups under one identity — any query by
          // patientId (including the dedup lookup below) would mix them
          // together. Scope walk-ins to this specific purchase instead, so
          // each walk-in sale gets its own distinct pseudo-identity.
          const patientId =
            (purchaseData as any).patientId ||
            `walk-in-pharmacy-${purchaseIdObj.id}`;
          const isRealPatient = Boolean((purchaseData as any).patientId);

          const existing = isRealPatient
            ? await followupService.findPendingFollowup(patientId, "pharmacy")
            : null;
          const nextFollowupDate = new Date();

          nextFollowupDate.setDate(nextFollowupDate.getDate() + 7);

          if (existing) {
            await followupService.updateFollowup(existing.id, {
              purchaseId: purchaseIdObj.id,
              visitDate: new Date(),
              product: products,
              nextFollowupDate:
                existing.nextFollowupDate || nextFollowupDate,
            });
          } else {
            await followupService.createFollowup({
              clinicId: purchaseData.clinicId,
              branchId: purchaseData.branchId || "",
              category: "pharmacy",
              patientId,
              patientName: purchaseData.patientName,
              patientMobile: purchaseData.patientPhone || "",
              purchaseId: purchaseIdObj.id,
              visitDate: new Date(),
              session: "1st",
              initStatus: "good",
              overallStatus: "pending",
              product: products,
              nextFollowupDate,
              createdBy: purchaseData.createdBy || "system",
            } as any);
          }
          console.log(
            "Auto-created/updated pharmacy followup for purchase",
            purchaseIdObj.id,
          );
        } catch (e) {
          console.error("Failed to auto-create pharmacy followup:", e);
          try {
            const { auditLogService } = await import("./auditLogService");

            await auditLogService.logEvent(
              "operation_failed",
              purchaseData.clinicId,
              {
                operation: "auto_create_followup",
                purchaseId: purchaseIdObj.id,
                patientId: (purchaseData as any).patientId,
              },
              "failure",
              e instanceof Error ? e.message : String(e),
            );
          } catch {
            // best-effort — never mask the original error path
          }
        }
      }
      // Java backend + MySQL is the sole authority for IRD sync. It's called
      // here — AFTER the Firestore transaction — because the final amounts
      // (batch-resolved pricing) and the receipt number (generatedPurchaseNo,
      // allocated atomically inside the transaction above) only exist once
      // the transaction has committed. Stock has already been deducted and
      // the sale has already physically happened by this point, so unlike
      // appointment/pathology billing, a Java/IRD failure here must NOT throw
      // (that would misrepresent a completed sale as failed and risk a
      // double-submission retry). Instead it's recorded honestly on the
      // purchase record and surfaced to the caller via the return value.
      let irdSynced = false;
      let javaInvoiceId: number | undefined;
      let javaSyncError: string | undefined;

      try {
        const { billingApi, buildInvoicePayload } = await import(
          "./api/billingApi"
        );
        const { getNepaliFiscalYear } = await import("./irdCbmsService");
        const { clinicService } = await import("./clinicService");
        // IRD's irdEnabled lives on the Clinic document (that's what Clinic
        // Settings > IRD CBMS Configuration actually writes to) — never on
        // ClinicSettings, which has its own same-named but always-unset field.
        const javaClinic = await clinicService.getClinicById(
          purchaseData.clinicId,
        );
        // Use the transaction's FEFO-resolved, discount-applied items and
        // totals (purchaseIdObj) rather than the client-submitted
        // purchaseData — batch pricing and per-item discounts are only known
        // once the transaction above has run, and IRD must be told the real
        // sold amounts, not the pre-submission estimate.
        const finalItems = purchaseIdObj.items || purchaseData.items;
        const finalNetAmount = purchaseIdObj.netAmount ?? purchaseData.netAmount ?? 0;
        const finalTaxAmountForIrd = purchaseIdObj.taxAmount ?? purchaseData.taxAmount ?? 0;
        const finalDiscountForIrd = purchaseIdObj.discount ?? purchaseData.discount;
        // The transaction already computed the real per-item taxable/exempt
        // split (see pharmacyService.createPurchase's "F. Calculate final
        // consistent parent totals" — it buckets each item by its OWN
        // taxRate, not a blanket invoice-level one) and persisted it onto
        // the purchase record. Previously this block recomputed a cruder
        // all-taxable-or-all-exempt split from `finalTaxAmountForIrd > 0`
        // alone, so a mixed-rate purchase (some medicines taxable, some
        // VAT-exempt) reported the WRONG split to IRD even though the
        // saved record and printed invoice already had the correct one.
        const finalTaxableAmount = purchaseIdObj.taxableAmount ?? 0;
        const finalExemptAmount = purchaseIdObj.exemptAmount ?? 0;

        const invoiceItems = finalItems.map((item: any) => ({
          itemName:
            item.medicineName || (item as any).description || "Medicine",
          quantity: item.quantity || 1,
          rate: item.amount / item.quantity || 0,
          totalAmount: item.amount || 0,
          // Each item's own resolved rate (falls back to the purchase-level
          // default only when the medicine has no catalog rate configured —
          // see MedicinePurchaseItem.taxRate), not a blanket "taxable iff
          // the whole purchase's default rate is > 0".
          isTaxable:
            (item.taxRate ?? purchaseData.taxPercentage ?? 0) > 0,
          hsCode: item.hsCode,
        }));
        const payload = buildInvoicePayload({
          clinicId: purchaseData.clinicId,
          patientId: (purchaseData as any).patientId,
          patientName: purchaseData.patientName,
          patientPanVat: (purchaseData as any).patientPanVat,
          totalAmount: finalNetAmount,
          taxableAmount: finalTaxableAmount,
          taxAmount: finalTaxAmountForIrd,
          exemptAmount: finalExemptAmount,
          discountAmount: finalDiscountForIrd,
          paymentMethod: purchaseData.paymentType,
          irdEnabled: Boolean(javaClinic?.irdEnabled),
          fiscalYear: getNepaliFiscalYear(
            purchaseData.purchaseDate || new Date(),
          ),
          preAssignedInvoiceNumber: purchaseIdObj.purchaseNo,
          sourceCollection: MEDICINE_PURCHASES_COLLECTION,
          sourceDocId: purchaseIdObj.id,
          items: invoiceItems,
        });

        const result = await billingApi.createInvoice(payload);

        irdSynced = Boolean(result?.irdSynced);
        javaInvoiceId = result?.id;

        // irdSynced/irdSyncDate/cbmsResponseCode are written by the backend's
        // mirror, which is now the only writer of those fields — the client
        // records just the ledger link.
        const docRef = doc(db, MEDICINE_PURCHASES_COLLECTION, purchaseIdObj.id);

        await updateDoc(docRef, { javaInvoiceId: result.id });
        console.log(
          "Pharmacy purchase synced to Java backend with ID:",
          result.id,
        );

        // Ledger row exists — the queued job is done.
        if (purchaseIdObj.outboxId) {
          try {
            await updateDoc(
              doc(db, BILLING_SYNC_OUTBOX_COLLECTION, purchaseIdObj.outboxId),
              {
                status: "done",
                javaInvoiceId: result.id,
                completedAt: serverTimestamp(),
              },
            );
          } catch {
            // Leaving it pending is harmless: the poller re-sends the same
            // idempotencyKey and the backend returns the existing invoice.
          }
        }
      } catch (javaError: any) {
        javaSyncError = javaError.message || String(javaError);
        console.error(
          "Pharmacy purchase saved, but Java backend/IRD sync failed:",
          javaSyncError,
        );
        try {
          const docRef = doc(
            db,
            MEDICINE_PURCHASES_COLLECTION,
            purchaseIdObj.id,
          );

          await updateDoc(docRef, {
            irdSynced: false,
            cbmsResponseCode: "SYNC_FAILED",
          });
        } catch {
          // Best-effort status flag only — the sale itself is already committed.
        }

        // Persist why it failed. This used to live only in a local variable,
        // so the reason vanished on reload and nothing was left to retry
        // from. The outbox entry stays "pending" for the poller to drain.
        if (purchaseIdObj.outboxId) {
          try {
            await updateDoc(
              doc(db, BILLING_SYNC_OUTBOX_COLLECTION, purchaseIdObj.outboxId),
              { lastError: javaSyncError, attempts: increment(1) },
            );
          } catch {
            // The entry still exists and is still pending — that is what matters.
          }
        }
      }

      return {
        id: purchaseIdObj.id,
        purchaseNo: purchaseIdObj.purchaseNo || "",
        irdSynced,
        javaInvoiceId,
        javaSyncError,
      };
    } catch (error) {
      console.error("Error creating medicine purchase:", error);
      throw error;
    }
  },

  /**
   * Get a medicine purchase by ID
   */
  async getMedicinePurchaseById(id: string): Promise<MedicinePurchase | null> {
    try {
      const docRef = doc(db, MEDICINE_PURCHASES_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();
        const purchase: MedicinePurchase = {
          id: docSnap.id,
          ...data,
          purchaseDate: data.purchaseDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicinePurchase;

        // Normalise returns array date fields (if any)
        if (Array.isArray((data as any).returns)) {
          purchase.returns = (data as any).returns.map((ret: any) => ({
            ...ret,
            createdAt: ret.createdAt?.toDate
              ? ret.createdAt.toDate()
              : ret.createdAt,
          })) as MedicinePurchaseReturn[];
        }

        return purchase;
      }

      return null;
    } catch (error) {
      console.error("Error getting medicine purchase:", error);
      throw error;
    }
  },

  /**
   * Get all medicine purchases for a clinic
   */
  async getMedicinePurchasesByClinic(
    clinicId: string,
  ): Promise<MedicinePurchase[]> {
    try {
      const purchasesRef = collection(db, MEDICINE_PURCHASES_COLLECTION);
      const constraints: any[] = [where("clinicId", "==", clinicId)];

      const q = query(purchasesRef, ...constraints);
      const querySnapshot = await getDocs(q);

      const purchases = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicinePurchase;
      });

      return purchases.sort((a, b) => {
        const dateA = a.purchaseDate
          ? a.purchaseDate instanceof Date
            ? a.purchaseDate.getTime()
            : new Date(a.purchaseDate).getTime()
          : 0;
        const dateB = b.purchaseDate
          ? b.purchaseDate instanceof Date
            ? b.purchaseDate.getTime()
            : new Date(b.purchaseDate).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting medicine purchases:", error);
      throw error;
    }
  },

  /**
   * Get all medicine purchases for a specific patient within a clinic.
   * Note: `patientId` isn't a typed field on `MedicinePurchase` — walk-in
   * sales are stored with `patientId: "walk-in-pharmacy"` and never match
   * a real patient here.
   */
  async getMedicinePurchasesByPatient(
    patientId: string,
    clinicId: string,
  ): Promise<MedicinePurchase[]> {
    try {
      const purchasesRef = collection(db, MEDICINE_PURCHASES_COLLECTION);
      const q = query(
        purchasesRef,
        where("clinicId", "==", clinicId),
        where("patientId", "==", patientId),
      );
      const querySnapshot = await getDocs(q);

      const purchases = querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicinePurchase;
      });

      return purchases.sort((a, b) => {
        const dateA = a.purchaseDate
          ? a.purchaseDate instanceof Date
            ? a.purchaseDate.getTime()
            : new Date(a.purchaseDate).getTime()
          : 0;
        const dateB = b.purchaseDate
          ? b.purchaseDate instanceof Date
            ? b.purchaseDate.getTime()
            : new Date(b.purchaseDate).getTime()
          : 0;

        return dateB - dateA;
      });
    } catch (error) {
      console.error("Error getting medicine purchases by patient:", error);
      throw error;
    }
  },

  /**
   * Update the bookkeeping and contact details of a medicine purchase.
   * Items, amounts and identity fields are refused outright — see below.
   */
  async updateMedicinePurchase(
    id: string,
    updateData: Partial<
      Omit<
        MedicinePurchase,
        | "id"
        | "createdAt"
        | "updatedAt"
        | "items"
        | "total"
        | "discount"
        | "taxPercentage"
        | "taxAmount"
        | "taxableAmount"
        | "exemptAmount"
        | "netAmount"
        | "purchaseNo"
        | "purchaseDate"
        | "clinicId"
        | "branchId"
        | "createdBy"
      >
    >,
  ): Promise<void> {
    try {
      // Items and amounts are frozen the moment a sale is created: stock was
      // deducted and the ledger filing queued inside that same transaction,
      // and nothing in this function re-balances either. Letting a caller
      // overwrite them left the shelf, the Stock Book and the invoice
      // disagreeing with no trace. Corrections go through a Return.
      const frozenFields = new Set([
        "items",
        "total",
        "discount",
        "taxPercentage",
        "taxAmount",
        "taxableAmount",
        "exemptAmount",
        "netAmount",
        "purchaseNo",
        "purchaseDate",
        "clinicId",
        "branchId",
        "createdBy",
      ]);
      const frozenTouched = Object.keys(updateData).filter((key) =>
        frozenFields.has(key),
      );

      if (frozenTouched.length > 0) {
        throw new Error(
          `Items and amounts of a pharmacy sale cannot be edited (${frozenTouched.join(", ")}). Record a Return and make a new sale instead.`,
        );
      }

      const docRef = doc(db, MEDICINE_PURCHASES_COLLECTION, id);
      const prevDoc = await getDoc(docRef);
      const prevData = prevDoc.exists() ? prevDoc.data() : null;

      // IRD COMPLIANCE (Clause 6(ख)/(ट)): once a purchase is synced to IRD,
      // no business/identity data may be silently modified either. Only
      // system-driven bookkeeping fields (payment recording, sync retries)
      // may still change post-sync.
      if (prevData && (prevData as any).irdSynced) {
        const allowedPostSyncFields = new Set([
          "paymentStatus",
          "paymentHistory",
          "printCount",
          "irdSynced",
          "irdSyncDate",
          "cbmsResponseCode",
          "updatedAt",
          "updatedBy",
        ]);

        for (const key of Object.keys(updateData)) {
          if (allowedPostSyncFields.has(key)) continue;

          const oldVal = (prevData as any)[key];
          const newVal = (updateData as any)[key];
          const changed =
            typeof newVal === "object" && newVal !== null
              ? JSON.stringify(newVal) !== JSON.stringify(oldVal)
              : (newVal || 0) !== (oldVal || 0);

          if (!changed) continue;

          throw new Error(
            "IRD Tax Compliance Error: Data of an IRD-synced purchase cannot be modified. Issue a Return instead.",
          );
        }
      }

      await updateDoc(docRef, {
        ...updateData,
        updatedAt: Timestamp.now(),
      });

      // Auto-create follow-up if status changes to paid
      if (
        updateData.paymentStatus === "paid" &&
        prevData &&
        prevData.paymentStatus !== "paid" &&
        (updateData.patientName || prevData.patientName)
      ) {
        try {
          const { followupService } = await import("./followupService");

          const patientName = updateData.patientName || prevData.patientName;
          const patientPhone =
            updateData.patientPhone || prevData.patientPhone || "";
          const products =
            prevData.items
              ?.map((item: any) => item.medicineName || item.description)
              .filter(Boolean)
              .join(", ") || "";

          const patientId = prevData.patientId || `walk-in-pharmacy-${id}`;
          const isRealPatient = Boolean(prevData.patientId);

          const existing = isRealPatient
            ? await followupService.findPendingFollowup(patientId, "pharmacy")
            : null;
          const nextFollowupDate = new Date();

          nextFollowupDate.setDate(nextFollowupDate.getDate() + 7);

          if (existing) {
            await followupService.updateFollowup(existing.id, {
              purchaseId: id,
              visitDate: new Date(),
              product: products,
              nextFollowupDate:
                existing.nextFollowupDate || nextFollowupDate,
            });
          } else {
            await followupService.createFollowup({
              clinicId: prevData.clinicId,
              branchId: prevData.branchId || "",
              category: "pharmacy",
              patientId,
              patientName: patientName,
              patientMobile: patientPhone,
              purchaseId: id,
              visitDate: new Date(),
              session: "1st",
              initStatus: "good",
              overallStatus: "pending",
              product: products,
              nextFollowupDate,
              createdBy: prevData.createdBy || "system",
            } as any);
          }
          console.log(
            "Auto-created/updated pharmacy followup after update for purchase",
            id,
          );
        } catch (e) {
          console.error("Failed to auto-create pharmacy followup:", e);
          try {
            const { auditLogService } = await import("./auditLogService");

            await auditLogService.logEvent(
              "operation_failed",
              prevData.clinicId,
              {
                operation: "auto_create_followup",
                purchaseId: id,
                patientId: prevData.patientId,
              },
              "failure",
              e instanceof Error ? e.message : String(e),
            );
          } catch {
            // best-effort — never mask the original error path
          }
        }
      }
    } catch (error) {
      console.error("Error updating medicine purchase:", error);
      throw error;
    }
  },

  /**
   * Create a sales return record for an existing medicine purchase.
   * This keeps the original purchase immutable while tracking adjustments.
   */
  async addMedicinePurchaseReturn(
    purchaseId: string,
    returnData: Omit<MedicinePurchaseReturn, "id" | "createdAt">,
  ): Promise<string> {
    try {
      // Enforced here too, not just in purchase-return.tsx's form
      // validation — `notes` is the mandatory documented reason required
      // per IRD's reversal provisions (see the model comment), and this is
      // currently the only guard against a future/alternate call site
      // bypassing that UI-level check.
      if (!returnData.notes?.trim()) {
        throw new Error("A reason is required to record a return.");
      }

      const purchaseRef = doc(db, MEDICINE_PURCHASES_COLLECTION, purchaseId);

      const medicineItems = returnData.items;

      // Fallback-only lookup (legacy purchase items with no recorded
      // batchAllocations) — the real, batch-accurate stock refs are
      // resolved inside the transaction below, once the original
      // purchase's per-item batchAllocations are known.
      const fallbackStockRefs: Record<string, any> = {};

      // Dedup by medicineId first (a return can list the same medicine
      // across multiple line items) then fetch concurrently instead of
      // one sequential round trip per item.
      const fallbackMedicineIds = Array.from(
        new Set(medicineItems.map((item) => item.medicineId)),
      );

      await Promise.all(
        fallbackMedicineIds.map(async (medicineId) => {
          const q = query(
            collection(db, "medicineStock"),
            where("medicineId", "==", medicineId),
            where("clinicId", "==", returnData.clinicId),
          );
          const snap = await getDocs(q);

          if (!snap.empty) {
            fallbackStockRefs[medicineId] = doc(
              db,
              "medicineStock",
              snap.docs[0].id,
            );
          }
        }),
      );

      // Hoisted above the transaction so the outbox entry can be written
      // inside it — a Firestore transaction cannot read after it writes.
      const { buildInvoicePayload: buildReturnPayload } = await import(
        "./api/billingApi"
      );
      const { clinicService: clinicSvcForReturn } = await import("./clinicService");
      const { getNepaliFiscalYear: fiscalYearForReturn } = await import(
        "./irdCbmsService"
      );
      const clinicForReturn = await clinicSvcForReturn
        .getClinicById(returnData.clinicId)
        .catch(() => null);

      const txOutcome = await runTransaction(db, async (transaction) => {
        // 1. Read Purchase Document
        const purchaseSnap = await transaction.get(purchaseRef);

        if (!purchaseSnap.exists()) {
          throw new Error("Purchase not found");
        }
        const originalPurchase = purchaseSnap.data() as MedicinePurchase;

        // Calculate already returned quantities to prevent over-returning
        const returnedQuantities = new Map<string, number>();
        const existingReturns = originalPurchase.returns || [];

        existingReturns.forEach((r: any) => {
          r.items?.forEach((i: any) => {
            if (i.purchaseItemId) {
              returnedQuantities.set(
                i.purchaseItemId,
                (returnedQuantities.get(i.purchaseItemId) || 0) + i.quantity,
              );
            }
          });
        });

        // Validate that we aren't returning more than purchased
        for (const item of medicineItems) {
          const alreadyReturned =
            returnedQuantities.get(item.purchaseItemId) || 0;
          const originalItem = originalPurchase.items?.find(
            (i: any) => i.id === item.purchaseItemId,
          );

          if (!originalItem) {
            throw new Error(
              `Original purchase item not found for ${item.medicineName}`,
            );
          }

          if (alreadyReturned + item.quantity > originalItem.quantity) {
            throw new Error(
              `Cannot return ${item.quantity} of ${item.medicineName}. Only ${originalItem.quantity - alreadyReturned} remaining to return.`,
            );
          }
        }

        // 2. Build a restoration plan per returned item: restore quantity
        // to the SPECIFIC batch doc(s) the original sale actually deducted
        // from (recorded as batchAllocations at sale time), instead of
        // whichever medicineStock doc a plain medicineId query happens to
        // return first — otherwise stock can be "returned" into an
        // unrelated (possibly already-expired) batch, corrupting FEFO
        // ordering and expiry tracking even though the medicine's total
        // stock count still ends up numerically correct.
        const restorationPlans: Record<
          string,
          { stockRef: any; quantity: number; isSchemeStock: boolean }[]
        > = {};

        for (const item of medicineItems) {
          const originalItem = originalPurchase.items?.find(
            (i: any) => i.id === item.purchaseItemId,
          );
          const allocations = (originalItem as any)?.batchAllocations as
            | {
                stockDocId: string;
                quantity: number;
                isSchemeStock?: boolean;
              }[]
            | undefined;
          // Sales recorded before the pool was persisted fall back to the
          // item's own stockType, which has always been stored.
          const soldFromScheme =
            (originalItem as any)?.stockType === "scheme";
          const plan: {
            stockRef: any;
            quantity: number;
            isSchemeStock: boolean;
          }[] = [];

          if (allocations && allocations.length > 0) {
            let remaining = item.quantity;

            for (const alloc of allocations) {
              if (remaining <= 0) break;
              const take = Math.min(remaining, alloc.quantity);

              if (take > 0) {
                plan.push({
                  stockRef: doc(db, "medicineStock", alloc.stockDocId),
                  quantity: take,
                  isSchemeStock: alloc.isSchemeStock ?? soldFromScheme,
                });
                remaining -= take;
              }
            }
            // Shouldn't happen given the over-return guard above, but
            // stay safe: any leftover goes onto the last known batch.
            if (remaining > 0 && plan.length > 0) {
              plan[plan.length - 1].quantity += remaining;
            }
          }

          if (plan.length === 0) {
            // Legacy item with no batchAllocations recorded — fall back
            // to whichever medicineStock doc exists for this medicine.
            const fallbackRef = fallbackStockRefs[item.medicineId];

            if (fallbackRef) {
              plan.push({
                stockRef: fallbackRef,
                quantity: item.quantity,
                isSchemeStock: soldFromScheme,
              });
            }
          }

          restorationPlans[item.purchaseItemId] = plan;
        }

        // 3. Read every referenced stock doc (all transactional reads must
        // precede writes) — cached by path since multiple items can share
        // a batch.
        const stockDocCache: Record<string, any> = {};

        for (const plan of Object.values(restorationPlans)) {
          for (const entry of plan) {
            const key = entry.stockRef.path;

            if (!(key in stockDocCache)) {
              const snap = await transaction.get(entry.stockRef);

              stockDocCache[key] = snap.exists() ? snap.data() : null;
            }
          }
        }

        // 3. Prepare data
        const now = Timestamp.now();
        const generatedId = doc(collection(db, "temp")).id;

        // Each returned line reverses the VAT it was actually sold with —
        // its own rate and HS code, read from the original line — rather
        // than one ratio blended across the whole original cart, which
        // filed VAT on a return of an exempt medicine whenever the cart
        // also held a taxable one.
        const taxSplit = computeReturnTaxSplit({
          originalItems: originalPurchase.items || [],
          purchaseTaxPercentage: originalPurchase.taxPercentage || 0,
          returnItems: returnData.items,
        });
        const taxLineByItem = new Map(
          taxSplit.lines.map((line) => [line.purchaseItemId, line]),
        );

        const returnRecord: any = {
          id: generatedId,
          clinicId: returnData.clinicId,
          branchId: returnData.branchId || "",
          purchaseId: returnData.purchaseId,
          totalAmount: returnData.totalAmount,
          taxableAmount: taxSplit.taxableAmount,
          taxAmount: taxSplit.taxAmount,
          exemptAmount: taxSplit.exemptAmount,
          refundMethod: returnData.refundMethod,
          items: returnData.items.map((item: any) => {
            const taxLine = taxLineByItem.get(item.purchaseItemId);

            return {
              id: item.id,
              purchaseItemId: item.purchaseItemId,
              medicineId: item.medicineId,
              medicineName: item.medicineName,
              quantity: item.quantity,
              amount: item.amount,
              taxRate: taxLine?.taxRate ?? 0,
              taxAmount: taxLine?.taxAmount ?? 0,
              ...(taxLine?.hsCode && { hsCode: taxLine.hsCode }),
              ...(item.reason && { reason: item.reason }),
            };
          }),
          createdBy: returnData.createdBy,
          createdAt: now,
          ...(returnData.notes && { notes: returnData.notes }),
        };

        const allReturns = [...existingReturns, returnRecord];
        const totalReturnedAmount = allReturns.reduce(
          (sum, r) => sum + Math.abs(r.totalAmount || 0),
          0,
        );

        // Map for item types
        const purchaseItemTypeMap = new Map<string, string>();

        if (originalPurchase.items) {
          originalPurchase.items.forEach((item: any) => {
            purchaseItemTypeMap.set(item.id, item.type || "medicine");
          });
        }

        // 4. Perform Writes
        // Update Purchase
        transaction.update(purchaseRef, {
          returns: allReturns,
          totalReturnedAmount,
          updatedAt: now,
        });

        // Queue the credit note for the official ledger, in the same
        // transaction that restores the stock. Restoring stock and refunding
        // money is irreversible, so once this commits the return has happened
        // and IRD must eventually be told. Previously a failed sync here was
        // only console.warn'd and left no trace at all — strictly worse than
        // the sale path, because nothing recorded that a filing was owed.
        const returnGross = Math.abs(Number(returnData.totalAmount) || 0);

        const returnOutboxRef = doc(
          collection(db, BILLING_SYNC_OUTBOX_COLLECTION),
        );
        const returnPayload = buildReturnPayload({
          clinicId: returnData.clinicId,
          patientId: (originalPurchase as any).patientId,
          patientName: originalPurchase.patientName,
          patientPanVat: (originalPurchase as any).patientPanVat,
          totalAmount: -returnGross,
          taxableAmount: -taxSplit.taxableAmount,
          taxAmount: -taxSplit.taxAmount,
          exemptAmount: -taxSplit.exemptAmount,
          irdEnabled: Boolean(clinicForReturn?.irdEnabled),
          // The original sale's fiscal year, matching what the existing
          // inline sync already sends — a credit note is filed against the
          // period its invoice belongs to, and changing that here would be
          // altering tax semantics, not fixing a sync bug.
          fiscalYear: fiscalYearForReturn(
            (originalPurchase as any).purchaseDate?.toDate?.() ||
              (originalPurchase as any).purchaseDate ||
              new Date(),
          ),
          isReturn: true,
          refInvoiceNumber: originalPurchase.purchaseNo,
          reasonForReturn: returnData.notes || "Pharmacy sale return",
          invoicePrefix: "CN",
          // The credit note number is minted by Java at filing time, so this
          // queue entry's own id is what makes the filing unique — without a
          // discriminator two identical returns would share an idempotency
          // key and the second would silently resolve to the first.
          idempotencyDiscriminator: returnOutboxRef.id,
          sourceCollection: MEDICINE_PURCHASES_COLLECTION,
          sourceDocId: purchaseId,
          items: returnData.items.map((item: any) => {
            const taxLine = taxLineByItem.get(item.purchaseItemId);

            return {
              itemName: item.medicineName || "Return Item",
              quantity: -Math.abs(item.quantity || 1),
              rate: Math.abs((item.amount || 0) / (item.quantity || 1)),
              totalAmount: -Math.abs(item.amount || 0),
              isTaxable: (taxLine?.taxRate ?? 0) > 0,
              hsCode: taxLine?.hsCode,
            };
          }),
        });

        transaction.set(returnOutboxRef, {
          id: returnOutboxRef.id,
          clinicId: returnData.clinicId,
          status: "pending",
          attempts: 0,
          lastError: null,
          sourceCollection: MEDICINE_PURCHASES_COLLECTION,
          sourceDocId: purchaseId,
          // Identifies which nested entry in the purchase's returns array
          // this filing belongs to.
          returnRecordId: generatedId,
          invoiceNumber: null,
          isReturn: true,
          payload: JSON.parse(JSON.stringify(returnPayload)),
          createdAt: serverTimestamp(),
          nextAttemptAt: serverTimestamp(),
        });

        // Update Stock and Create Transactions — restore each item's
        // returned quantity to the specific batch doc(s) it was actually
        // sold from (restorationPlans), not just "some" stock doc for the
        // medicine.
        const parentRestores: Record<
          string,
          { regularQty: number; schemeQty: number }
        > = {};
        // Two returned items (or two entries of a partial return) can land
        // on the same batch doc — accumulated here and applied with one
        // transaction.update() per doc after the loop, since Firestore
        // throws ("a document cannot be updated twice in the same
        // transaction") if each entry writes immediately instead.
        const restoreUpdateByDocId = new Map<
          string,
          { stockRef: any; data: Record<string, any> }
        >();

        for (const item of medicineItems) {
          const itemType = purchaseItemTypeMap.get(item.purchaseItemId);

          if (itemType !== "medicine" && itemType !== undefined) continue;

          const plan = restorationPlans[item.purchaseItemId] || [];

          for (const entry of plan) {
            const currentStockData = stockDocCache[entry.stockRef.path];

            if (!currentStockData) continue;

            // Back to the pool it left. Crediting currentStock regardless
            // silently converted doctor-received scheme stock into bought
            // stock — sellable, and valued at the wrong price.
            const pool = entry.isSchemeStock ? "schemeStock" : "currentStock";
            const newStock = (currentStockData[pool] || 0) + entry.quantity;

            const docId = entry.stockRef.id;
            const existing = restoreUpdateByDocId.get(docId);

            restoreUpdateByDocId.set(docId, {
              stockRef: entry.stockRef,
              data: {
                ...(existing?.data || {}),
                [pool]: newStock,
                updatedBy: returnData.createdBy,
                updatedAt: now,
              },
            });
            // Keep the cache in sync in case a later plan entry (a
            // different item) touches the same batch doc again in this
            // same transaction.
            currentStockData[pool] = newStock;

            // The sale decremented the medicine's roll-up total; the return
            // never put it back, so every return left medicines.totalStock
            // permanently below the sum of its batches. Two numbers that are
            // meant to agree, drifting silently.
            if (!parentRestores[item.medicineId]) {
              parentRestores[item.medicineId] = {
                regularQty: 0,
                schemeQty: 0,
              };
            }
            if (entry.isSchemeStock) {
              parentRestores[item.medicineId].schemeQty += entry.quantity;
            } else {
              parentRestores[item.medicineId].regularQty += entry.quantity;
            }

            const logRef = doc(collection(db, "stockTransactions"));

            transaction.set(logRef, {
              medicineId: item.medicineId,
              type: "returned",
              quantity: entry.quantity,
              previousStock: newStock - entry.quantity,
              newStock,
              // Which pool the quantity went back to, so the movement can be
              // traced the same way a sale's can.
              isSchemeStock: entry.isSchemeStock,
              unitPrice: Math.abs(item.amount / item.quantity),
              totalAmount: Math.abs(
                (item.amount / item.quantity) * entry.quantity,
              ),
              referenceId: originalPurchase.purchaseNo || purchaseId,
              reason: item.reason || "Return from pharmacy sale",
              clinicId: returnData.clinicId,
              branchId: returnData.branchId,
              createdBy: returnData.createdBy,
              createdAt: now,
            });
          }
        }

        for (const update of restoreUpdateByDocId.values()) {
          transaction.update(update.stockRef, update.data);
        }

        // Put the medicine's roll-up total back, matching the decrement the
        // sale applied. Without this every return left medicines.totalStock
        // permanently below the sum of its own batches.
        for (const [medicineId, qty] of Object.entries(parentRestores)) {
          const updates: any = {};

          if (qty.regularQty > 0) updates.totalStock = increment(qty.regularQty);
          if (qty.schemeQty > 0) {
            updates.totalSchemeStock = increment(qty.schemeQty);
          }
          if (Object.keys(updates).length > 0) {
            transaction.update(
              doc(collection(db, "medicines"), medicineId),
              updates,
            );
          }
        }

        return {
          generatedId,
          outboxId: returnOutboxRef.id,
          // The inline attempt must send THIS payload, not rebuild its own —
          // a second payload would carry a different idempotency key and the
          // same return would be filed twice.
          queuedPayload: returnPayload,
        };
      });

      const returnId = txOutcome.generatedId;

      // Java backend + MySQL is the sole authority for IRD sync (see the
      // matching comment in createMedicinePurchase). Stock has already been
      // restored and the return has already happened by this point, so a
      // sync failure here is logged, not thrown.
      try {
        const purchaseDoc = await getDoc(purchaseRef);

        if (purchaseDoc.exists()) {
          const purchase = purchaseDoc.data() as MedicinePurchase;
          const { billingApi } = await import("./api/billingApi");

          // Send the exact payload that was queued inside the transaction.
          // Rebuilding it here would produce a different idempotency key, and
          // the inline attempt and the poller would each file their own
          // credit note for the same return.
          const payload = txOutcome.queuedPayload;

          const result = await billingApi.createInvoice(payload);

          if (result?.id) {
            console.log(
              "Pharmacy return synced to Java backend with ID:",
              result.id,
            );

            // Persist the sync outcome onto the specific return record so it
            // can be audited/retried later — the return lives nested inside
            // the purchase doc's `returns` array, so update it by matching id.
            const updatedReturns = (purchase.returns || []).map((r: any) =>
              r.id === returnId
                ? {
                    ...r,
                    javaInvoiceId: result.id,
                    irdSynced: Boolean(result.irdSynced),
                    cbmsResponseCode: result.cbmsResponseCode || null,
                  }
                : r,
            );

            await updateDoc(purchaseRef, { returns: updatedReturns });
          }
        }
      } catch (javaError: any) {
        // No longer silently lost: the queue entry written inside the return
        // transaction still holds the full filing, and the backend poller
        // will drain it. Record why the inline attempt failed so the reason
        // survives a page reload.
        console.warn(
          "Pharmacy return saved; ledger filing deferred to the queue:",
          javaError.message || javaError,
        );
        try {
          const pendingForReturn = await getDocs(
            query(
              collection(db, BILLING_SYNC_OUTBOX_COLLECTION),
              where("returnRecordId", "==", returnId),
              where("clinicId", "==", returnData.clinicId),
            ),
          );

          await Promise.all(
            pendingForReturn.docs.map((entry) =>
              updateDoc(entry.ref, {
                lastError: javaError.message || String(javaError),
                attempts: increment(1),
              }),
            ),
          );
        } catch {
          // The entry still exists and is still pending — that is what matters.
        }
      }

      return returnId;
    } catch (error) {
      console.error("Error creating medicine purchase return:", error);
      throw error;
    }
  },

  /**
   * Get purchases by payment status
   */
  async getMedicinePurchasesByPaymentStatus(
    clinicId: string,
    paymentStatus: "paid" | "pending" | "partial",
  ): Promise<MedicinePurchase[]> {
    try {
      // clinicId was accepted as a parameter but never actually used to
      // filter — every clinic's purchases matching paymentStatus (and
      // branchId, if given) were being returned. Real cross-tenant leak.
      const purchasesRef = collection(db, MEDICINE_PURCHASES_COLLECTION);
      let q = query(
        purchasesRef,
        where("clinicId", "==", clinicId),
        where("paymentStatus", "==", paymentStatus),
      );


      const querySnapshot = await getDocs(q);

      return querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          purchaseDate: data.purchaseDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicinePurchase;
      });
    } catch (error) {
      console.error(
        "Error getting medicine purchases by payment status:",
        error,
      );
      throw error;
    }
  },

  // =================== MEDICINE USAGE ===================

  /**
   * Create a new medicine usage record
   */
  async createMedicineUsage(
    usageData: Omit<MedicineUsage, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      const usageRef = collection(db, MEDICINE_USAGE_COLLECTION);

      const now = Timestamp.now();
      const data = {
        ...usageData,
        createdAt: now,
        updatedAt: now,
      };

      const docRef = await addDoc(usageRef, data);

      console.log("Medicine usage created with ID:", docRef.id);

      return docRef.id;
    } catch (error) {
      console.error("Error creating medicine usage:", error);
      throw error;
    }
  },

  /**
   * Get a medicine usage record by ID
   */
  async getMedicineUsageById(id: string): Promise<MedicineUsage | null> {
    try {
      const docRef = doc(db, MEDICINE_USAGE_COLLECTION, id);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = docSnap.data();

        return {
          id: docSnap.id,
          ...data,
          usageDate: data.usageDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicineUsage;
      }

      return null;
    } catch (error) {
      console.error("Error getting medicine usage:", error);
      throw error;
    }
  },

  /**
   * Get all medicine usage records for a clinic
   */
  async getMedicineUsageByClinic(
    clinicId: string,
  ): Promise<MedicineUsage[]> {
    try {
      const usageRef = collection(db, MEDICINE_USAGE_COLLECTION);
      let q = query(usageRef, where("clinicId", "==", clinicId));

      // Filter by branch if specified

      const querySnapshot = await getDocs(q);

      return querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          usageDate: data.usageDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicineUsage;
      });
    } catch (error) {
      console.error("Error getting medicine usage records:", error);
      throw error;
    }
  },

  /**
   * Get medicine usage records for a specific medicine
   */
  async getMedicineUsageByMedicine(
    clinicId: string,
    medicineId: string,
  ): Promise<MedicineUsage[]> {
    try {
      const usageRef = collection(db, MEDICINE_USAGE_COLLECTION);
      let q = query(
        usageRef,
        where("clinicId", "==", clinicId),
        where("medicineId", "==", medicineId),
      );


      const querySnapshot = await getDocs(q);

      return querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          usageDate: data.usageDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicineUsage;
      });
    } catch (error) {
      console.error("Error getting medicine usage by medicine:", error);
      throw error;
    }
  },

  /**
   * Get medicine usage records for a specific patient
   */
  async getMedicineUsageByPatient(
    clinicId: string,
    patientId: string,
  ): Promise<MedicineUsage[]> {
    try {
      const usageRef = collection(db, MEDICINE_USAGE_COLLECTION);
      let q = query(
        usageRef,
        where("clinicId", "==", clinicId),
        where("patientId", "==", patientId),
      );


      const querySnapshot = await getDocs(q);

      return querySnapshot.docs.map((doc) => {
        const data = doc.data();

        return {
          id: doc.id,
          ...data,
          usageDate: data.usageDate?.toDate(),
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as MedicineUsage;
      });
    } catch (error) {
      console.error("Error getting medicine usage by patient:", error);
      throw error;
    }
  },

  /**
   * Update a medicine usage record
   */
  async updateMedicineUsage(
    id: string,
    updateData: Partial<Omit<MedicineUsage, "id" | "createdAt" | "updatedAt">>,
  ): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_USAGE_COLLECTION, id);

      await updateDoc(docRef, {
        ...updateData,
        updatedAt: Timestamp.now(),
      });
    } catch (error) {
      console.error("Error updating medicine usage:", error);
      throw error;
    }
  },

  /**
   * Delete a medicine usage record
   */
  async deleteMedicineUsage(id: string): Promise<void> {
    try {
      const docRef = doc(db, MEDICINE_USAGE_COLLECTION, id);

      await deleteDoc(docRef);
    } catch (error) {
      console.error("Error deleting medicine usage:", error);
      throw error;
    }
  },

  // =================== REPORTING & ANALYTICS ===================

  /**
   * Get purchase summary for a date range
   */
  async getPurchaseSummary(
    clinicId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<{
    totalPurchases: number;
    totalAmount: number;
    totalItems: number;
    averageOrderValue: number;
  }> {
    try {
      const purchases = await this.getMedicinePurchasesByClinic(clinicId);

      const filteredPurchases = purchases.filter(
        (purchase) =>
          purchase.purchaseDate >= startDate &&
          purchase.purchaseDate <= endDate,
      );

      const totalPurchases = filteredPurchases.length;
      const totalAmount = filteredPurchases.reduce(
        (sum, purchase) => sum + purchase.netAmount,
        0,
      );
      const totalItems = filteredPurchases.reduce(
        (sum, purchase) =>
          sum +
          purchase.items.reduce((itemSum, item) => itemSum + item.quantity, 0),
        0,
      );
      const averageOrderValue =
        totalPurchases > 0 ? totalAmount / totalPurchases : 0;

      return {
        totalPurchases,
        totalAmount,
        totalItems,
        averageOrderValue,
      };
    } catch (error) {
      console.error("Error getting purchase summary:", error);
      throw error;
    }
  },

  /**
   * Get usage summary for a date range
   */
  async getUsageSummary(
    clinicId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<{
    totalUsageRecords: number;
    totalQuantityUsed: number;
    mostUsedMedicines: Array<{
      medicineId: string;
      medicineName: string;
      totalUsed: number;
    }>;
  }> {
    try {
      const usageRecords = await this.getMedicineUsageByClinic(clinicId);

      const filteredUsage = usageRecords.filter(
        (usage) => usage.usageDate >= startDate && usage.usageDate <= endDate,
      );

      const totalUsageRecords = filteredUsage.length;
      const totalQuantityUsed = filteredUsage.reduce(
        (sum, usage) => sum + usage.quantityUsed,
        0,
      );

      // Calculate most used medicines
      const medicineUsageMap = new Map<
        string,
        { medicineName: string; totalUsed: number }
      >();

      filteredUsage.forEach((usage) => {
        const existing = medicineUsageMap.get(usage.medicineId);

        if (existing) {
          existing.totalUsed += usage.quantityUsed;
        } else {
          medicineUsageMap.set(usage.medicineId, {
            medicineName: usage.medicineName,
            totalUsed: usage.quantityUsed,
          });
        }
      });

      const mostUsedMedicines = Array.from(medicineUsageMap.entries())
        .map(([medicineId, data]) => ({
          medicineId,
          medicineName: data.medicineName,
          totalUsed: data.totalUsed,
        }))
        .sort((a, b) => b.totalUsed - a.totalUsed)
        .slice(0, 10); // Top 10 most used medicines

      return {
        totalUsageRecords,
        totalQuantityUsed,
        mostUsedMedicines,
      };
    } catch (error) {
      console.error("Error getting usage summary:", error);
      throw error;
    }
  },

  // =================== PHARMACY SETTINGS ===================

  /**
   * Get pharmacy settings for a clinic/branch
   */
  async getPharmacySettings(
    clinicId: string,
  ): Promise<PharmacySettings | null> {
    try {
      const settingsRef = collection(db, PHARMACY_SETTINGS_COLLECTION);
      let q = query(settingsRef, where("clinicId", "==", clinicId));


      const querySnapshot = await getDocs(q);

      if (!querySnapshot.empty) {
        const doc = querySnapshot.docs[0];
        const data = doc.data();

        return {
          ...data,
          id: doc.id,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        } as PharmacySettings;
      }

      return null;
    } catch (error) {
      console.error("Error getting pharmacy settings:", error);
      throw error;
    }
  },

  /**
   * Create or update pharmacy settings
   */
  async savePharmacySettings(
    settingsData: Omit<PharmacySettings, "id" | "createdAt" | "updatedAt">,
  ): Promise<string> {
    try {
      // Check if settings already exist
      const existingSettings = await this.getPharmacySettings(
        settingsData.clinicId,
        settingsData.branchId,
      );

      const now = Timestamp.now();

      if (existingSettings) {
        // Update existing settings
        const docRef = doc(
          db,
          PHARMACY_SETTINGS_COLLECTION,
          existingSettings.id,
        );

        await updateDoc(docRef, {
          ...settingsData,
          updatedAt: now,
        });

        return existingSettings.id;
      } else {
        // Create new settings with deterministic ID so future look-ups are cheap
        const docId = settingsData.branchId
          ? `${settingsData.clinicId}_${settingsData.branchId}`
          : settingsData.clinicId;
        const docRef = doc(db, PHARMACY_SETTINGS_COLLECTION, docId);
        const data = {
          ...settingsData,
          id: docId,
          createdAt: now,
          updatedAt: now,
        };

        await setDoc(docRef, data);
        console.log("Pharmacy settings created with ID:", docRef.id);

        return docRef.id;
      }
    } catch (error) {
      console.error("Error saving pharmacy settings:", error);
      throw error;
    }
  },

  /**
   * Get default pharmacy settings for new clinics
   */
  getDefaultPharmacySettings(): PharmacySettings {
    const defaultPaymentMethods: PaymentMethod[] = [
      {
        id: "cash",
        name: "Cash",
        key: "cash",
        isEnabled: true,
        requiresReference: false,
        icon: "💵",
        description: "Cash payment",
        isCustom: false,
        createdAt: new Date(),
      },
      {
        id: "card",
        name: "Credit/Debit Card",
        key: "card",
        isEnabled: true,
        requiresReference: true,
        icon: "💳",
        description: "Credit or debit card payment",
        isCustom: false,
        createdAt: new Date(),
      },
      {
        id: "bank_transfer",
        name: "Bank Transfer",
        key: "bank_transfer",
        isEnabled: true,
        requiresReference: true,
        icon: "🏦",
        description: "Bank transfer or wire payment",
        isCustom: false,
        createdAt: new Date(),
      },
      {
        id: "mobile_banking",
        name: "Mobile Banking",
        key: "mobile_banking",
        isEnabled: true,
        requiresReference: true,
        icon: "📱",
        description: "Mobile banking apps (eSewa, Khalti, etc.)",
        isCustom: false,
        createdAt: new Date(),
      },
    ];

    return {
      id: "",
      clinicId: "",
      branchId: "",
      // Tax Configuration
      defaultTaxPercentage: 13, // Default VAT in Nepal
      enableTax: true,
      taxLabel: "VAT",

      // Payment Methods Configuration
      enabledPaymentMethods: defaultPaymentMethods,
      defaultPaymentMethod: "cash",

      // Other Settings
      enableDiscount: true,
      defaultDiscountPercentage: 0,
      invoicePrefix: "INV",
      nextInvoiceNumber: 1001,

      // Metadata
      createdAt: new Date(),
      updatedAt: new Date(),
      updatedBy: "",
    };
  },

  // Helper function to generate unique key from name
  generatePaymentMethodKey(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "") // Remove special characters
      .replace(/\s+/g, "_") // Replace spaces with underscores
      .substring(0, 20); // Limit length
  },

  // Add a new custom payment method
  async addPaymentMethod(
    clinicId: string,
    paymentMethodData: Omit<
      PaymentMethod,
      "id" | "key" | "isCustom" | "createdAt"
    >,
  ): Promise<string> {
    try {
      const id = doc(collection(db, "temp")).id; // Generate unique ID
      const key = this.generatePaymentMethodKey(paymentMethodData.name);

      const newPaymentMethod: PaymentMethod = {
        ...paymentMethodData,
        id,
        key,
        isCustom: true,
        createdAt: new Date(),
      };

      // Get current settings or create default ones
      let currentSettings = await this.getPharmacySettings(clinicId);

      if (!currentSettings) {
        // Create default settings if they don't exist
        const defaultSettings = this.getDefaultPharmacySettings();
        const settingsData = {
          ...defaultSettings,
          clinicId,
          branchId: clinicId || "",
          updatedBy: "", // Will be set by the caller
        };

        // Save default settings first
        await this.savePharmacySettings(settingsData);

        // Get the newly created settings
        currentSettings = await this.getPharmacySettings(clinicId);

        if (!currentSettings) {
          throw new Error("Failed to create default pharmacy settings");
        }
      }

      // Check if key already exists
      const keyExists = currentSettings.enabledPaymentMethods.some(
        (pm) => pm.key === key,
      );

      if (keyExists) {
        throw new Error("A payment method with this name already exists");
      }

      // Add to existing payment methods
      const updatedSettings: Omit<
        PharmacySettings,
        "id" | "createdAt" | "updatedAt"
      > = {
        ...currentSettings,
        enabledPaymentMethods: [
          ...currentSettings.enabledPaymentMethods,
          newPaymentMethod,
        ],
      };

      await this.savePharmacySettings(updatedSettings);

      return id;
    } catch (error) {
      console.error("Error adding payment method:", error);
      throw error;
    }
  },

  // Update an existing payment method
  async updatePaymentMethod(
    clinicId: string,
    paymentMethodId: string,
    updates: Partial<Omit<PaymentMethod, "id" | "isCustom" | "createdAt">>,
  ): Promise<void> {
    try {
      const currentSettings = await this.getPharmacySettings(clinicId);

      if (!currentSettings) {
        throw new Error(
          "Pharmacy settings not found. Please save settings first.",
        );
      }

      // `key` is intentionally immutable once set at creation — it's the
      // value actually stored on every sale (paymentType) and on
      // PharmacySettings.defaultPaymentMethod, neither of which is a live
      // join back to this document. Regenerating it here used to mean:
      // renaming "Cash" to "Cash Payment" silently changed its key, which
      // left defaultPaymentMethod pointing at a key that no longer
      // existed (blocking the next settings save entirely, since "the
      // default payment method must be enabled" could never pass again)
      // and broke looking up the payment method label on every past sale
      // that stored the old key. `id` is the stable identifier this
      // function already looks entries up by — `key` just never needs to
      // move once a sale has been able to reference it.
      const updatedPaymentMethods = currentSettings.enabledPaymentMethods.map(
        (pm) => (pm.id === paymentMethodId ? { ...pm, ...updates, key: pm.key } : pm),
      );

      const updatedSettings: Omit<
        PharmacySettings,
        "id" | "createdAt" | "updatedAt"
      > = {
        ...currentSettings,
        enabledPaymentMethods: updatedPaymentMethods,
      };

      await this.savePharmacySettings(updatedSettings);
    } catch (error) {
      console.error("Error updating payment method:", error);
      throw error;
    }
  },

  // Delete a payment method
  async deletePaymentMethod(
    clinicId: string,
    paymentMethodId: string,
  ): Promise<void> {
    try {
      const currentSettings = await this.getPharmacySettings(clinicId);

      if (!currentSettings) {
        throw new Error(
          "Pharmacy settings not found. Please save settings first.",
        );
      }

      // Find the payment method to delete
      const paymentMethodToDelete = currentSettings.enabledPaymentMethods.find(
        (pm) => pm.id === paymentMethodId,
      );

      if (!paymentMethodToDelete) {
        throw new Error("Payment method not found");
      }

      // Don't allow deleting non-custom payment methods
      if (!paymentMethodToDelete.isCustom) {
        throw new Error("Cannot delete default payment methods");
      }

      // Remove from payment methods array
      const updatedPaymentMethods =
        currentSettings.enabledPaymentMethods.filter(
          (pm) => pm.id !== paymentMethodId,
        );

      // If this was the default payment method, set a new default
      let newDefaultPaymentMethod = currentSettings.defaultPaymentMethod;

      if (currentSettings.defaultPaymentMethod === paymentMethodToDelete.key) {
        const enabledMethod = updatedPaymentMethods.find((pm) => pm.isEnabled);

        newDefaultPaymentMethod = enabledMethod ? enabledMethod.key : "cash";
      }

      const updatedSettings: Omit<
        PharmacySettings,
        "id" | "createdAt" | "updatedAt"
      > = {
        ...currentSettings,
        enabledPaymentMethods: updatedPaymentMethods,
        defaultPaymentMethod: newDefaultPaymentMethod,
      };

      await this.savePharmacySettings(updatedSettings);
    } catch (error) {
      console.error("Error deleting payment method:", error);
      throw error;
    }
  },
};

export default pharmacyService;

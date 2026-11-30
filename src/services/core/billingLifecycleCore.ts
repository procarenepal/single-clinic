import { InvoiceResponseDto } from "../api/billingApi";
import type {
  TaxEngineCalculationInput,
  TaxEngineItemInput,
  TaxEngineResult,
} from "../../utils/taxEngine";

/**
 * Shared lock/compliance-guard logic for appointment and pathology billing.
 * Both domains independently implement the same IRD compliance rule
 * ("once an invoice is finalized/IRD-synced, financial fields are frozen and
 * everything else is append-only/allowlisted") — this was the exact logic
 * that needed the same bugfix applied twice, separately, in both files
 * (the clause-ट "any data" guard extension). Centralizing it here means a
 * future fix only needs to happen once.
 *
 * Deliberately NOT extended to pharmacy — pharmacy has no draft/finalized
 * status concept (sync state alone gates its lock), and is a different,
 * correct design (see the billing-unification plan).
 */

export interface LockableRecord {
  irdSynced?: boolean;
  status?: string;
}

/**
 * Whether a billing record is IRD-locked. `extraLockedStatuses` lets each
 * domain preserve its own exact locking rule — e.g. pathology additionally
 * locks on `status === "paid"`, which appointment billing does not.
 */
export function isRecordLocked(
  record: LockableRecord,
  extraLockedStatuses: string[] = [],
): boolean {
  return Boolean(
    record.irdSynced ||
      record.status === "finalized" ||
      (record.status !== undefined && extraLockedStatuses.includes(record.status)),
  );
}

/**
 * What to call a billing record's lifecycle stage on screen.
 *
 * `status` stays "draft" for the entire normal life of an invoice —
 * `finalizeInvoice` is a deliberate, optional lock-down a user performs, and
 * nothing in the ordinary flow advances the field (see irdCbmsService's note
 * on the same point). Printing the raw value therefore labelled 243 of 243
 * paid, IRD-filed invoices "Draft", which reads as "not a real invoice yet"
 * to anyone looking at one — the clinic reported exactly that.
 *
 * "Draft" is reserved for what it actually describes: an invoice not yet
 * filed with IRD. Once filed it is issued, whether or not someone later
 * chose to finalize it.
 */
export function invoiceStageLabel(record: {
  status?: string;
  irdSynced?: boolean;
}): string {
  if (record.status === "cancelled") return "Cancelled";
  if (record.status === "finalized") return "Finalized";
  if (record.irdSynced) return "Issued";

  return "Draft (not yet filed)";
}

/**
 * A doctor's type as a billing record spells it.
 *
 * The two models disagree on the word: a Doctor is "regular" | "visiting",
 * a billing record is "regular" | "visitor". Four call sites already
 * translated with an inline ternary and two did not — the Billing Counter
 * hardcoded "regular" regardless of who was selected, and the front-office
 * desk passed the Doctor's own "visiting" straight through behind a cast,
 * putting a value outside the declared union into Firestore. Live data
 * carries both mistakes.
 *
 * One function so the next writer cannot invent a seventh spelling.
 */
export function billingDoctorType(
  doctor?: { doctorType?: string } | null,
): "regular" | "visitor" {
  return doctor?.doctorType === "visiting" || doctor?.doctorType === "visitor"
    ? "visitor"
    : "regular";
}

export interface FinancialGuardConfig {
  /** Numeric field names whose change counts as "altering financials". */
  financialKeys: string[];
  /** Field names always permitted to change post-finalization (system-driven bookkeeping). */
  allowlist: string[];
  /** Exact error message when a financial field changes on a locked record. */
  financialErrorMessage: string;
  /** Exact error message when `notes` is rewritten (not appended to) on a locked record. */
  notesErrorMessage: string;
  /** Exact error message when any other non-allowlisted field changes on a locked record. */
  dataErrorMessage: string;
}

/**
 * The full clause-ट compliance guard: throws if a locked record's financial
 * fields, items, notes (non-append), or any other non-allowlisted field is
 * being changed. No-op (and returns false) if the record isn't locked.
 * Returns whether financial fields were altered, in case the caller wants
 * that information when the record ISN'T locked (e.g. for logging).
 */
export function assertFinancialFieldsUnlocked(
  existing: Record<string, any>,
  billingData: Record<string, any>,
  locked: boolean,
  config: FinancialGuardConfig,
): boolean {
  const simpleValuesChanged = config.financialKeys.some((k) => {
    if (k in billingData) {
      return (billingData[k] || 0) !== (existing[k] || 0);
    }
    return false;
  });

  const itemsChanged =
    "items" in billingData &&
    JSON.stringify(billingData.items) !== JSON.stringify(existing.items);

  const isAlteringFinancials = simpleValuesChanged || itemsChanged;

  if (!locked) {
    return isAlteringFinancials;
  }

  if (isAlteringFinancials) {
    throw new Error(config.financialErrorMessage);
  }

  for (const key of Object.keys(billingData)) {
    if (config.financialKeys.includes(key) || key === "items") continue;
    if (config.allowlist.includes(key)) continue;

    if (key === "notes") {
      const oldNotes = existing.notes || "";
      const newNotes = billingData.notes || "";

      if (newNotes === oldNotes || newNotes.startsWith(oldNotes)) continue;

      throw new Error(config.notesErrorMessage);
    }

    const oldVal = existing[key];
    const newVal = billingData[key];
    const changed =
      typeof newVal === "object" && newVal !== null
        ? JSON.stringify(newVal) !== JSON.stringify(oldVal)
        : newVal !== oldVal;

    if (changed) {
      throw new Error(config.dataErrorMessage);
    }
  }

  return isAlteringFinancials;
}

/* ------------------------------------------------------------------ *
 * Create-time sequencing: Java/IRD ledger first, Firestore copy second
 * ------------------------------------------------------------------ */

/**
 * Guard against submitting an invoice while offline. The Java backend is the
 * authoritative ledger — a create attempted with no connection should fail
 * fast with a clear message rather than surfacing a raw network error.
 */
export function assertOnline(): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error(
      "You appear to be offline. Please check your internet connection and try again.",
    );
  }
}

/**
 * A credit note always carries the "CN" prefix so it's distinguishable from
 * a normal sale; otherwise the clinic's configured prefix is used (undefined
 * lets the Java backend apply its own default).
 */
export function resolveInvoicePrefix(
  isCreditNote: boolean,
  configuredPrefix?: string | null,
): string | undefined {
  return isCreditNote ? "CN" : configuredPrefix || undefined;
}

/**
 * The Java/IRD sync fields every domain persists verbatim onto its Firestore
 * copy of an invoice, derived from the backend's authoritative response.
 */
export function javaResultSyncFields(javaResult: InvoiceResponseDto) {
  return {
    javaInvoiceId: javaResult.id,
    irdSynced: Boolean(javaResult.irdSynced),
    irdSyncDate: javaResult.irdSyncDate ? new Date(javaResult.irdSyncDate) : null,
    cbmsResponseCode: javaResult.cbmsResponseCode || null,
  };
}

/**
 * The invoice-creation ordering every domain must follow: call the Java
 * backend FIRST and BLOCKING (it is the authoritative ledger and IRD sync
 * point), verify it returned a real invoice number, and only then write the
 * local Firestore copy.
 *
 * A Java failure propagates untouched — we never create a Firestore invoice
 * with no backing ledger entry. A Firestore failure AFTER the ledger entry
 * exists is rewritten into a resubmit-safe message instead: the invoice is
 * already filed, and the shared idempotencyKey means retrying returns that
 * same invoice rather than creating a duplicate.
 */
export async function runBlockingJavaSyncThenFirestoreWrite<R>(
  createInvoice: () => Promise<InvoiceResponseDto>,
  writeToFirestore: (javaResult: InvoiceResponseDto) => Promise<R>,
  domainLabel: string,
): Promise<R> {
  const javaResult = await createInvoice();

  if (!javaResult?.invoiceNumber) {
    throw new Error(
      "Java backend did not return an invoice number — invoice was not created.",
    );
  }

  try {
    return await writeToFirestore(javaResult);
  } catch (error) {
    console.error(`Error creating ${domainLabel} billing:`, error);
    throw new Error(
      `Invoice ${javaResult.invoiceNumber} was recorded but could not be saved locally. Please try again — this will not create a duplicate.`,
    );
  }
}

/**
 * Where the Firestore copy of this invoice belongs.
 *
 * The backend's create endpoint is idempotent: resend the same invoice and it
 * returns the one it already made rather than minting a duplicate ledger row.
 * That is the right behaviour for the tax ledger, but the client had no way to
 * notice it had happened — it wrote a brand-new Firestore document every time,
 * so one ledger row ended up with two app invoices showing the same number.
 *
 * The response carries the pointer the ledger row actually holds, so a replay
 * is detectable: the returned sourceDocId is the document the FIRST create
 * used, not the id we just minted. Resolving the write target from that
 * pointer keeps one invariant true — the Firestore document for a ledger row
 * is the document that ledger row points at.
 *
 * A replay whose target is missing (a pointer left dangling by an earlier
 * failure) is still written, which repairs the dangle instead of adding a
 * second document beside it.
 */
export function resolveReplayTarget(
  javaResult: InvoiceResponseDto,
  intendedDocId: string,
): { isReplay: boolean; targetDocId: string } {
  const pointer = javaResult.sourceDocId;

  if (!pointer || pointer === intendedDocId) {
    return { isReplay: false, targetDocId: intendedDocId };
  }

  return { isReplay: true, targetDocId: pointer };
}

/* ------------------------------------------------------------------ *
 * Credit notes
 * ------------------------------------------------------------------ */

/** The minimal shape a billing record must have to be credit-notable. */
export interface CreditNotableBilling {
  id: string;
  invoiceNumber: string;
  items: Array<Record<string, any>>;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  notes?: string;
  [key: string]: any;
}

export interface CreditNoteSkeletonOptions {
  reason: string;
  createdBy: string;
  /**
   * Portion of the original invoice to reverse. Omit (or pass 1) for a full
   * reversal, which negates the stored amounts exactly. A ratio below 1
   * scales every amount and rounds to 2dp — this app's IRD monetary
   * convention (see taxEngine.ts), since an arbitrary ratio (e.g. 2/7 unused
   * sessions) otherwise produces floating-point artifacts on a document
   * that gets filed with the tax authority.
   */
  ratio?: number;
  /**
   * Domain-specific numeric fields to negate/scale alongside the shared set
   * — e.g. appointment billing's itemDiscountAmount/mainDiscountAmount,
   * which pathology billing doesn't have.
   */
  extraNegatedFields?: string[];
  /** How the reversed amount is actually being given back — see creditNoteDocumentTail. */
  refundMethod?: string;
  /** The non-wallet portion of refundMethod's amount — see creditNoteDocumentTail. */
  refundedAmount?: number;
}

/**
 * The groundwork every credit note document shares, regardless of whether it
 * reverses the whole invoice, a ratio of it, or a hand-picked subset of
 * items (see buildCreditNoteSkeleton and buildItemizedCreditNoteSkeleton):
 * carries the original's other fields forward (minus its own identity),
 * links back to it, and resets IRD/payment state so it files as its own
 * fresh document. Callers add their own items/amounts/notes on top — this
 * deliberately sets neither, so there's nothing for a caller's later spread
 * of those fields to collide with.
 */
function creditNoteDocumentTail<T extends CreditNotableBilling>(
  original: T,
  options: {
    reason: string;
    createdBy: string;
    refundMethod?: string;
    refundedAmount?: number;
  },
): Record<string, any> {
  const { reason, createdBy, refundMethod, refundedAmount } = options;

  // Strip id/createdAt/updatedAt before spreading — `...original` alone
  // would otherwise carry the ORIGINAL invoice's Firestore doc-id into this
  // new document as a plain field, which then silently overrides the credit
  // note's own doc-id everywhere it's read back.
  const {
    id: _originalId,
    createdAt: _originalCreatedAt,
    updatedAt: _originalUpdatedAt,
    // An idempotency discriminator identifies ONE filing. Inheriting the
    // original's would make this credit note claim to be that same filing —
    // harmless only by luck today (negated amounts change the content hash),
    // but it would silently collapse any future same-amount document built
    // from an invoice into the original instead of filing it.
    idempotencyDiscriminator: _originalDiscriminator,
    ...originalWithoutId
  } = original as T & { idempotencyDiscriminator?: string };

  return {
    ...originalWithoutId,
    invoiceNumber: "", // resolved by the Java backend; overwritten in createBilling
    invoiceDate: new Date(),
    // A credit note belongs to the Nepali fiscal year of the invoice it
    // reverses, not to today — filing it against the current year would
    // alter tax semantics (unifiedBillingService.ts's dispensing credit-note
    // path already gets this right; this carries the same original date
    // through for the non-dispensing path, since invoiceDate just above is
    // overwritten to today for display and can no longer supply it).
    originalInvoiceDateForFiscalYear: original.invoiceDate,

    // Mark as paid since it's a refund
    status: "finalized",
    paymentStatus: "paid",
    balanceAmount: 0,

    // Credit note links
    isCreditNote: true,
    linkedInvoiceId: original.id,
    linkedInvoiceNumber: original.invoiceNumber,
    creditNoteReason: reason,
    // How the reversed amount was actually given back (cash / card / wallet
    // / other) — pure reporting metadata read by
    // dailyReportService.getDailyReportData to feed cashLedgerCore's Cash
    // Collection figure. Set once, here, at creation — never revised after
    // (this document's financial fields are frozen the same way every
    // other billing record's are once synced; see
    // assertFinancialFieldsUnlocked). Mirrors
    // MedicinePurchaseReturn.refundMethod, which pharmacy's own return flow
    // has always captured. Deliberately NOT part of buildInvoicePayload —
    // IRD/CBMS has no concept of this field and never sees it; only the
    // reversal's amounts and its mandatory reason are filed.
    ...(refundMethod ? { refundMethod } : {}),
    // The estimated non-wallet cash/card amount this credit note actually
    // hands back — distinct from totalAmount (the full accounting
    // reversal, which can exceed what was ever collected, since a credit
    // note only requires IRD sync, not a paid balance). Computed once by
    // the caller from the ORIGINAL invoice's paidAmount minus its
    // wallet-refundable share (see walletRefundableAmount), scaled by the
    // same ratio used for commissions/wallet refund. Read by
    // dailyReportService alongside refundMethod; omitted (not zero) when
    // there was nothing to refund, so a reader can tell "no payment" apart
    // from "refunded zero".
    ...(refundedAmount !== undefined ? { refundedAmount } : {}),

    // Reset sync status — the credit note files with IRD as its own document
    irdSynced: false,
    irdSyncDate: undefined,
    cbmsResponseCode: undefined,

    createdBy,
    finalizedBy: createdBy,
    finalizedAt: new Date(),

    // Remove old payment history
    paymentHistory: [],
  };
}

/**
 * Negates/scales an invoice's referral-commission display fields —
 * appointment billing's `referralCommissionAmount` and `referrals[]`
 * (each entry's `commissionAmount`), pathology's `referringDoctors[]`
 * (each entry's `calculatedAmount`) — by the SAME function a caller used to
 * reverse the invoice's own amounts, so the credit note's copy of "what did
 * this invoice owe a referrer" stays consistent with what it owes the
 * ORIGINAL rather than a doubled or stale figure. `reverse` is either
 * buildCreditNoteSkeleton's full/ratio negator or an equivalent one an
 * itemized caller builds from its own invoice-wide ratio — see
 * buildItemizedCreditNoteSkeleton. Only the fields present on `original`
 * are returned, so a pathology billing (no `referrals`) or an appointment
 * billing (no `referringDoctors`) never gains a field it never had.
 */
function reverseReferralFields(
  original: Record<string, any>,
  reverse: (n: number) => number,
): Record<string, any> {
  const out: Record<string, any> = {};

  if (original.referralCommissionAmount !== undefined) {
    out.referralCommissionAmount = reverse(
      original.referralCommissionAmount || 0,
    );
  }

  if (Array.isArray(original.referrals)) {
    out.referrals = original.referrals.map((r: Record<string, any>) => ({
      ...r,
      commissionAmount: reverse(r.commissionAmount || 0),
    }));
  }

  if (Array.isArray(original.referringDoctors)) {
    out.referringDoctors = original.referringDoctors.map(
      (rd: Record<string, any>) => ({
        ...rd,
        calculatedAmount: reverse(rd.calculatedAmount || 0),
      }),
    );
  }

  return out;
}

/**
 * Build the credit-note (sales return) document for an invoice: every amount
 * negated (or scaled, for a partial reversal), linked back to the original,
 * sync status reset so it files with IRD as its own /api/billreturn document,
 * and payment history cleared.
 *
 * Returns a plain data object — the caller passes it to its own
 * `createBilling`, which is what actually submits it to Java/IRD and assigns
 * the real invoice number.
 */
export function buildCreditNoteSkeleton<T extends CreditNotableBilling>(
  original: T,
  options: CreditNoteSkeletonOptions,
): Omit<T, "id" | "createdAt" | "updatedAt"> {
  const { reason, createdBy, ratio, extraNegatedFields = [], refundMethod, refundedAmount } = options;

  // `ratio` present at all means the partial path, which always re-rounds —
  // keeping this keyed on presence rather than on `ratio < 1` means a
  // caller passing exactly 1.0 still gets the partial path's rounding
  // semantics, identical to the standalone implementation this replaced.
  const isPartial = ratio !== undefined;
  const scale = ratio ?? 1;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  // A full reversal negates the stored (already 2dp) amounts exactly; a
  // partial one scales and re-rounds.
  const reverse = (n: number) =>
    isPartial ? round2(-Math.abs((n || 0) * scale)) : -Math.abs(n || 0);

  const reversedItems = original.items.map((item) => ({
    ...item,
    price: reverse(item.price || 0),
    amount: reverse(item.amount),
  }));

  const reversedTotalAmount = reverse(original.totalAmount);
  const pct = Math.round(scale * 100);

  const extras: Record<string, number> = {};

  for (const field of extraNegatedFields) {
    extras[field] = reverse(original[field] || 0);
  }

  return {
    ...creditNoteDocumentTail(original, {
      reason,
      createdBy,
      refundMethod,
      refundedAmount,
    }),
    items: reversedItems,

    // Reverse amounts
    subtotal: reverse(original.subtotal),
    discountAmount: reverse(original.discountAmount),
    taxAmount: reverse(original.taxAmount),
    totalAmount: reversedTotalAmount,
    ...extras,
    // Referral/referring-doctor commission figures displayed on the invoice
    // itself (appointment billing's referralCommissionAmount/referrals[],
    // pathology's referringDoctors[]) — reused for the Reports > Billing
    // "Doctor Analysis" card, which sums these STORED fields rather than
    // the live referralCommissions/doctorCommissions collections. Left
    // unreversed, a credit note inherits the original's UNMODIFIED
    // (positive) figures via creditNoteDocumentTail's `...originalWithoutId`
    // spread above — so a CN that lands in the same report date range as
    // its original DOUBLES the stale commission figure instead of netting
    // it to zero. The real commission records are reversed independently
    // (see reverseCommissionsForBilling/reverseGroupedCommissionsForBilling)
    // — this only keeps the invoice-document copy consistent with them.
    ...reverseReferralFields(original, reverse),

    paidAmount: reversedTotalAmount,

    notes: isPartial
      ? `Partial Credit Note (${pct}%) for Invoice ${original.invoiceNumber}. Reason: ${reason}`
      : `Credit Note for Invoice ${original.invoiceNumber}. Reason: ${reason}`,
  } as unknown as Omit<T, "id" | "createdAt" | "updatedAt">;
}

/* ------------------------------------------------------------------ *
 * Itemized credit notes — a hand-picked SUBSET of an invoice's lines
 * (and, for a line with quantity > 1, fewer than its full quantity)
 * rather than the whole-invoice/ratio reversal above.
 * ------------------------------------------------------------------ */

/** One selected line: the original item's `id` and how much of it to return. */
export interface ItemSelectionEntry {
  itemId: string;
  /** Requested return quantity; clamped to [1, that item's original quantity]. */
  quantity: number;
}

/** Invoice-level pricing context an itemized credit note recomputes totals against. */
export interface ItemizedPricingContext {
  discountType?: "flat" | "percent";
  discountValue?: number;
  defaultTaxPercentage?: number;
  isTaxEnabled?: boolean;
}

/** The minimal shape one invoice line must have to be itemized-credit-notable. */
export interface CreditNotableItem {
  id: string;
  quantity: number;
  price: number;
  amount: number;
  discountAmount?: number;
  isTaxable?: boolean;
  taxRate?: number;
  priceIsTaxInclusive?: boolean;
  [key: string]: any;
}

const round2Money = (n: number) => Math.round((n || 0) * 100) / 100;

/**
 * Totals for a credit note covering only SOME of an invoice's items — the
 * single computation shared by the UI's live "what will this credit note
 * total" preview and buildItemizedCreditNoteSkeleton, so what staff see
 * before confirming is guaranteed to match what gets filed.
 *
 * Each selected item is reduced to its clamped quantity and re-priced at its
 * OWN already-item-discounted unit value (`item.amount / item.quantity` —
 * the convention every item on this app's invoices already stores: `amount`
 * is price*quantity net of that item's OWN discount, but NOT yet the
 * invoice-level one — see AppointmentBillingItem/PathologyBillingItem).
 * None of the item's own discountType/discountValue is passed through to
 * the tax engine: it's already folded into that per-unit figure, so
 * re-applying it would double-count it — and a flat item discount set
 * against the FULL original quantity would be wrong to reapply unscaled
 * against a SMALLER returned quantity. The invoice-level discount
 * (`pricing.discountType`/`discountValue`, unchanged from the original
 * invoice) still allocates pro-rata across just the selected items, exactly
 * as it would across the whole invoice — see taxEngine.ts.
 *
 * `breakdownFn` is `calculateTaxBreakdown` for a tax-exclusive domain
 * (Pathology Billing, plain Appointment Billing) or
 * `calculateMixedTaxBreakdown` for a dispensing invoice that may mix
 * tax-inclusive medicine lines with tax-exclusive service/lab lines.
 */
export function computeItemizedCreditNoteTotals<T extends CreditNotableItem>(
  originalItems: T[],
  selection: ItemSelectionEntry[],
  pricing: ItemizedPricingContext,
  breakdownFn: (input: TaxEngineCalculationInput) => TaxEngineResult,
): { totals: TaxEngineResult; items: T[] } {
  const requestedByItemId = new Map(
    selection.filter((s) => s.quantity > 0).map((s) => [s.itemId, s.quantity]),
  );

  const resolvedItems: T[] = [];

  for (const item of originalItems) {
    const requested = requestedByItemId.get(item.id);

    if (requested === undefined) continue;

    const originalQty = Math.max(1, item.quantity || 1);
    const clampedQty = Math.min(Math.max(1, Math.floor(requested)), originalQty);
    const share = clampedQty / originalQty;

    resolvedItems.push({
      ...item,
      quantity: clampedQty,
      amount: round2Money((item.amount || 0) * share),
      discountAmount:
        item.discountAmount !== undefined
          ? round2Money(item.discountAmount * share)
          : item.discountAmount,
    });
  }

  const engineItems: TaxEngineItemInput[] = resolvedItems.map((item) => ({
    id: item.id,
    itemName: (item as any).appointmentTypeName || (item as any).testName || "Item",
    quantity: item.quantity,
    // Already net of this item's own discount — see the doc comment above.
    price: item.quantity > 0 ? (item.amount || 0) / item.quantity : 0,
    isTaxable: item.isTaxable === true,
    taxRate: item.taxRate,
    priceIsTaxInclusive: item.priceIsTaxInclusive,
  }));

  const totals = breakdownFn({
    items: engineItems,
    discountType: pricing.discountType || "flat",
    discountValue: pricing.discountValue || 0,
    defaultTaxPercentage: pricing.defaultTaxPercentage,
    isTaxEnabled: pricing.isTaxEnabled !== false,
  });

  return { totals, items: resolvedItems };
}

/**
 * Build a credit note that covers only a hand-picked SUBSET of an invoice's
 * items (and, for a partial line, fewer than its full quantity) — sibling to
 * buildCreditNoteSkeleton's full/ratio reversal, sharing its common
 * creditNoteDocumentTail. Totals come from computeItemizedCreditNoteTotals,
 * not from scaling the original's stored totals, since a subset's tax/
 * discount split genuinely differs from the whole invoice's.
 */
export function buildItemizedCreditNoteSkeleton<T extends CreditNotableBilling>(
  original: T,
  selection: ItemSelectionEntry[],
  pricing: ItemizedPricingContext,
  breakdownFn: (input: TaxEngineCalculationInput) => TaxEngineResult,
  options: {
    reason: string;
    createdBy: string;
    refundMethod?: string;
    /**
     * How much of the ORIGINAL invoice's paidAmount was collected by a
     * means other than the wallet (i.e. paidAmount minus
     * walletRefundableAmount(original)) — the caller computes this since
     * walletRefundableAmount lives in cashLedgerCore, not here. Scaled by
     * this reversal's own invoiceRatio below to produce refundedAmount.
     * Omit (or 0) when the original was never paid or was paid entirely
     * from the wallet.
     */
    nonWalletPaidAmount?: number;
  },
): Omit<T, "id" | "createdAt" | "updatedAt"> {
  const { reason, createdBy, refundMethod, nonWalletPaidAmount } = options;
  const { totals, items } = computeItemizedCreditNoteTotals(
    original.items as unknown as CreditNotableItem[],
    selection,
    pricing,
    breakdownFn,
  );

  const reversedItems = items.map((item) => ({
    ...item,
    price: -Math.abs(item.price || 0),
    amount: -Math.abs(item.amount || 0),
    discountAmount:
      item.discountAmount !== undefined
        ? -Math.abs(item.discountAmount)
        : item.discountAmount,
    // Unlike buildCreditNoteSkeleton's full/ratio reversal (which always
    // keeps the ORIGINAL line's quantity and expects a reader to re-derive
    // the physical quantity returned from the amount's share — see
    // billingCounterPharmacyCore.creditNotesAsReturns), `quantity` here is
    // ALREADY the exact clamped quantity actually being returned. This flag
    // tells a share-deriving reader not to re-scale it a second time.
    quantityIsExact: true,
  }));

  const reversedTotalAmount = -Math.abs(totals.totalAmount);
  const itemCount = items.length;
  const ofTotal = (original.items || []).length;

  // Same "what fraction of the whole invoice does this reversal represent"
  // ratio the service layer computes independently for referral/staff
  // commission reversal and the wallet refund (see
  // appointmentBillingService.issueItemizedCreditNote's `invoiceRatio`) —
  // computed here from the same two numbers so both stay in exact
  // agreement. Referrals aren't tied to specific line items, so there's no
  // more precise basis to scale them by for a partial/itemized reversal.
  const originalTotal = Number(original.totalAmount) || 0;
  const invoiceRatio =
    originalTotal > 0
      ? Math.min(1, Math.abs(totals.totalAmount) / originalTotal)
      : 0;
  const round2Reverse = (n: number) =>
    round2Money(-Math.abs((n || 0) * invoiceRatio));

  const refundedAmount = nonWalletPaidAmount
    ? round2Money(Math.max(0, nonWalletPaidAmount) * invoiceRatio)
    : undefined;

  return {
    ...creditNoteDocumentTail(original, {
      reason,
      createdBy,
      refundMethod,
      refundedAmount,
    }),
    items: reversedItems,

    subtotal: -Math.abs(totals.subtotal),
    discountAmount: -Math.abs(totals.totalDiscountAmount),
    itemDiscountAmount: -Math.abs(totals.itemDiscountAmount),
    mainDiscountAmount: -Math.abs(totals.mainDiscountAmount),
    taxableAmount: -Math.abs(totals.taxableAmount),
    exemptAmount: -Math.abs(totals.exemptAmount),
    taxAmount: -Math.abs(totals.taxAmount),
    totalAmount: reversedTotalAmount,
    ...reverseReferralFields(original, round2Reverse),

    paidAmount: reversedTotalAmount,

    notes: `Credit Note for Invoice ${original.invoiceNumber} (${itemCount} of ${ofTotal} item${ofTotal === 1 ? "" : "s"}). Reason: ${reason}`,
  } as unknown as Omit<T, "id" | "createdAt" | "updatedAt">;
}

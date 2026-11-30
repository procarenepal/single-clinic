import { describe, it, expect, vi } from "vitest";
import {
  isRecordLocked,
  assertFinancialFieldsUnlocked,
  resolveInvoicePrefix,
  javaResultSyncFields,
  runBlockingJavaSyncThenFirestoreWrite,
  buildCreditNoteSkeleton,
  computeItemizedCreditNoteTotals,
  buildItemizedCreditNoteSkeleton,
  invoiceStageLabel,
  billingDoctorType,
} from "../billingLifecycleCore";
import { calculateTaxBreakdown, calculateMixedTaxBreakdown } from "../../../utils/taxEngine";

const guardConfig = {
  financialKeys: ["totalAmount", "subtotal", "taxAmount", "discountAmount"],
  allowlist: ["paidAmount", "balanceAmount", "paymentStatus", "status", "irdSynced"],
  financialErrorMessage: "FINANCIAL_BLOCKED",
  notesErrorMessage: "NOTES_BLOCKED",
  dataErrorMessage: "DATA_BLOCKED",
};

describe("isRecordLocked", () => {
  it("is unlocked when neither irdSynced nor a locked status", () => {
    expect(isRecordLocked({ irdSynced: false, status: "draft" })).toBe(false);
  });

  it("is locked when irdSynced is true regardless of status", () => {
    expect(isRecordLocked({ irdSynced: true, status: "draft" })).toBe(true);
  });

  it("is locked on status 'finalized' even without irdSynced", () => {
    expect(isRecordLocked({ irdSynced: false, status: "finalized" })).toBe(true);
  });

  it("does NOT lock on an extra status unless explicitly passed (appointment's exact rule)", () => {
    expect(isRecordLocked({ irdSynced: false, status: "paid" })).toBe(false);
  });

  it("locks on an extra status when passed (pathology's exact rule)", () => {
    expect(isRecordLocked({ irdSynced: false, status: "paid" }, ["paid"])).toBe(true);
  });
});

describe("assertFinancialFieldsUnlocked", () => {
  const existing = { totalAmount: 1000, subtotal: 900, notes: "original note" };

  it("allows any change when not locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(existing, { totalAmount: 2000 }, false, guardConfig),
    ).not.toThrow();
  });

  it("throws on a financial field change when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(existing, { totalAmount: 2000 }, true, guardConfig),
    ).toThrow("FINANCIAL_BLOCKED");
  });

  it("throws on an items change when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(
        existing,
        { items: [{ a: 1 }] },
        true,
        guardConfig,
      ),
    ).toThrow("FINANCIAL_BLOCKED");
  });

  it("allows an allowlisted field change when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(existing, { paidAmount: 500 }, true, guardConfig),
    ).not.toThrow();
  });

  it("allows notes to be appended to when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(
        existing,
        { notes: "original note + cancellation reason" },
        true,
        guardConfig,
      ),
    ).not.toThrow();
  });

  it("throws when notes are rewritten (not appended) when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(existing, { notes: "a different note" }, true, guardConfig),
    ).toThrow("NOTES_BLOCKED");
  });

  it("throws on any other non-allowlisted field change when locked", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(
        existing,
        { patientName: "Someone Else" },
        true,
        guardConfig,
      ),
    ).toThrow("DATA_BLOCKED");
  });

  it("does not throw when a non-allowlisted field is sent unchanged", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(
        { ...existing, patientName: "Same" },
        { patientName: "Same" },
        true,
        guardConfig,
      ),
    ).not.toThrow();
  });

  it("normalizes undefined/0 so re-sending an unset financial field as 0 isn't a false-positive change", () => {
    expect(() =>
      assertFinancialFieldsUnlocked(
        { totalAmount: 1000 }, // discountAmount undefined on existing
        { discountAmount: 0 },
        true,
        guardConfig,
      ),
    ).not.toThrow();
  });
});

describe("resolveInvoicePrefix", () => {
  it("always uses CN for a credit note, ignoring the clinic's configured prefix", () => {
    expect(resolveInvoicePrefix(true, "HSCL")).toBe("CN");
  });

  it("uses the clinic's configured prefix for a normal sale", () => {
    expect(resolveInvoicePrefix(false, "HSCL")).toBe("HSCL");
  });

  it("returns undefined (letting the Java backend default) when no prefix is configured", () => {
    expect(resolveInvoicePrefix(false, "")).toBeUndefined();
    expect(resolveInvoicePrefix(false, null)).toBeUndefined();
  });
});

describe("javaResultSyncFields", () => {
  it("maps a synced response, converting the IRD sync date to a Date", () => {
    const fields = javaResultSyncFields({
      id: 42,
      invoiceNumber: "INV-1",
      irdSynced: true,
      irdSyncDate: "2026-10-02T12:00:00Z",
      cbmsResponseCode: "200",
    });

    expect(fields.javaInvoiceId).toBe(42);
    expect(fields.irdSynced).toBe(true);
    expect(fields.irdSyncDate).toBeInstanceOf(Date);
    expect(fields.cbmsResponseCode).toBe("200");
  });

  it("normalizes a never-synced response to null, not undefined (Firestore rejects undefined)", () => {
    const fields = javaResultSyncFields({
      id: 7,
      invoiceNumber: "INV-2",
      irdSynced: false,
    });

    expect(fields.irdSynced).toBe(false);
    expect(fields.irdSyncDate).toBeNull();
    expect(fields.cbmsResponseCode).toBeNull();
  });
});

describe("runBlockingJavaSyncThenFirestoreWrite", () => {
  const okResult = { id: 1, invoiceNumber: "INV-2083.084-0001", irdSynced: true };

  it("writes to Firestore only after Java returns, and passes the Java result through", async () => {
    const order: string[] = [];

    const out = await runBlockingJavaSyncThenFirestoreWrite(
      async () => {
        order.push("java");

        return okResult;
      },
      async (javaResult) => {
        order.push("firestore");

        return { id: "fs1", invoiceNumber: javaResult.invoiceNumber };
      },
      "appointment",
    );

    expect(order).toEqual(["java", "firestore"]);
    expect(out.invoiceNumber).toBe("INV-2083.084-0001");
  });

  it("propagates a Java failure untouched and never writes to Firestore", async () => {
    const write = vi.fn();

    await expect(
      runBlockingJavaSyncThenFirestoreWrite(
        async () => {
          throw new Error("backend down");
        },
        write as any,
        "appointment",
      ),
    ).rejects.toThrow("backend down");

    expect(write).not.toHaveBeenCalled();
  });

  it("refuses to write locally when Java returns no invoice number", async () => {
    const write = vi.fn();

    await expect(
      runBlockingJavaSyncThenFirestoreWrite(
        async () => ({ id: 1, invoiceNumber: "", irdSynced: false }),
        write as any,
        "appointment",
      ),
    ).rejects.toThrow("did not return an invoice number");

    expect(write).not.toHaveBeenCalled();
  });

  it("rewrites a Firestore failure into a resubmit-safe message naming the filed invoice", async () => {
    await expect(
      runBlockingJavaSyncThenFirestoreWrite(
        async () => okResult,
        async () => {
          throw new Error("permission denied");
        },
        "pathology",
      ),
    ).rejects.toThrow(
      "Invoice INV-2083.084-0001 was recorded but could not be saved locally.",
    );
  });
});

describe("buildCreditNoteSkeleton", () => {
  const original = {
    id: "orig-doc-id",
    invoiceNumber: "INV-2083.084-0100",
    items: [
      { testName: "CBC", price: 500, amount: 500 },
      { testName: "LFT", price: 300, amount: 300 },
    ],
    subtotal: 800,
    discountAmount: 80,
    taxAmount: 93.6,
    totalAmount: 813.6,
    notes: "original note",
    status: "finalized",
    paymentStatus: "paid",
    paidAmount: 813.6,
    balanceAmount: 0,
    irdSynced: true,
    irdSyncDate: new Date("2026-09-30"),
    cbmsResponseCode: "200",
    paymentHistory: [{ amount: 813.6 }],
    createdAt: new Date("2026-09-30"),
    updatedAt: new Date("2026-09-30"),
  };

  it("negates every amount for a full reversal", () => {
    const cn = buildCreditNoteSkeleton(original, {
      reason: "Wrong test",
      createdBy: "u1",
    }) as any;

    expect(cn.subtotal).toBe(-800);
    expect(cn.discountAmount).toBe(-80);
    expect(cn.taxAmount).toBe(-93.6);
    expect(cn.totalAmount).toBe(-813.6);
    expect(cn.items.map((i: any) => i.amount)).toEqual([-500, -300]);
    expect(cn.items.map((i: any) => i.price)).toEqual([-500, -300]);
  });

  it("does NOT carry the original's Firestore doc-id into the new document", () => {
    const cn = buildCreditNoteSkeleton(original, { reason: "r", createdBy: "u1" }) as any;

    expect(cn.id).toBeUndefined();
    expect(cn.createdAt).toBeUndefined();
    expect(cn.updatedAt).toBeUndefined();
    // but it IS linked back to the original
    expect(cn.linkedInvoiceId).toBe("orig-doc-id");
    expect(cn.linkedInvoiceNumber).toBe("INV-2083.084-0100");
  });

  it("resets sync state so the credit note files with IRD as its own document", () => {
    const cn = buildCreditNoteSkeleton(original, { reason: "r", createdBy: "u1" }) as any;

    expect(cn.isCreditNote).toBe(true);
    expect(cn.irdSynced).toBe(false);
    expect(cn.irdSyncDate).toBeUndefined();
    expect(cn.cbmsResponseCode).toBeUndefined();
    expect(cn.invoiceNumber).toBe(""); // assigned by the Java backend
    expect(cn.paymentHistory).toEqual([]);
  });

  it("marks the reversal as settled (paid in full, nothing outstanding)", () => {
    const cn = buildCreditNoteSkeleton(original, { reason: "r", createdBy: "u1" }) as any;

    expect(cn.status).toBe("finalized");
    expect(cn.paymentStatus).toBe("paid");
    expect(cn.paidAmount).toBe(-813.6);
    expect(cn.balanceAmount).toBe(0);
  });

  it("negates domain-specific extra fields (appointment's two discount components)", () => {
    const appointmentOriginal = {
      ...original,
      itemDiscountAmount: 30,
      mainDiscountAmount: 50,
    };

    const cn = buildCreditNoteSkeleton(appointmentOriginal, {
      reason: "r",
      createdBy: "u1",
      extraNegatedFields: ["itemDiscountAmount", "mainDiscountAmount"],
    }) as any;

    expect(cn.itemDiscountAmount).toBe(-30);
    expect(cn.mainDiscountAmount).toBe(-50);
  });

  it("scales and rounds to 2dp for a partial reversal, leaving no float artifacts on an IRD document", () => {
    // 2 of 7 sessions refunded — the exact case that produces long floats
    const cn = buildCreditNoteSkeleton(original, {
      reason: "2 of 7 sessions unused",
      createdBy: "u1",
      ratio: 2 / 7,
    }) as any;

    expect(cn.subtotal).toBe(-228.57); // round2(800 * 2/7)
    expect(cn.totalAmount).toBe(-232.46); // round2(813.6 * 2/7)
    expect(cn.paidAmount).toBe(-232.46);

    for (const v of [cn.subtotal, cn.discountAmount, cn.taxAmount, cn.totalAmount]) {
      expect(Number(v.toFixed(2))).toBe(v);
    }
  });

  it("labels a partial reversal with its percentage, a full one without", () => {
    const full = buildCreditNoteSkeleton(original, {
      reason: "Wrong test",
      createdBy: "u1",
    }) as any;
    const partial = buildCreditNoteSkeleton(original, {
      reason: "Unused",
      createdBy: "u1",
      ratio: 0.5,
    }) as any;

    expect(full.notes).toBe(
      "Credit Note for Invoice INV-2083.084-0100. Reason: Wrong test",
    );
    expect(partial.notes).toBe(
      "Partial Credit Note (50%) for Invoice INV-2083.084-0100. Reason: Unused",
    );
  });

  it("negates referralCommissionAmount and referrals[].commissionAmount for a full reversal, preserving other referral fields", () => {
    const withReferrals = {
      ...original,
      referralCommissionAmount: 50,
      referrals: [
        { type: "referral-partner", id: "p1", name: "Partner One", commissionPercentage: 10, commissionAmount: 50 },
      ],
    };

    const cn = buildCreditNoteSkeleton(withReferrals, {
      reason: "r",
      createdBy: "u1",
    }) as any;

    expect(cn.referralCommissionAmount).toBe(-50);
    expect(cn.referrals).toHaveLength(1);
    expect(cn.referrals[0].commissionAmount).toBe(-50);
    expect(cn.referrals[0].id).toBe("p1");
    expect(cn.referrals[0].name).toBe("Partner One");
  });

  it("negates referringDoctors[].calculatedAmount for a full reversal (pathology's shape)", () => {
    const withReferringDoctors = {
      ...original,
      referringDoctors: [
        { doctorId: "d1", doctorName: "Dr. A", commissionType: "percent", commissionValue: 10, calculatedAmount: 80 },
      ],
    };

    const cn = buildCreditNoteSkeleton(withReferringDoctors, {
      reason: "r",
      createdBy: "u1",
    }) as any;

    expect(cn.referringDoctors).toHaveLength(1);
    expect(cn.referringDoctors[0].calculatedAmount).toBe(-80);
    expect(cn.referringDoctors[0].doctorId).toBe("d1");
  });

  it("scales referral fields by the same ratio as every other amount, for a partial reversal", () => {
    const withReferrals = {
      ...original,
      referralCommissionAmount: 70,
      referrals: [
        { type: "referral-partner", id: "p1", name: "Partner One", commissionPercentage: 10, commissionAmount: 70 },
      ],
    };

    const cn = buildCreditNoteSkeleton(withReferrals, {
      reason: "2 of 7 sessions unused",
      createdBy: "u1",
      ratio: 2 / 7,
    }) as any;

    expect(cn.referralCommissionAmount).toBe(-20); // round2(70 * 2/7)
    expect(cn.referrals[0].commissionAmount).toBe(-20);
  });

  it("leaves referral fields entirely absent when the original never had them", () => {
    const cn = buildCreditNoteSkeleton(original, {
      reason: "r",
      createdBy: "u1",
    }) as any;

    expect(cn.referralCommissionAmount).toBeUndefined();
    expect(cn.referrals).toBeUndefined();
    expect(cn.referringDoctors).toBeUndefined();
  });

  it("stores refundMethod verbatim — pure metadata, never negated/scaled like the amounts", () => {
    const full = buildCreditNoteSkeleton(original, {
      reason: "r",
      createdBy: "u1",
      refundMethod: "cash",
    }) as any;

    expect(full.refundMethod).toBe("cash");

    const partial = buildCreditNoteSkeleton(original, {
      reason: "r",
      createdBy: "u1",
      ratio: 0.5,
      refundMethod: "card",
    }) as any;

    expect(partial.refundMethod).toBe("card");
  });

  it("leaves refundMethod absent when not supplied — e.g. nothing was ever paid", () => {
    const cn = buildCreditNoteSkeleton(original, {
      reason: "r",
      createdBy: "u1",
    }) as any;

    expect(cn.refundMethod).toBeUndefined();
  });
});

describe("computeItemizedCreditNoteTotals", () => {
  const items = [
    { id: "i1", testName: "CBC", price: 500, quantity: 1, amount: 500, isTaxable: true, taxRate: 13 },
    { id: "i2", testName: "LFT", price: 300, quantity: 1, amount: 300, isTaxable: false },
    { id: "i3", testName: "X-Ray", price: 1000, quantity: 2, amount: 2000, isTaxable: true, taxRate: 13 },
  ];
  const pricing = {
    discountType: "flat" as const,
    discountValue: 100,
    defaultTaxPercentage: 13,
    isTaxEnabled: true,
  };

  it("includes only selected items, excluding the rest entirely", () => {
    const { items: resolved } = computeItemizedCreditNoteTotals(
      items,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
    );

    expect(resolved.map((i) => i.id)).toEqual(["i1"]);
  });

  it("clamps a requested quantity above the original to the original quantity", () => {
    const { items: resolved } = computeItemizedCreditNoteTotals(
      items,
      [{ itemId: "i3", quantity: 99 }],
      pricing,
      calculateTaxBreakdown,
    );

    expect(resolved[0].quantity).toBe(2);
    expect(resolved[0].amount).toBe(2000);
  });

  it("scales amount proportionally for a partial quantity (1 of 2)", () => {
    const { items: resolved } = computeItemizedCreditNoteTotals(
      items,
      [{ itemId: "i3", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
    );

    expect(resolved[0].quantity).toBe(1);
    expect(resolved[0].amount).toBe(1000);
  });

  it("re-allocates the invoice-level discount pro-rata across ONLY the selected subset — equals a fresh calculateTaxBreakdown over the same resolved items", () => {
    const selection = [
      { itemId: "i1", quantity: 1 },
      { itemId: "i3", quantity: 1 }, // 1 of 2
    ];
    const { totals, items: resolved } = computeItemizedCreditNoteTotals(
      items,
      selection,
      pricing,
      calculateTaxBreakdown,
    );

    const expected = calculateTaxBreakdown({
      items: resolved.map((i) => ({
        itemName: i.testName,
        quantity: i.quantity,
        price: i.amount / i.quantity,
        isTaxable: i.isTaxable === true,
        taxRate: i.taxRate,
      })),
      discountType: "flat",
      discountValue: 100,
      defaultTaxPercentage: 13,
      isTaxEnabled: true,
    });

    expect(totals).toEqual(expected);
    expect(totals.subtotal).toBe(1500); // 500 + (half of 2000)
    expect(totals.mainDiscountAmount).toBe(100);
    expect(totals.exemptAmount).toBe(0); // LFT, the only exempt item, wasn't selected
  });

  it("never passes an item's own discountType/discountValue through to the engine — it's already netted into `amount`", () => {
    const discountedItem = [
      {
        id: "d1",
        testName: "Consult",
        price: 1000,
        quantity: 1,
        amount: 800, // already net of a 200 item-level discount
        discountType: "flat" as const,
        discountValue: 200,
        isTaxable: false,
      },
    ];
    const { totals } = computeItemizedCreditNoteTotals(
      discountedItem,
      [{ itemId: "d1", quantity: 1 }],
      { discountType: "flat", discountValue: 0, isTaxEnabled: true },
      calculateTaxBreakdown,
    );

    // Had the stored discountType/discountValue been reapplied on top of
    // the already-netted `amount`, subtotal would double-count the
    // discount. It must read exactly the stored net amount, 800.
    expect(totals.subtotal).toBe(800);
    expect(totals.itemDiscountAmount).toBe(0);
  });

  it("works with calculateMixedTaxBreakdown for a tax-inclusive medicine line", () => {
    const medicineItems = [
      {
        id: "m1",
        appointmentTypeName: "Paracetamol",
        price: 113,
        quantity: 10,
        amount: 1130,
        isTaxable: true,
        taxRate: 13,
        priceIsTaxInclusive: true,
      },
    ];
    const { totals } = computeItemizedCreditNoteTotals(
      medicineItems,
      [{ itemId: "m1", quantity: 5 }], // 5 of 10
      { discountType: "flat", discountValue: 0, isTaxEnabled: true },
      calculateMixedTaxBreakdown,
    );

    expect(totals.subtotal).toBe(565); // half the inclusive gross
    expect(totals.taxableAmount + totals.taxAmount).toBeCloseTo(565, 2);
  });
});

describe("buildItemizedCreditNoteSkeleton", () => {
  const original = {
    id: "orig-doc-id",
    invoiceNumber: "INV-2083.084-0200",
    items: [
      { id: "i1", testName: "CBC", price: 500, quantity: 1, amount: 500, isTaxable: true, taxRate: 13 },
      { id: "i2", testName: "LFT", price: 300, quantity: 1, amount: 300, isTaxable: false },
    ],
    subtotal: 800,
    discountAmount: 0,
    taxAmount: 65,
    totalAmount: 865,
    status: "finalized",
    paymentStatus: "paid",
    paidAmount: 865,
    balanceAmount: 0,
    irdSynced: true,
    createdAt: new Date("2026-10-01"),
    updatedAt: new Date("2026-10-01"),
  };
  const pricing = {
    discountType: "flat" as const,
    discountValue: 0,
    defaultTaxPercentage: 13,
    isTaxEnabled: true,
  };

  it("carries over only the selected item, negated, at its requested quantity", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "Wrong test", createdBy: "u1" },
    ) as any;

    expect(cn.items).toHaveLength(1);
    expect(cn.items[0].id).toBe("i1");
    expect(cn.items[0].amount).toBe(-500);
    expect(cn.items[0].price).toBe(-500);
  });

  it("negates recomputed totals for the subset, not the original's stored whole-invoice totals", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    // CBC alone: 500 + 13% VAT = 565, NOT the full invoice's 865.
    expect(cn.subtotal).toBe(-500);
    expect(cn.taxAmount).toBe(-65);
    expect(cn.totalAmount).toBe(-565);
    expect(cn.paidAmount).toBe(-565);
  });

  it("shares the same linking/reset tail as the full-reversal builder", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    expect(cn.id).toBeUndefined();
    expect(cn.isCreditNote).toBe(true);
    expect(cn.linkedInvoiceId).toBe("orig-doc-id");
    expect(cn.irdSynced).toBe(false);
    expect(cn.paymentHistory).toEqual([]);
  });

  it("names how many of the original's items are covered in the notes", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "Wrong test", createdBy: "u1" },
    ) as any;

    expect(cn.notes).toBe(
      "Credit Note for Invoice INV-2083.084-0200 (1 of 2 items). Reason: Wrong test",
    );
  });

  it("scales referral fields by what fraction of the WHOLE invoice this itemized reversal represents", () => {
    // Full invoice totalAmount is 865; reversing just "i1" totals -565 —
    // the same invoice-wide ratio (565/865) the service layer computes
    // independently for commission reversal (see
    // appointmentBillingService.issueItemizedCreditNote's invoiceRatio).
    const withReferrals = {
      ...original,
      referralCommissionAmount: 100,
      referrals: [
        { type: "referral-partner", id: "p1", name: "Partner One", commissionPercentage: 10, commissionAmount: 100 },
      ],
    };

    const cn = buildItemizedCreditNoteSkeleton(
      withReferrals,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    expect(cn.referralCommissionAmount).toBe(-65.32); // round2(100 * 565/865)
    expect(cn.referrals[0].commissionAmount).toBe(-65.32);
  });

  it("leaves referral fields entirely absent when the original never had them", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    expect(cn.referralCommissionAmount).toBeUndefined();
    expect(cn.referrals).toBeUndefined();
    expect(cn.referringDoctors).toBeUndefined();
  });

  it("stores refundMethod verbatim, unaffected by the item selection", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1", refundMethod: "wallet" },
    ) as any;

    expect(cn.refundMethod).toBe("wallet");
  });

  it("leaves refundMethod absent when not supplied", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    expect(cn.refundMethod).toBeUndefined();
  });

  it("scales refundedAmount by the same invoiceRatio as the reversal, not the full nonWalletPaidAmount", () => {
    // Full invoice paid 865 (all non-wallet); reversing "i1" alone is 565 of
    // the 865 whole — the same 565/865 ratio used for referral fields above.
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1", refundMethod: "cash", nonWalletPaidAmount: 865 },
    ) as any;

    expect(cn.refundedAmount).toBe(565);
  });

  it("caps refundedAmount at only the non-wallet portion when part of the payment was wallet-funded", () => {
    // Only 400 of the 865 paid came from somewhere other than the wallet.
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1", refundMethod: "cash", nonWalletPaidAmount: 400 },
    ) as any;

    expect(cn.refundedAmount).toBe(261.27); // round2(400 * 565/865)
  });

  it("leaves refundedAmount absent (not zero) when there was nothing to refund", () => {
    const cn = buildItemizedCreditNoteSkeleton(
      original,
      [{ itemId: "i1", quantity: 1 }],
      pricing,
      calculateTaxBreakdown,
      { reason: "r", createdBy: "u1" },
    ) as any;

    expect(cn.refundedAmount).toBeUndefined();
  });
});

describe("invoiceStageLabel", () => {
  it("calls an IRD-filed invoice issued, not a draft", () => {
    // The live case: 243 of 243 invoices sit on status "draft" forever
    // because nothing in the normal flow advances it, and the clinic read
    // that as the invoice not being real.
    expect(invoiceStageLabel({ status: "draft", irdSynced: true })).toBe("Issued");
  });

  it("reserves Draft for an invoice that genuinely has not reached IRD", () => {
    expect(invoiceStageLabel({ status: "draft", irdSynced: false })).toBe(
      "Draft (not yet filed)",
    );
  });

  it("keeps finalized and cancelled distinct, and ahead of IRD state", () => {
    expect(invoiceStageLabel({ status: "finalized", irdSynced: true })).toBe("Finalized");
    expect(invoiceStageLabel({ status: "cancelled", irdSynced: true })).toBe("Cancelled");
    expect(invoiceStageLabel({ status: "cancelled", irdSynced: false })).toBe("Cancelled");
  });

  it("treats a record with no status at all by its IRD state", () => {
    expect(invoiceStageLabel({})).toBe("Draft (not yet filed)");
    expect(invoiceStageLabel({ irdSynced: true })).toBe("Issued");
  });
});

describe("billingDoctorType", () => {
  it("translates the Doctor model's visiting to billing's visitor", () => {
    // front-office-desk cast the raw value through instead, putting
    // "visiting" into a field declared "regular" | "visitor".
    expect(billingDoctorType({ doctorType: "visiting" })).toBe("visitor");
  });

  it("is idempotent, so an already-translated value survives a round trip", () => {
    expect(billingDoctorType({ doctorType: "visitor" })).toBe("visitor");
  });

  it("treats a regular doctor, an unknown type and no doctor as regular", () => {
    expect(billingDoctorType({ doctorType: "regular" })).toBe("regular");
    expect(billingDoctorType({ doctorType: "something-else" })).toBe("regular");
    expect(billingDoctorType({})).toBe("regular");
    expect(billingDoctorType(null)).toBe("regular");
    expect(billingDoctorType(undefined)).toBe("regular");
  });
});

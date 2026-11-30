import { describe, it, expect } from "vitest";

import {
  summariseCashCollections,
  computeUnappliedDeposits,
  splitRevenueByLineKind,
  shareOfInvoiceForKind,
  walletRefundableAmount,
  sumNonWalletPayments,
} from "../cashLedgerCore";

describe("sumNonWalletPayments", () => {
  it("excludes wallet-funded payments from a doctor-scoped collection total", () => {
    // Same visit shape as the walletRefundableAmount tests above: NPR 500
    // from the wallet deposit, NPR 65 cash for the tax. Only the 65 is
    // money that physically arrived today against this invoice.
    expect(
      sumNonWalletPayments([
        { amount: 500, method: "wallet" },
        { amount: 65, method: "cash" },
      ]),
    ).toBe(65);
  });

  it("sums every payment when none are wallet-funded", () => {
    expect(
      sumNonWalletPayments([
        { amount: 300, method: "cash" },
        { amount: 200, method: "card" },
      ]),
    ).toBe(500);
  });

  it("ignores non-positive amounts and handles an empty/missing list", () => {
    expect(sumNonWalletPayments([{ amount: 0, method: "cash" }])).toBe(0);
    expect(sumNonWalletPayments([])).toBe(0);
    expect(sumNonWalletPayments(undefined)).toBe(0);
  });
});

describe("walletRefundableAmount", () => {
  it("refunds only the wallet part of a wallet-then-cash visit", () => {
    // The normal front-office shape: NPR 500 deposit applied from the
    // wallet, NPR 65 tax remainder paid in cash. The old logic keyed on
    // the top-level method — "cash", the last one — and refunded nothing,
    // so the patient lost the deposit on cancel.
    expect(
      walletRefundableAmount({
        paidAmount: 565,
        paymentMethod: "cash",
        paymentHistory: [
          { amount: 500, method: "wallet" },
          { amount: 65, method: "cash" },
        ],
      }),
    ).toBe(500);
  });

  it("refunds only the wallet part of a cash-then-wallet visit", () => {
    // Reverse order: top-level method ended as "wallet" and the old logic
    // refunded all 565 into the wallet — 65 of cash became store credit.
    expect(
      walletRefundableAmount({
        paidAmount: 565,
        paymentMethod: "wallet",
        paymentHistory: [
          { amount: 65, method: "cash" },
          { amount: 500, method: "wallet" },
        ],
      }),
    ).toBe(500);
  });

  it("refunds everything when the whole invoice was wallet-funded", () => {
    expect(
      walletRefundableAmount({
        paidAmount: 791,
        paymentMethod: "wallet",
        paymentHistory: [{ amount: 791, method: "wallet" }],
      }),
    ).toBe(791);
  });

  it("refunds nothing when no payment came from the wallet", () => {
    expect(
      walletRefundableAmount({
        paidAmount: 565,
        paymentMethod: "cash",
        paymentHistory: [{ amount: 565, method: "cash" }],
      }),
    ).toBe(0);
  });

  it("falls back to the single method for an invoice written before paymentHistory existed", () => {
    expect(
      walletRefundableAmount({ paidAmount: 300, paymentMethod: "wallet" }),
    ).toBe(300);
    expect(
      walletRefundableAmount({ paidAmount: 300, paymentMethod: "cash" }),
    ).toBe(0);
    expect(
      walletRefundableAmount({ paidAmount: 300, paymentMethod: "wallet", paymentHistory: [] }),
    ).toBe(300);
  });

  it("never refunds more than was actually paid", () => {
    // A doubled history line must not mint money.
    expect(
      walletRefundableAmount({
        paidAmount: 500,
        paymentHistory: [
          { amount: 500, method: "wallet" },
          { amount: 500, method: "wallet" },
        ],
      }),
    ).toBe(500);
  });

  it("treats method casing consistently and ignores non-positive lines", () => {
    expect(
      walletRefundableAmount({
        paidAmount: 100,
        paymentHistory: [
          { amount: 100, method: "WALLET" },
          { amount: 0, method: "wallet" },
          { amount: -20, method: "wallet" },
        ],
      }),
    ).toBe(100);
  });

  it("is zero for an unpaid invoice regardless of history", () => {
    expect(
      walletRefundableAmount({
        paidAmount: 0,
        paymentHistory: [{ amount: 500, method: "wallet" }],
      }),
    ).toBe(0);
  });
});

describe("shareOfInvoiceForKind", () => {
  it("attributes a payment in proportion to the kind's share", () => {
    // A 1000 invoice that is 300 medicines, half paid — pharmacy's share of
    // the 500 collected is 150.
    expect(shareOfInvoiceForKind(1000, 300, 500)).toBe(150);
  });

  it("gives a single-kind invoice the whole amount", () => {
    expect(shareOfInvoiceForKind(90.4, 90.4, 90.4)).toBe(90.4);
  });

  it("gives nothing to a kind that isn't on the invoice", () => {
    expect(shareOfInvoiceForKind(1000, 0, 500)).toBe(0);
  });

  it("is zero rather than NaN for a zero-total invoice", () => {
    // A fully-discounted or package-covered visit; dividing by its total
    // would otherwise poison every card with NaN.
    expect(shareOfInvoiceForKind(0, 0, 0)).toBe(0);
    expect(shareOfInvoiceForKind(0, 100, 50)).toBe(0);
  });

  it("ignores a nothing-collected invoice", () => {
    expect(shareOfInvoiceForKind(1000, 300, 0)).toBe(0);
  });

  it("keeps a credit note's refund negative so the kind nets it", () => {
    // The reversal of the 1000 invoice above: every figure negated. The
    // pharmacy card previously saw 0 here and kept the original 150.
    expect(shareOfInvoiceForKind(-1000, -300, -500)).toBe(-150);
  });
});

describe("splitRevenueByLineKind", () => {
  it("credits medicines to pharmacy, not clinical", () => {
    // A medicine dispensed at the unified counter lands on an appointment
    // invoice; categorising by source collection reported it as clinical
    // and left Pharmacy Revenue at zero.
    const split = splitRevenueByLineKind(
      [{ amount: 80, lineKind: "medicine" }],
      90.4,
    );

    expect(split.pharmacy).toBe(90.4);
    expect(split.clinical).toBe(0);
  });

  it("credits lab tests to pathology", () => {
    const split = splitRevenueByLineKind([{ amount: 500, lineKind: "lab" }], 565);

    expect(split.pathology).toBe(565);
    expect(split.clinical).toBe(0);
  });

  it("splits a mixed visit invoice across all three", () => {
    const split = splitRevenueByLineKind(
      [
        { amount: 500, lineKind: "service" },
        { amount: 300, lineKind: "lab" },
        { amount: 200, lineKind: "medicine" },
      ],
      1000,
    );

    expect(split).toEqual({ clinical: 500, pathology: 300, pharmacy: 200 });
  });

  it("distributes invoice tax across the kinds proportionally", () => {
    // 1000 of lines billed at 1130 with 13% tax — each kind carries its share.
    const split = splitRevenueByLineKind(
      [
        { amount: 500, lineKind: "service" },
        { amount: 500, lineKind: "medicine" },
      ],
      1130,
    );

    expect(split.clinical).toBe(565);
    expect(split.pharmacy).toBe(565);
  });

  it("always sums back to the invoice total despite rounding", () => {
    const split = splitRevenueByLineKind(
      [
        { amount: 33.33, lineKind: "service" },
        { amount: 33.33, lineKind: "lab" },
        { amount: 33.34, lineKind: "medicine" },
      ],
      100,
    );

    expect(split.clinical + split.pathology + split.pharmacy).toBe(100);
  });

  it("treats lines without a kind as clinical, as older records are", () => {
    const split = splitRevenueByLineKind([{ amount: 700 }], 791);

    expect(split.clinical).toBe(791);
  });

  it("falls back to clinical when there are no usable lines", () => {
    expect(splitRevenueByLineKind([], 500).clinical).toBe(500);
    expect(splitRevenueByLineKind(undefined, 500).clinical).toBe(500);
    expect(splitRevenueByLineKind([{ amount: 0 }], 500).clinical).toBe(500);
  });

  it("splits a credit note the same way, with the sign kept", () => {
    // A reversed mixed invoice used to land entirely in clinical, so the
    // pathology and pharmacy cards never netted the reversal.
    const split = splitRevenueByLineKind(
      [
        { amount: -500, lineKind: "service" },
        { amount: -300, lineKind: "lab" },
        { amount: -200, lineKind: "medicine" },
      ],
      -1130,
    );

    expect(split).toEqual({ clinical: -565, pathology: -339, pharmacy: -226 });
    expect(split.clinical + split.pathology + split.pharmacy).toBe(-1130);
  });
});

describe("summariseCashCollections", () => {
  it("is zero for a day with no activity", () => {
    const summary = summariseCashCollections({});

    expect(summary.totalCollected).toBe(0);
    expect(summary.byMethod).toEqual({});
  });

  it("counts a front-desk deposit on the day it was taken", () => {
    const summary = summariseCashCollections({
      walletDeposits: [{ amount: 500, paymentMethod: "cash" }],
    });

    expect(summary.depositsCollected).toBe(500);
    expect(summary.totalCollected).toBe(500);
    expect(summary.byMethod).toEqual({ cash: 500 });
  });

  it("does NOT double-count a deposit that was applied to an invoice the same day", () => {
    // The whole point of this module. Check-in takes NPR 500 cash into the
    // wallet; checkout applies that same 500 to the invoice. One physical
    // 500 arrived, so the day's collection is 500 — not 1000.
    const summary = summariseCashCollections({
      walletDeposits: [{ amount: 500, paymentMethod: "cash" }],
      invoicePayments: [{ amount: 500, method: "wallet" }],
    });

    expect(summary.totalCollected).toBe(500);
    expect(summary.walletApplied).toBe(500);
    expect(summary.byMethod).toEqual({ cash: 500 });
  });

  it("counts a direct invoice payment that did not come from wallet", () => {
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 65, method: "cash" }],
    });

    expect(summary.directInvoicePayments).toBe(65);
    expect(summary.totalCollected).toBe(65);
  });

  it("handles the real front-office shape: deposit at check-in, balance settled in cash", () => {
    // 500 deposit at check-in, invoice totals 565, wallet covers 500 and
    // the 65 tax remainder is paid in cash at the counter.
    const summary = summariseCashCollections({
      walletDeposits: [{ amount: 500, paymentMethod: "cash" }],
      invoicePayments: [
        { amount: 500, method: "wallet" },
        { amount: 65, method: "cash" },
      ],
    });

    expect(summary.totalCollected).toBe(565);
    expect(summary.walletApplied).toBe(500);
    expect(summary.byMethod).toEqual({ cash: 565 });
  });

  it("still reports cash taken for a visit that never checked out", () => {
    // No invoice payment at all — a no-show or abandoned visit. The clinic
    // physically holds this money, so the day must report it.
    const summary = summariseCashCollections({
      walletDeposits: [{ amount: 800, paymentMethod: "cash" }],
      invoicePayments: [],
    });

    expect(summary.totalCollected).toBe(800);
  });

  it("reports a wallet-funded invoice from a prior day as a transfer, not a collection", () => {
    // Deposit happened yesterday, so today sees only the application.
    const summary = summariseCashCollections({
      walletDeposits: [],
      invoicePayments: [{ amount: 500, method: "wallet" }],
    });

    expect(summary.totalCollected).toBe(0);
    expect(summary.walletApplied).toBe(500);
  });

  it("splits collections by how the money arrived", () => {
    const summary = summariseCashCollections({
      walletDeposits: [
        { amount: 500, paymentMethod: "cash" },
        { amount: 300, paymentMethod: "card" },
      ],
      invoicePayments: [
        { amount: 65, method: "cash" },
        { amount: 200, method: "mobile_banking" },
        { amount: 500, method: "wallet" },
      ],
    });

    expect(summary.byMethod).toEqual({
      cash: 565,
      card: 300,
      mobile_banking: 200,
    });
    expect(summary.totalCollected).toBe(1065);
  });

  it("ignores non-positive amounts and labels missing methods", () => {
    const summary = summariseCashCollections({
      walletDeposits: [{ amount: 0, paymentMethod: "cash" }],
      invoicePayments: [{ amount: 100 }],
    });

    expect(summary.totalCollected).toBe(100);
    expect(summary.byMethod).toEqual({ unknown: 100 });
  });

  it("treats payment method casing consistently", () => {
    const summary = summariseCashCollections({
      invoicePayments: [
        { amount: 10, method: "Cash" },
        { amount: 5, method: "cash" },
        { amount: 50, method: "WALLET" },
      ],
    });

    expect(summary.byMethod).toEqual({ cash: 15 });
    expect(summary.walletApplied).toBe(50);
  });

  it("does NOT double-count a package sale's wallet-credit grant", () => {
    // A package sells for 10,000 cash: the invoice is paid 10,000 cash
    // AND the same 10,000 is granted into the wallet as package credit —
    // two writes for one physical collection. Unlike a real visit deposit,
    // that credit is never later spent via a "wallet"-method invoice
    // payment this module would net back out, so it must be excluded at
    // the source instead, or it inflates the day's cash by exactly the
    // price of every package sold.
    const summary = summariseCashCollections({
      walletDeposits: [
        { amount: 10000, paymentMethod: "cash", referenceType: "package" },
      ],
      invoicePayments: [{ amount: 10000, method: "cash" }],
    });

    expect(summary.totalCollected).toBe(10000);
    expect(summary.depositsCollected).toBe(0);
    expect(summary.directInvoicePayments).toBe(10000);
  });

  it("still counts a real visit deposit alongside an unrelated package credit the same day", () => {
    const summary = summariseCashCollections({
      walletDeposits: [
        { amount: 500, paymentMethod: "cash", referenceType: "appointment" },
        { amount: 10000, paymentMethod: "cash", referenceType: "package" },
      ],
      invoicePayments: [{ amount: 10000, method: "cash" }],
    });

    expect(summary.depositsCollected).toBe(500);
    expect(summary.totalCollected).toBe(10500);
  });

  // A cash refund (e.g. a pharmacy return's refundMethod — see
  // MedicinePurchaseReturn and dailyReportService.ts) is money that
  // physically left the drawer today and must reduce collection, unlike
  // every other input above which only ever adds.
  it("subtracts a cash refund from today's total and its own method bucket", () => {
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 1000, method: "cash" }],
      cashRefunds: [{ amount: 400, method: "cash" }],
    });

    expect(summary.cashRefunded).toBe(400);
    expect(summary.totalCollected).toBe(600);
    expect(summary.byMethod).toEqual({ cash: 600 });
  });

  it("does NOT subtract a refund given as a credit adjustment or an undetermined method", () => {
    // Pharmacy's own three refundMethod options: only "cash" means real
    // money moved. "adjustment" (credit toward a future bill) and "other"
    // must not be assumed to have emptied the drawer.
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 1000, method: "cash" }],
      cashRefunds: [
        { amount: 300, method: "adjustment" },
        { amount: 100, method: "other" },
        { amount: 50 }, // no method recorded at all
      ],
    });

    expect(summary.cashRefunded).toBe(0);
    expect(summary.totalCollected).toBe(1000);
  });

  it("ignores a non-positive or missing-amount refund", () => {
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 1000, method: "cash" }],
      cashRefunds: [
        { amount: 0, method: "cash" },
        { amount: -50, method: "cash" },
      ],
    });

    expect(summary.cashRefunded).toBe(0);
    expect(summary.totalCollected).toBe(1000);
  });

  it("treats a cash refund's method casing consistently, matching every other method check", () => {
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 1000, method: "cash" }],
      cashRefunds: [{ amount: 200, method: "CASH" }],
    });

    expect(summary.cashRefunded).toBe(200);
    expect(summary.totalCollected).toBe(800);
  });

  it("recognises a card or bank-transfer refund as real money too, in its own bucket", () => {
    // Appointment/pathology credit notes offer a richer refund-method set
    // than pharmacy's three options — any confirmed, named payment method
    // (not just literal cash) represents real money leaving the clinic.
    const summary = summariseCashCollections({
      invoicePayments: [
        { amount: 1000, method: "cash" },
        { amount: 500, method: "card" },
      ],
      cashRefunds: [{ amount: 200, method: "card" }],
    });

    expect(summary.cashRefunded).toBe(200);
    expect(summary.totalCollected).toBe(1300);
    expect(summary.byMethod).toEqual({ cash: 1000, card: 300 });
  });

  it("does NOT subtract a wallet-method refund — that path is already automatic", () => {
    const summary = summariseCashCollections({
      invoicePayments: [{ amount: 1000, method: "cash" }],
      cashRefunds: [{ amount: 500, method: "wallet" }],
    });

    expect(summary.cashRefunded).toBe(0);
    expect(summary.totalCollected).toBe(1000);
  });

  it("can take the day's cash bucket negative if refunds exceed collections", () => {
    // Unusual but not invalid: a day with only a large cash return and no
    // new cash sales. The figure should read as a genuine shortfall, not
    // be clamped to zero and hide it.
    const summary = summariseCashCollections({
      cashRefunds: [{ amount: 500, method: "cash" }],
    });

    expect(summary.cashRefunded).toBe(500);
    expect(summary.totalCollected).toBe(-500);
    expect(summary.byMethod).toEqual({ cash: -500 });
  });
});

describe("computeUnappliedDeposits", () => {
  it("totals money held for patients, which is the clinic's exposure", () => {
    const held = computeUnappliedDeposits([
      { patientId: "a", walletBalance: 500 },
      { patientId: "b", walletBalance: 0 },
      { patientId: "c", walletBalance: 250 },
      { patientId: "d" },
    ]);

    expect(held.totalHeld).toBe(750);
    expect(held.patientsHolding).toBe(2);
  });

  it("is zero when nothing is held", () => {
    expect(computeUnappliedDeposits([])).toEqual({
      totalHeld: 0,
      patientsHolding: 0,
    });
  });
});

describe("splitRevenueByLineKind — invoice-level discount on medicine", () => {
  // INV-2083.084-0251: two medicine lines of 1240 + 1280 = 2520, with a
  // flat NPR 20 typed into the counter's discount box (so it sits on the
  // invoice, not on either line) for a real total of 2500. The pharmacy
  // Sold Items list summed the lines and reported 2520 as the net.
  const items = [
    { amount: 1240, lineKind: "medicine" },
    { amount: 1280, lineKind: "medicine" },
  ];

  it("gives pharmacy the post-discount total, not the raw line sum", () => {
    expect(splitRevenueByLineKind(items, 2500).pharmacy).toBe(2500);
  });

  it("apportions an invoice-level discount across mixed line kinds", () => {
    // 2520 of medicine + 1000 consultation = 3520 of lines, less a 20
    // invoice discount = 3500. Pharmacy keeps its proportional share.
    const mixed = [...items, { amount: 1000, lineKind: "consultation" }];
    const split = splitRevenueByLineKind(mixed, 3500);

    expect(split.pharmacy + split.clinical).toBeCloseTo(3500, 2);
    expect(split.pharmacy).toBeLessThan(2520);
  });
});

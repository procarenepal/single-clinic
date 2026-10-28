import { describe, it, expect } from "vitest";

import {
  sortLedgerEntriesChronologically,
  computeRunningBalances,
  sumSupplierBalance,
} from "../supplierLedgerCore";

const d = (iso: string) => new Date(iso);
// Amounts are irrelevant to ordering — zeroed out so each fixture only
// states what the test actually varies (dates).
const noAmounts = { debitAmount: 0, creditAmount: 0 };

describe("sortLedgerEntriesChronologically", () => {
  it("orders by transaction date, not creation order", () => {
    const entries = [
      { id: "b", transactionDate: d("2026-10-10"), createdAt: d("2026-10-01"), ...noAmounts },
      { id: "a", transactionDate: d("2026-10-05"), createdAt: d("2026-10-02"), ...noAmounts },
    ];

    expect(sortLedgerEntriesChronologically(entries).map((e) => e.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("a backdated entry (typed in later, dated earlier) sorts before entries already in the system", () => {
    const entries = [
      {
        id: "typed-first",
        transactionDate: d("2026-10-15"),
        createdAt: d("2026-10-01"),
        ...noAmounts,
      },
      {
        id: "backdated-bill",
        transactionDate: d("2026-10-03"),
        createdAt: d("2026-10-20"), // entered into the system three weeks later
        ...noAmounts,
      },
    ];

    expect(sortLedgerEntriesChronologically(entries).map((e) => e.id)).toEqual([
      "backdated-bill",
      "typed-first",
    ]);
  });

  it("breaks a same-date tie with creation time, deterministically", () => {
    const entries = [
      { id: "second", transactionDate: d("2026-10-10"), createdAt: d("2026-10-10T09:00:00Z"), ...noAmounts },
      { id: "first", transactionDate: d("2026-10-10"), createdAt: d("2026-10-10T08:00:00Z"), ...noAmounts },
    ];

    expect(sortLedgerEntriesChronologically(entries).map((e) => e.id)).toEqual([
      "first",
      "second",
    ]);
  });

  it("does not mutate the input array", () => {
    const entries = [
      { id: "b", transactionDate: d("2026-10-10"), ...noAmounts },
      { id: "a", transactionDate: d("2026-10-05"), ...noAmounts },
    ];
    const original = [...entries];

    sortLedgerEntriesChronologically(entries);
    expect(entries).toEqual(original);
  });
});

describe("computeRunningBalances", () => {
  it("walks debit/credit in chronological order, not insertion order", () => {
    // A NPR 1000 purchase on the 1st, a NPR 400 payment on the 5th — even
    // though the payment was recorded in the system first.
    const entries = [
      {
        id: "payment",
        transactionDate: d("2026-10-05"),
        createdAt: d("2026-10-01"),
        debitAmount: 0,
        creditAmount: 400,
      },
      {
        id: "purchase",
        transactionDate: d("2026-10-01"),
        createdAt: d("2026-10-02"),
        debitAmount: 1000,
        creditAmount: 0,
      },
    ];

    const balances = computeRunningBalances(entries);

    expect(balances.get("purchase")).toBe(1000);
    expect(balances.get("payment")).toBe(600);
  });

  it("a supplier with no entries has an empty balance map", () => {
    expect(computeRunningBalances([]).size).toBe(0);
  });

  it("rounds the running total to 2dp, the one pure-money core module that used to skip it", () => {
    // 100.1 - 33.33333333 drifts into long binary-float tails without
    // rounding — the exact "497.00000000000006" failure mode
    // paymentApplicationCore.ts's own header comment calls out.
    const entries = [
      { id: "a", transactionDate: d("2026-10-01"), debitAmount: 100.1, creditAmount: 0 },
      { id: "b", transactionDate: d("2026-10-02"), debitAmount: 0, creditAmount: 33.333333 },
    ];

    const balances = computeRunningBalances(entries);

    expect(balances.get("b")).toBe(66.77);
    expect(Number.isInteger(balances.get("b")! * 100)).toBe(true);
  });
});

describe("sumSupplierBalance", () => {
  it("is just debit minus credit, order irrelevant", () => {
    expect(
      sumSupplierBalance([
        { debitAmount: 1000, creditAmount: 0 },
        { debitAmount: 0, creditAmount: 400 },
        { debitAmount: 500, creditAmount: 0 },
      ]),
    ).toBe(1100);
  });

  it("two entries created concurrently are both counted — neither can be lost in the sum", () => {
    // Regression guard for the race the old "trust the last-created
    // entry's own cached field" design was exposed to: two staff members
    // record a purchase and a payment seconds apart. A sum counts both
    // regardless of which one's write technically landed "last".
    const purchase = { debitAmount: 2000, creditAmount: 0 };
    const payment = { debitAmount: 0, creditAmount: 800 };

    expect(sumSupplierBalance([purchase, payment])).toBe(1200);
    expect(sumSupplierBalance([payment, purchase])).toBe(1200);
  });

  it("an empty ledger owes nothing", () => {
    expect(sumSupplierBalance([])).toBe(0);
  });

  it("rounds the sum to 2dp", () => {
    expect(
      sumSupplierBalance([
        { debitAmount: 100.1, creditAmount: 0 },
        { debitAmount: 0, creditAmount: 33.333333 },
      ]),
    ).toBe(66.77);
  });
});

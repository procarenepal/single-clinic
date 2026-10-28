import { describe, it, expect } from "vitest";

import { invoiceDues, type InvoiceLike } from "../patientOutstanding";

const invoice = (over: Partial<InvoiceLike> = {}): InvoiceLike => ({
  id: "inv-1",
  invoiceNumber: "INV-1",
  status: "finalized",
  balanceAmount: 1000,
  totalAmount: 1000,
  ...over,
});

describe("invoiceDues", () => {
  it("owes the full balance when there is no credit note", () => {
    const result = invoiceDues([invoice()]);

    expect(result).toHaveLength(1);
    expect(result[0].due).toBe(1000);
    expect(result[0].invoice.id).toBe("inv-1");
  });

  it("nets a full credit note to zero", () => {
    const cn = invoice({
      id: "cn-1",
      invoiceNumber: "CN-1",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -1000,
      balanceAmount: 0,
    });

    const result = invoiceDues([invoice(), cn]);

    // The credit note itself is never its own "due" row.
    expect(result).toHaveLength(0);
  });

  it("nets a partial credit note partially, by linkedInvoiceId", () => {
    const cn = invoice({
      id: "cn-1",
      invoiceNumber: "CN-1",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -400,
      balanceAmount: 0,
    });

    const result = invoiceDues([invoice(), cn]);

    expect(result).toHaveLength(1);
    expect(result[0].due).toBe(600);
  });

  it("also matches by linkedInvoiceNumber when linkedInvoiceId is absent", () => {
    const cn = invoice({
      id: "cn-1",
      invoiceNumber: "CN-1",
      isCreditNote: true,
      linkedInvoiceNumber: "INV-1",
      totalAmount: -1000,
      balanceAmount: 0,
    });

    const result = invoiceDues([invoice(), cn]);

    expect(result).toHaveLength(0);
  });

  it("excludes a cancelled invoice entirely", () => {
    const result = invoiceDues([invoice({ status: "cancelled" })]);

    expect(result).toHaveLength(0);
  });

  it("sums multiple partial credit notes against the same invoice", () => {
    const cn1 = invoice({
      id: "cn-1",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -300,
    });
    const cn2 = invoice({
      id: "cn-2",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -300,
    });

    const result = invoiceDues([invoice(), cn1, cn2]);

    expect(result).toHaveLength(1);
    expect(result[0].due).toBe(400);
  });

  it("leaves an unrelated invoice's due amount untouched by another invoice's credit note", () => {
    const other = invoice({ id: "inv-2", invoiceNumber: "INV-2" });
    const cn = invoice({
      id: "cn-1",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -1000,
    });

    const result = invoiceDues([invoice(), other, cn]);

    expect(result).toHaveLength(1);
    expect(result[0].invoice.id).toBe("inv-2");
    expect(result[0].due).toBe(1000);
  });

  it("never lets a credit note push the due amount negative", () => {
    // Defensive: a credit note larger than the remaining balance (e.g. the
    // balance was already partly paid down) must floor at 0, not go negative.
    const partiallyPaid = invoice({ balanceAmount: 200 });
    const cn = invoice({
      id: "cn-1",
      isCreditNote: true,
      linkedInvoiceId: "inv-1",
      totalAmount: -1000,
    });

    const result = invoiceDues([partiallyPaid, cn]);

    expect(result).toHaveLength(0);
  });
});

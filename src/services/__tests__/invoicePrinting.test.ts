import { describe, it, expect } from "vitest";
import { generateInvoiceHTML, generateAppointmentInvoiceHTML, batchSubtext } from "../../../src/utils/invoicePrinting";
import { PrintLayoutConfig } from "../../../src/types/printLayout";

describe("Invoice Printing Utility Footer/Quote Tests", () => {
  const mockClinic = {
    name: "Test Clinic",
    address: "Kathmandu",
    phone: "9800000000",
  };

  const mockPatient = {
    name: "John Doe",
    mobile: "9812345678",
    address: "Lalitpur",
  };

  const mockLayoutConfig: PrintLayoutConfig = {
    clinicId: "clinic_1",
    clinicName: "Test Clinic",
    address: "Kathmandu",
    city: "Kathmandu",
    state: "Bagmati",
    zipCode: "44600",
    country: "Nepal",
    phone: "9800000000",
    email: "test@clinic.com",
    logoPosition: "center",
    logoSize: "medium",
    logoWidth: 80,
    headerHeight: "standard",
    showFooter: true,
    footerText: "General Footer Quote",
    pathologyFooterText: "Pathology Specific Quote",
    pharmacyFooterText: "Pharmacy Specific Quote",
    appointmentFooterText: "Appointment Specific Quote",
    paperSize: "A4",
    margins: "normal",
    fontSize: "medium",
    contentFontSize: 12,
    fontFamily: "'Inter', sans-serif",
    showTagline: true,
    showAddress: true,
    showPhone: true,
    showEmail: true,
    showWebsite: true,
    updatedBy: "system",
  };

  it("should render pathology-specific footerText in generateInvoiceHTML when showFooter is true", () => {
    const mockBilling: any = {
      invoiceNumber: "INV-101",
      invoiceDate: new Date().toISOString(),
      patientName: "John Doe",
      items: [
        {
          testName: "CBC",
          quantity: 1,
          price: 500,
          amount: 500,
        },
      ],
      subtotal: 500,
      totalAmount: 500,
      paidAmount: 500,
      balanceAmount: 0,
    };

    const html = generateInvoiceHTML(mockBilling, "THERMAL_80MM", mockClinic, mockLayoutConfig);
    expect(html).toContain("Pathology Specific Quote");
    expect(html).not.toContain("General Footer Quote");
  });

  it("should render appointment-specific footerText in generateAppointmentInvoiceHTML when showFooter is true", () => {
    const mockInvoice: any = {
      invoiceNumber: "INV-202",
      invoiceDate: new Date().toISOString(),
      patientName: "John Doe",
      items: [
        {
          appointmentTypeName: "Consultation",
          quantity: 1,
          price: 1000,
          amount: 1000,
        },
      ],
      subtotal: 1000,
      totalAmount: 1000,
      paidAmount: 1000,
      balanceAmount: 0,
    };

    // Test on Thermal format
    const htmlThermal = generateAppointmentInvoiceHTML(
      mockInvoice,
      mockClinic,
      mockLayoutConfig,
      mockPatient,
      "THERMAL_80MM"
    );
    expect(htmlThermal).toContain("Appointment Specific Quote");
    expect(htmlThermal).not.toContain("General Footer Quote");

    // Test on A4 format
    const htmlA4 = generateAppointmentInvoiceHTML(
      mockInvoice,
      mockClinic,
      mockLayoutConfig,
      mockPatient,
      "A4"
    );
    expect(htmlA4).toContain("Appointment Specific Quote");
    expect(htmlA4).not.toContain("General Footer Quote");
  });

  it("should fallback to general footerText if section-specific footer is empty", () => {
    const fallbackConfig = {
      ...mockLayoutConfig,
      pathologyFooterText: "",
      appointmentFooterText: "",
    };

    const mockInvoice: any = {
      invoiceNumber: "INV-202",
      invoiceDate: new Date().toISOString(),
      patientName: "John Doe",
      items: [
        {
          appointmentTypeName: "Consultation",
          quantity: 1,
          price: 1000,
          amount: 1000,
        },
      ],
      subtotal: 1000,
      totalAmount: 1000,
      paidAmount: 1000,
      balanceAmount: 0,
    };

    const html = generateAppointmentInvoiceHTML(
      mockInvoice,
      mockClinic,
      fallbackConfig,
      mockPatient,
      "A4"
    );
    expect(html).toContain("General Footer Quote");
  });

  describe("purchaser's PAN on an appointment invoice", () => {
    const panInvoice = (extra: Record<string, unknown>): any => ({
      invoiceNumber: "INV-2083.084-0096",
      invoiceDate: new Date().toISOString(),
      patientName: "Namita Giri",
      items: [
        {
          appointmentTypeName: "Doctor Consultation",
          quantity: 1,
          price: 700,
          amount: 700,
        },
      ],
      subtotal: 700,
      totalAmount: 700,
      paidAmount: 700,
      balanceAmount: 0,
      ...extra,
    });

    const render = (invoice: any, patient: any = mockPatient) =>
      generateAppointmentInvoiceHTML(
        invoice,
        mockClinic,
        mockLayoutConfig,
        patient,
        "A4",
      );

    it("prints a PAN stored as patientPanVat", () => {
      // Front-office checkout and the prescription fallback write only this
      // field — it is also what the patient record uses and what is sent to
      // Java/IRD. Reading buyerPan alone printed a blank Purchaser's PAN on
      // every invoice those paths raised.
      expect(render(panInvoice({ patientPanVat: "555555555" }))).toContain(
        "555555555",
      );
    });

    it("prints a PAN stored as buyerPan", () => {
      expect(render(panInvoice({ buyerPan: "123456789" }))).toContain(
        "123456789",
      );
    });

    it("falls back to the patient record's PAN", () => {
      const html = render(panInvoice({}), {
        ...mockPatient,
        patientPanVat: "777777777",
      });

      expect(html).toContain("777777777");
    });

    it("still renders the PAN row when nothing holds one", () => {
      // Schedule 6 gives Purchaser's PAN a fixed slot, so it must print
      // empty rather than vanish.
      expect(render(panInvoice({}))).toContain("PAN");
    });
  });
});

describe("batchSubtext — batch/expiry printed on a dispensed medicine line", () => {
  it("names the batch and its expiry", () => {
    expect(
      batchSubtext([
        { batchNumber: "B1", quantity: 2, expiryDate: "2027-06-30" },
      ]),
    ).toBe("Batch: B1 (Exp: Jun 2027)");
  });

  it("omits the quantity for a single batch, since the Qty column says it", () => {
    expect(batchSubtext([{ batchNumber: "B1", quantity: 5 }])).toBe("Batch: B1");
  });

  it("names every batch with its quantity when FEFO splits the line", () => {
    const out = batchSubtext([
      { batchNumber: "OLD", quantity: 2, expiryDate: "2027-06-30" },
      { batchNumber: "NEW", quantity: 1, expiryDate: "2028-06-30" },
    ]);

    expect(out).toBe("Batch: OLD x2 (Exp: Jun 2027) | Batch: NEW x1 (Exp: Jun 2028)");
  });

  it("accepts a Firestore Timestamp or a Date, not just a string", () => {
    const asDate = new Date("2029-06-30T00:00:00");
    const asTimestamp = { toDate: () => asDate };

    expect(batchSubtext([{ batchNumber: "T", expiryDate: asTimestamp }])).toBe(
      "Batch: T (Exp: Jun 2029)",
    );
    expect(batchSubtext([{ batchNumber: "D", expiryDate: asDate }])).toBe(
      "Batch: D (Exp: Jun 2029)",
    );
  });

  it("prints the batch alone when the expiry is absent or unparseable", () => {
    expect(batchSubtext([{ batchNumber: "B1", expiryDate: null }])).toBe("Batch: B1");
    expect(batchSubtext([{ batchNumber: "B1", expiryDate: "not-a-date" }])).toBe("Batch: B1");
  });

  it("stays undefined for a service line, which has no batches at all", () => {
    expect(batchSubtext(undefined)).toBeUndefined();
    expect(batchSubtext([])).toBeUndefined();
    expect(batchSubtext([{ quantity: 1 }])).toBeUndefined();
  });
});

describe("batch/expiry reaches the rendered appointment invoice", () => {
  const clinic = { name: "Test Clinic", address: "Kathmandu", phone: "1", email: "a@b.c" };

  const render = (items: any[]) =>
    generateAppointmentInvoiceHTML(
      {
        invoiceNumber: "INV-900",
        invoiceDate: new Date("2026-11-30T00:00:00").toISOString(),
        patientName: "Niraj Kumar Mandal",
        items,
        subtotal: 440,
        discountAmount: 0,
        totalAmount: 440,
        paidAmount: 440,
        balanceAmount: 0,
      } as any,
      clinic,
      null,
      { name: "Niraj Kumar Mandal" },
      "A4",
    );

  it("prints the batch and expiry on a dispensed medicine line", () => {
    const html = render([
      {
        appointmentTypeName: "A TOP 20% CREAM 15gm",
        lineKind: "medicine",
        quantity: 1,
        price: 440,
        amount: 440,
        batchAllocations: [
          { stockDocId: "s1", quantity: 1, batchNumber: "GFH-10036", expiryDate: "2028-06-30" },
        ],
      },
    ]);

    expect(html).toContain("Batch: GFH-10036");
    expect(html).toContain("Exp: Jun 2028");
  });

  it("adds nothing to a service line, which has no batches", () => {
    const html = render([
      { appointmentTypeName: "Doctor Consultation", quantity: 1, price: 700, amount: 700 },
    ]);

    expect(html).not.toContain("Batch:");
  });
});

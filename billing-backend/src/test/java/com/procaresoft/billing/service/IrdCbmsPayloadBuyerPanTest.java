package com.procaresoft.billing.service;

import com.procaresoft.billing.model.ClinicIrdConfig;
import com.procaresoft.billing.model.Invoice;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/**
 * buyer_pan used to be sent as "" (never null) whenever a buyer had none on
 * file. IRD's /api/billreturn (credit notes) deserializes this field into a
 * nullable decimal and rejects "" outright ("The JSON value could not be
 * converted to System.Nullable`1[System.Decimal]") — confirmed live,
 * against every credit note this clinic has filed so far. /api/bill
 * (regular invoices) tolerates "" fine, confirmed directly in MySQL against
 * this clinic's own successfully-synced invoices — so the two CBMS
 * endpoints evidently type this field differently on IRD's side; this pins
 * the fix (send null instead of "") for both.
 */
class IrdCbmsPayloadBuyerPanTest {

    private static Invoice invoiceWithPan(String buyerPan) {
        Invoice invoice = new Invoice();

        invoice.setInvoiceNumber("INV-TEST");
        invoice.setInvoiceDate(LocalDate.of(2026, 1, 1));
        invoice.setBuyerName("Test Patient");
        invoice.setBuyerPan(buyerPan);
        invoice.setTotalAmount(BigDecimal.TEN);
        invoice.setTaxableAmount(BigDecimal.TEN);
        invoice.setTaxAmount(BigDecimal.ZERO);
        invoice.setExemptAmount(BigDecimal.ZERO);

        return invoice;
    }

    private static ClinicIrdConfig config() {
        ClinicIrdConfig config = new ClinicIrdConfig();

        config.setSellerPan("999999999");

        return config;
    }

    @Test
    void noPanOnFileIsSentAsNullNotEmptyString_onRegularInvoice() {
        Map<String, Object> payload =
                IrdCbmsService.buildPayload(invoiceWithPan(null), config(), "2083.084", false);

        assertNull(payload.get("buyer_pan"));
    }

    @Test
    void blankPanOnFileIsAlsoSentAsNull_notJustTrueNull() {
        Map<String, Object> payload =
                IrdCbmsService.buildPayload(invoiceWithPan("   "), config(), "2083.084", false);

        assertNull(payload.get("buyer_pan"));
    }

    @Test
    void noPanOnFileIsSentAsNull_onCreditNote() {
        // The actual failing case: every real 400 this clinic hit was on
        // isReturn=true (credit notes), never a regular invoice.
        Map<String, Object> payload =
                IrdCbmsService.buildPayload(invoiceWithPan(null), config(), "2083.084", true);

        assertNull(payload.get("buyer_pan"));
    }

    @Test
    void aRealPanIsPassedThroughUnchanged() {
        Map<String, Object> payload =
                IrdCbmsService.buildPayload(invoiceWithPan("609796081"), config(), "2083.084", false);

        assertEquals("609796081", payload.get("buyer_pan"));
    }
}

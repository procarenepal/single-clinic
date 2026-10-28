package com.procaresoft.billing.controller;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.procaresoft.billing.service.CallerAuthorizationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * GET /{id}/sync-log — an invoice's full IRD sync attempt history, not just
 * the single latest code it carries. IrdCbmsService.syncInvoice runs (and
 * logs an attempt) synchronously during /create itself, even when the
 * clinic has no IRD config at all (it logs the "not configured" outcome) —
 * so every invoice created in this suite already has at least one row to
 * read back.
 */
@SpringBootTest
@AutoConfigureMockMvc(addFilters = false)
@ActiveProfiles("test")
class BillingControllerSyncLogTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    private static CallerAuthorizationService.Caller admin() {
        return new CallerAuthorizationService.Caller("admin-uid", "clinic-admin", true, true);
    }

    private String createInvoice(String clinicId, String buyer) throws Exception {
        // irdEnabled:true is what makes /create call IrdCbmsService.syncInvoice
        // synchronously (InvoiceCreationService only does so inside that
        // flag) — without it, nothing is logged and this suite's whole
        // premise (every created invoice already has a sync-log row) breaks.
        String body = """
                {
                  "buyerName": "%s",
                  "totalAmount": 113,
                  "taxableAmount": 100,
                  "taxAmount": 13,
                  "exemptAmount": 0,
                  "fiscalYear": "2083.084",
                  "irdEnabled": true,
                  "items": [
                    {"itemName": "Consultation", "quantity": 1, "rate": 100, "totalAmount": 100, "isTaxable": true}
                  ]
                }
                """.formatted(buyer);
        MvcResult res = mockMvc.perform(post("/api/billing/create")
                        .requestAttr("clinicId", clinicId)
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).get("invoiceNumber").asText();
    }

    private String ledgerRowId(String clinicId, String invoiceNumber) throws Exception {
        MvcResult res = mockMvc.perform(get("/api/billing/invoice-by-number")
                        .param("invoiceNumber", invoiceNumber)
                        .requestAttr("clinicId", clinicId)
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin()))
                .andExpect(status().isOk())
                .andReturn();
        return objectMapper.readTree(res.getResponse().getContentAsString()).get("id").asText();
    }

    @Test
    void syncLogIncludesTheCreationTimeAttempt() throws Exception {
        String number = createInvoice("default", "Sync Log Patient");
        String id = ledgerRowId("default", number);

        MvcResult res = mockMvc.perform(get("/api/billing/" + id + "/sync-log")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin()))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode history = objectMapper.readTree(res.getResponse().getContentAsString());
        assertTrue(history.isArray());
        assertTrue(history.size() >= 1, "invoice creation itself should have logged a sync attempt");

        JsonNode first = history.get(0);
        assertFalse(first.get("attemptAt").asText().isBlank());
        assertFalse(first.get("success").asBoolean(), "no IRD config in tests — the creation-time attempt must be recorded as failed");
        assertFalse(first.get("responseCode").asText().isBlank());
    }

    @Test
    void syncLogRefusesAccessFromAnotherClinic() throws Exception {
        String number = createInvoice("default", "Cross Clinic Patient");
        String id = ledgerRowId("default", number);

        mockMvc.perform(get("/api/billing/" + id + "/sync-log")
                        .requestAttr("clinicId", "a-completely-different-clinic")
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin()))
                .andExpect(status().isForbidden());
    }

    @Test
    void syncLogReturns404ForAnUnknownInvoiceId() throws Exception {
        mockMvc.perform(get("/api/billing/999999999/sync-log")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin()))
                .andExpect(status().isNotFound());
    }

    @Test
    void retryingSyncAddsASecondRowWithoutReplacingTheFirst() throws Exception {
        String number = createInvoice("default", "Retry Patient");
        String id = ledgerRowId("default", number);

        mockMvc.perform(post("/api/billing/" + id + "/retry-sync")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"fiscalYear\":\"2083.084\",\"isReturn\":false}"))
                .andExpect(status().isOk());

        MvcResult res = mockMvc.perform(get("/api/billing/" + id + "/sync-log")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "admin-uid")
                        .requestAttr("caller", admin()))
                .andExpect(status().isOk())
                .andReturn();

        JsonNode history = objectMapper.readTree(res.getResponse().getContentAsString());
        assertEquals(2, history.size(), "creation + one retry = two immutable attempts, oldest and newest both kept");
    }
}

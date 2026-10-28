package com.procaresoft.billing.controller;

import com.procaresoft.billing.service.CallerAuthorizationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Until now this endpoint checked only that the caller belonged to a clinic,
 * never that they administered it — any signed-in staff/doctor/expert/hr
 * account could view, and overwrite, the clinic's real IRD/CBMS tax-filing
 * credentials and the URL every future invoice sync POSTs them to. These
 * tests pin the requireLedgerAdmin gate now applied to both GET and PUT,
 * mirroring BillingControllerLedgerAuthorizationTest's tier-2 guard.
 */
@SpringBootTest
@AutoConfigureMockMvc(addFilters = false)
@ActiveProfiles("test")
class ClinicIrdConfigControllerAuthTest {

    @Autowired
    private MockMvc mockMvc;

    private static CallerAuthorizationService.Caller caller(boolean admin) {
        return new CallerAuthorizationService.Caller("uid-under-test",
                admin ? "clinic-admin" : "staff", admin, true);
    }

    @Test
    void getConfigIsRefusedToANonAdministrator() throws Exception {
        mockMvc.perform(get("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test")
                        .requestAttr("caller", caller(false)))
                .andExpect(status().isForbidden());
    }

    @Test
    void upsertConfigIsRefusedToANonAdministrator() throws Exception {
        mockMvc.perform(put("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test")
                        .requestAttr("caller", caller(false))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"irdEnvironment\":\"mock\",\"enabled\":false}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void aMissingCallerIsRefusedRatherThanWavedThrough() throws Exception {
        mockMvc.perform(get("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test"))
                .andExpect(status().isForbidden());
    }

    @Test
    void anAdministratorIsNotStoppedByTheGate() throws Exception {
        mockMvc.perform(get("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test")
                        .requestAttr("caller", caller(true)))
                .andExpect(status().isOk());
    }

    @Test
    void upsertRefusesAUrlOutsideIrdsDocumentedHost() throws Exception {
        // The allowlist itself: even an administrator cannot point the IRD
        // sync target at an attacker-controlled host.
        mockMvc.perform(put("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test")
                        .requestAttr("caller", caller(true))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"irdEnvironment\":\"live\",\"irdApiUrl\":\"https://evil.example.com/api\",\"enabled\":true}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void upsertAcceptsIrdsRealHost() throws Exception {
        mockMvc.perform(put("/api/billing/clinic-config")
                        .requestAttr("clinicId", "default")
                        .requestAttr("userUid", "uid-under-test")
                        .requestAttr("caller", caller(true))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"irdEnvironment\":\"live\",\"irdApiUrl\":\"https://cbapi.ird.gov.np\",\"enabled\":true}"))
                .andExpect(status().isOk());
    }
}

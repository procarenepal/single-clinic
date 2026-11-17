package com.procaresoft.billing.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.procaresoft.billing.model.ClinicIrdConfig;
import com.procaresoft.billing.model.Invoice;
import com.procaresoft.billing.model.IrdSyncLog;
import com.procaresoft.billing.repository.IrdSyncLogRepository;
import com.procaresoft.billing.util.BikramSambatDate;
import lombok.RequiredArgsConstructor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestTemplate;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.HttpEntity;
import org.springframework.http.ResponseEntity;
import org.springframework.http.HttpMethod;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Submits invoices to IRD's CBMS API. Credentials are always resolved
 * server-side via ClinicIrdConfigService, keyed by the invoice's owning
 * clinic — this service never accepts credentials from a caller.
 *
 * Every attempt (success, failure, or skipped-as-unconfigured) is recorded in
 * ird_sync_log as an immutable audit row — the record that proves what was
 * actually sent to/received from IRD for a given invoice.
 */
@Service
@RequiredArgsConstructor
public class IrdCbmsService {

    private static final Logger log = LoggerFactory.getLogger(IrdCbmsService.class);

    // IRD's own CBMS API documentation (section "API to post bill to CBMS")
    // names exactly one API URL — https://cbapi.ird.gov.np/api/bill — for
    // both production and testing; there is no separate sandbox host or
    // path. Testing is done against this SAME URL using IRD's published
    // test credentials (username "Test_CBMS", password "test@321",
    // seller_pan "999999999"), not a different endpoint. The "sandbox"
    // entry below previously appended a fabricated "/sandbox" path, so
    // every sandbox-mode sync hit a real 404 from IRD's server (confirmed
    // live: cbms_response_code 404 on every attempt for a sandbox-mode
    // clinic). "sandbox" and "live" now resolve identically; the clinic's
    // own ird_environment + credentials are what distinguish them.
    private static final Map<String, String> ENVIRONMENT_ENDPOINTS = Map.of(
            "live", "https://cbapi.ird.gov.np",
            "sandbox", "https://cbapi.ird.gov.np",
            "mock", "mock");

    private final ClinicIrdConfigService clinicIrdConfigService;
    private final IrdSyncLogRepository irdSyncLogRepository;
    // A default RestTemplate has NO connect/read timeout (0 = wait forever).
    // syncInvoice() runs inside InvoiceCreationService's @Transactional
    // method, which holds the invoice_sequence row lock for its whole
    // duration (the sequence increment and the invoice insert must commit
    // together — see InvoiceSequenceService's javadoc) — so a slow or
    // hung IRD response didn't just make one request wait, it held that
    // single clinic-wide counter row locked for as long as IRD took,
    // queuing every other concurrent invoice/credit-note/pharmacy-sale
    // creation behind it until MySQL's own lock_wait_timeout (50s) killed
    // them with "Lock wait timeout exceeded" — surfaced to staff as an
    // opaque "Failed to submit invoice". Bounding these timeouts caps the
    // worst case instead of letting one slow government-API call stall
    // the whole clinic's billing.
    private final RestTemplate restTemplate = buildRestTemplate();
    private final ObjectMapper objectMapper = new ObjectMapper();

    private static RestTemplate buildRestTemplate() {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(10_000);
        factory.setReadTimeout(20_000);
        return new RestTemplate(factory);
    }

    public SyncResult syncInvoice(Invoice invoice, String fiscalYear, boolean isReturn) {
        Optional<ClinicIrdConfig> configOpt = clinicIrdConfigService.resolveForClinic(invoice.getClinicId());
        if (configOpt.isEmpty() || !configOpt.get().isEnabled()) {
            SyncResult result = new SyncResult(false, "IRD sync is not configured or not enabled for this clinic", "400");
            persistLog(invoice, null, result);
            return result;
        }
        ClinicIrdConfig config = configOpt.get();

        String baseUrl = resolveBaseUrl(config);
        Map<String, Object> payload;

        try {
            // buildPayload calls BikramSambatDate.toBsDateString, which
            // throws a plain IllegalArgumentException once the invoice date
            // falls outside its hardcoded BS-year table (~AD 2033/2034).
            // Unlike every other failure mode in this method, that
            // exception used to propagate straight out of syncInvoice and
            // roll back the whole @Transactional invoice-creation call —
            // including the already-persisted Invoice row and sequence
            // counter increment done moments earlier in the same
            // transaction. Converting it into an ordinary failed
            // SyncResult here, like every other failure path in this
            // method, lets that date instead be recorded as a failed sync
            // for later retry.
            payload = buildPayload(invoice, config, fiscalYear, isReturn);
        } catch (Exception e) {
            log.error("Exception building IRD payload for invoice {}", invoice.getInvoiceNumber(), e);
            SyncResult result = new SyncResult(false, "Exception building IRD payload: " + e.getMessage(), "500");
            persistLog(invoice, null, result);
            return result;
        }

        if ("mock".equals(baseUrl)) {
            log.info("MOCK IRD sync for invoice {} (clinic {})", invoice.getInvoiceNumber(), invoice.getClinicId());
            SyncResult result = new SyncResult(true, "MOCK: not actually sent to IRD", "200-MOCK");
            persistLog(invoice, payload, result);
            return result;
        }

        if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
            // Guards against a malformed manual clinic_ird_config.ird_api_url (e.g. someone
            // saved "test" as a placeholder) reaching RestTemplate, which throws an opaque
            // IllegalArgumentException("URI is not absolute") instead of a clean failure.
            SyncResult result = new SyncResult(false,
                    "Configured IRD API URL is not a valid absolute URL: " + baseUrl, "400");
            persistLog(invoice, payload, result);
            return result;
        }

        try {
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            HttpEntity<Map<String, Object>> entity = new HttpEntity<>(payload, headers);

            String endpoint = isReturn ? baseUrl + "/api/billreturn" : baseUrl + "/api/bill";

            ResponseEntity<String> response = restTemplate.exchange(endpoint, HttpMethod.POST, entity, String.class);

            SyncResult result = interpretCbmsResponse(
                    response.getStatusCode().value(), response.getBody(), isReturn);
            persistLog(invoice, payload, result, response.getBody());
            return result;

        } catch (org.springframework.web.client.HttpStatusCodeException e) {
            log.warn("HTTP error during IRD sync for invoice {}: {} - {}", invoice.getInvoiceNumber(),
                    e.getStatusCode(), e.getResponseBodyAsString());
            // CBMS answers a model-validation failure (and others) with a
            // non-2xx HTTP status whose BODY still carries its own documented
            // code, e.g. HTTP 400 with body {"message":"104"}. This used to
            // be stored as the bare HTTP status ("400") with the raw body
            // dumped into the message — so the one case this backend had
            // actually reached CBMS and gotten a real, documented answer
            // ("104: model invalid") was indistinguishable from "clinic not
            // configured", which also happens to use "400". Extracting the
            // real code here, same as the 2xx path already does, is what
            // makes cbms_response_code and the UI's explanation of it
            // trustworthy for this class of response too.
            String embeddedCode = extractCbmsCode(e.getResponseBodyAsString());
            SyncResult result = embeddedCode != null
                    ? describeCode(embeddedCode, isReturn)
                    : new SyncResult(false, "Sync failed: " + e.getResponseBodyAsString(),
                            String.valueOf(e.getStatusCode().value()));
            persistLog(invoice, payload, result, e.getResponseBodyAsString());
            return result;
        } catch (Exception e) {
            log.error("Exception during IRD sync for invoice {}", invoice.getInvoiceNumber(), e);
            SyncResult result = new SyncResult(false, "Exception during IRD sync: " + e.getMessage(), "500");
            persistLog(invoice, payload, result, e.getMessage());
            return result;
        }
    }

    /**
     * CBMS reports its verdict as an application code in the response BODY,
     * not in the HTTP status. Per the API documentation (2079 Ashoj 28):
     *
     *   200  success
     *   100  API credentials do not match
     *   101  bill already exists          (/api/bill)
     *        bill does not exist          (/api/billreturn)
     *   102  exception while saving bill details
     *   103  unknown exception — check URL and model
     *   104  model invalid
     *   105  bill does not exist          (/api/billreturn, sales return)
     *
     * This used to treat any HTTP 2xx as a successful filing and never read
     * the body. A credentials rotation at IRD would therefore have marked
     * every subsequent invoice as synced while none were accepted — and
     * nothing downstream could have told, because the ledger, the Schedule 5
     * register, the retry scheduler and the Firestore mirror all key off
     * SyncResult.isSuccess().
     *
     * The stored responseCode is now the CBMS code itself, so cbms_response_code
     * in the ledger says what IRD actually said. Package-private and static
     * so the mapping can be tested without a Spring context or a network.
     */
    static SyncResult interpretCbmsResponse(int httpStatus, String body, boolean isReturn) {
        if (httpStatus < 200 || httpStatus > 299) {
            return new SyncResult(false, "Sync failed: HTTP " + httpStatus + " " + nullToEmpty(body),
                    String.valueOf(httpStatus));
        }

        String code = extractCbmsCode(body);
        if (code == null) {
            // Off-contract: a 2xx with no recognisable code. Refusing to call
            // this a success is the safe direction — the scheduler retries it
            // (bounded) and the failures report shows it, rather than the
            // ledger claiming a filing nobody can confirm.
            return new SyncResult(false,
                    "Sync failed: CBMS returned HTTP " + httpStatus + " with no recognisable response code: "
                    + nullToEmpty(body), "2xx-NOCODE");
        }

        return describeCode(code, isReturn);
    }

    /** What a given CBMS application code means — shared by the 2xx path above and the non-2xx path in syncInvoice's catch block. */
    private static SyncResult describeCode(String code, boolean isReturn) {
        switch (code) {
            case "200":
                return new SyncResult(true, "Synced successfully", code);
            case "101":
                // Same code, opposite meaning on the two endpoints. On /api/bill
                // it means IRD already holds this number — a retry of a filing
                // that did land, which is exactly the idempotent case and is
                // correctly recorded as synced. On /api/billreturn it means the
                // referenced original is unknown to IRD, which is a hard failure.
                return isReturn
                        ? new SyncResult(false, "Sync failed: CBMS 101 — referenced bill does not exist", code)
                        : new SyncResult(true, "Synced: CBMS 101 — bill already exists (previously filed)", code);
            case "100":
                return new SyncResult(false, "Sync failed: CBMS 100 — API credentials do not match", code);
            case "102":
                return new SyncResult(false, "Sync failed: CBMS 102 — exception while saving bill details", code);
            case "103":
                return new SyncResult(false, "Sync failed: CBMS 103 — unknown exception, check API URL and model", code);
            case "104":
                return new SyncResult(false, "Sync failed: CBMS 104 — model invalid", code);
            case "105":
                return new SyncResult(false, "Sync failed: CBMS 105 — bill does not exist (sales return)", code);
            default:
                return new SyncResult(false, "Sync failed: CBMS returned unrecognised code " + code, code);
        }
    }

    /**
     * The documented contract is a bare code ("200"). Tolerate the obvious
     * wrappers a .NET host might add — surrounding quotes, whitespace, a JSON
     * object carrying the code as a value — without accepting arbitrary
     * digits from an error page: only a standalone 3-digit CBMS code counts.
     */
    static String extractCbmsCode(String body) {
        if (body == null) return null;
        String s = body.trim();
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            s = s.substring(1, s.length() - 1).trim();
        }
        if (s.matches("\\d{3}")) return s;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?<![\\d.])(\\d{3})(?![\\d.])").matcher(s);
        if (m.find()) return m.group(1);
        return null;
    }

    private static String nullToEmpty(String s) {
        return s == null ? "" : s;
    }

    private void persistLog(Invoice invoice, Map<String, Object> payload, SyncResult result) {
        persistLog(invoice, payload, result, null);
    }

    private void persistLog(Invoice invoice, Map<String, Object> payload, SyncResult result, String responseBody) {
        try {
            IrdSyncLog entry = new IrdSyncLog();
            entry.setInvoiceId(invoice.getId());
            entry.setRequestPayloadJson(payload != null ? objectMapper.writeValueAsString(redact(payload)) : null);
            entry.setResponseCode(result.getResponseCode());
            entry.setResponseBody(responseBody != null ? responseBody : result.getMessage());
            entry.setSuccess(result.isSuccess());
            irdSyncLogRepository.save(entry);
        } catch (Exception e) {
            // Logging failure must never break the actual sync flow — but it should be loud.
            log.error("Failed to persist IRD sync audit log for invoice {}", invoice.getInvoiceNumber(), e);
        }
    }

    private Map<String, Object> redact(Map<String, Object> payload) {
        Map<String, Object> copy = new HashMap<>(payload);
        if (copy.containsKey("password")) {
            copy.put("password", "***REDACTED***");
        }
        return copy;
    }

    private String resolveBaseUrl(ClinicIrdConfig config) {
        // Mock environment always wins, regardless of what's saved in
        // ird_api_url — the settings UI auto-fills that field with the real
        // IRD endpoint for display purposes even while "Mock" is selected,
        // and a manual override must never accidentally route mock-mode
        // traffic to IRD's real API.
        if ("mock".equals(config.getIrdEnvironment())) {
            return "mock";
        }
        String manual = config.getIrdApiUrl();
        if (manual != null && !manual.isBlank()) {
            return manual.replaceAll("/$", "");
        }
        return ENVIRONMENT_ENDPOINTS.getOrDefault(config.getIrdEnvironment(), "mock");
    }

    static Map<String, Object> buildPayload(Invoice invoice, ClinicIrdConfig config, String fiscalYear, boolean isReturn) {
        Map<String, Object> payload = new HashMap<>();
        payload.put("username", config.getIrdApiUsername());
        payload.put("password", config.getIrdApiPassword());
        payload.put("seller_pan", config.getSellerPan());
        // IRD's /api/billreturn (credit notes) deserializes this field into
        // a nullable decimal, and an empty string is not a valid decimal —
        // confirmed live, every credit note this clinic has filed so far
        // 400'd on exactly this field ("The JSON value could not be
        // converted to System.Nullable`1[System.Decimal]"). /api/bill
        // (regular invoices) tolerates "" fine — most of this clinic's own
        // synced invoices have a blank buyer_pan too, confirmed in MySQL —
        // so the two CBMS endpoints evidently type this field differently
        // on IRD's side, not something specific to our data. Sending null
        // instead of "" for a buyer with no PAN satisfies both.
        payload.put("buyer_pan",
                (invoice.getBuyerPan() != null && !invoice.getBuyerPan().isBlank())
                        ? invoice.getBuyerPan() : null);
        payload.put("buyer_name", invoice.getBuyerName() != null ? invoice.getBuyerName() : "Cash Sales");
        payload.put("fiscal_year", fiscalYear);
        payload.put("invoice_number", invoice.getInvoiceNumber());
        // IRD's own sample payloads give this as a Bikram Sambat date,
        // dot-separated ("2074.07.06") — not Gregorian. Every invoice this
        // backend ever sent used invoice.getInvoiceDate().toString()
        // (Gregorian, hyphen-separated) here, which CBMS rejected outright
        // on every single attempt ("104: model invalid"). See
        // BikramSambatDate's own doc comment for how this was found.
        payload.put("invoice_date",
                BikramSambatDate.toBsDateString(
                        invoice.getInvoiceDate() != null ? invoice.getInvoiceDate() : java.time.LocalDate.now()));
        payload.put("total_sales", invoice.getTotalAmount());
        payload.put("taxable_sales_vat", invoice.getTaxableAmount());
        payload.put("vat", invoice.getTaxAmount());
        // Excise, Health Service Tax, and Education Service Fee are not
        // charged by this system — sent as 0 to match IRD's documented
        // field list exactly (CBMS API Technical Document for Software
        // Developers), rather than omitting them or sending an undocumented
        // "zero_rated_sales" field their model binder doesn't expect.
        payload.put("excisable_amount", 0);
        payload.put("excise", 0);
        payload.put("taxable_sales_hst", 0);
        payload.put("hst", 0);
        payload.put("amount_for_esf", 0);
        payload.put("esf", 0);
        payload.put("export_sales", 0);
        payload.put("tax_exempted_sales", invoice.getExemptAmount());
        payload.put("isrealtime", true);
        payload.put("datetimeClient", java.time.LocalDateTime.now().toString());

        // /api/billreturn requires 4 fields beyond /api/bill's set (CBMS API
        // Technical Document, "API to post credit note (sales return)"):
        // ref_invoice_number, credit_note_number, credit_note_date,
        // reason_for_return. credit_note_number/date are just this credit
        // note's own invoice_number/invoice_date — only the reference to the
        // ORIGINAL invoice and the reason are separately persisted fields.
        if (isReturn) {
            payload.put("ref_invoice_number", invoice.getRefInvoiceNumber() != null ? invoice.getRefInvoiceNumber() : "");
            payload.put("credit_note_number", invoice.getInvoiceNumber());
            // Same BS-date requirement as invoice_date above.
            payload.put("credit_note_date",
                    invoice.getInvoiceDate() != null ? BikramSambatDate.toBsDateString(invoice.getInvoiceDate()) : "");
            payload.put("reason_for_return", invoice.getReasonForReturn() != null ? invoice.getReasonForReturn() : "");
        }

        return payload;
    }

    public static class SyncResult {
        private final boolean success;
        private final String message;
        private final String responseCode;

        public SyncResult(boolean success, String message, String responseCode) {
            this.success = success;
            this.message = message;
            this.responseCode = responseCode;
        }

        public boolean isSuccess() { return success; }
        public String getMessage() { return message; }
        public String getResponseCode() { return responseCode; }
    }
}

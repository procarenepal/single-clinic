package com.procaresoft.billing.dto;

import com.procaresoft.billing.model.IrdSyncLog;
import lombok.Data;
import java.time.format.DateTimeFormatter;

/**
 * One row of an invoice's full IRD sync attempt history — what
 * IrdSyncBadge's "Failed" pill only ever showed the LATEST of (the code
 * mirrored onto the invoice itself). Deliberately omits the raw
 * requestPayloadJson/responseBody: those can carry the full invoice payload
 * and are meant for a developer reading the database directly, not a staff
 * member diagnosing a sync failure from the UI. The response code and the
 * plain-English explanation of it are what answers "why did this fail" —
 * the explanation is computed client-side (see cbmsResponseCodes.ts) from
 * responseCode alone, so this DTO only needs to carry that.
 */
@Data
public class IrdSyncLogEntryDto {
    private final String attemptAt;
    private final String responseCode;
    private final boolean success;

    public static IrdSyncLogEntryDto fromEntity(IrdSyncLog entry) {
        return new IrdSyncLogEntryDto(
                entry.getAttemptAt() != null
                        ? entry.getAttemptAt().format(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
                        : null,
                entry.getResponseCode(),
                entry.isSuccess());
    }
}

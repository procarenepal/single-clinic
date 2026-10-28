"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteUserAccount = exports.setUserAccountDisabled = void 0;
const https_1 = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const auth_1 = require("firebase-admin/auth");
const firestore_1 = require("firebase-admin/firestore");
/**
 * Deactivating a staff/doctor/expert login (userService.deactivateUser,
 * called from Staff & User Management) used to only ever flip a Firestore
 * `isActive` flag. The person's actual Firebase Auth account — and any ID
 * token it had already issued — stayed fully valid: the client only
 * re-checks `isActive` inside onAuthStateChanged, which fires at sign-in but
 * doesn't re-fire on its own, so an already-open browser tab kept full
 * read/write access indefinitely after an admin believed the account was
 * cut off.
 *
 * This is the actual server-side enforcement point. It:
 *   1. Disables the Firebase Auth account (`disabled: true`), which blocks
 *      every future sign-in attempt and every future token refresh.
 *   2. On disable, also revokes the account's refresh tokens, so the
 *      *current* token cannot be renewed once it naturally expires.
 *
 * What this does NOT do: invalidate an ID token that was already issued and
 * hasn't expired yet. Firebase ID tokens are self-contained JWTs that
 * Firestore validates by signature/expiry, not by a live revocation check
 * on every request — so a tab with a live token keeps working for the rest
 * of that token's lifetime (at most ~1 hour) even after this function runs.
 * Closing that residual window would require a custom backend
 * re-validating every request with `checkRevoked: true`, which this
 * Firestore-rules-based app does not have. This function closes the
 * "deactivated but can still sign back in / stay signed in indefinitely"
 * gap, which is the one that actually matters for an admin revoking access
 * to a departing or compromised account.
 */
exports.setUserAccountDisabled = (0, https_1.onRequest)({ cors: true }, async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ success: false, message: "Method not allowed" });
            return;
        }
        const authHeader = req.headers.authorization || "";
        if (!authHeader.startsWith("Bearer ")) {
            res.status(401).json({
                success: false,
                message: "Missing or invalid Authorization header",
            });
            return;
        }
        let callerUid;
        try {
            const decoded = await (0, auth_1.getAuth)().verifyIdToken(authHeader.substring(7));
            callerUid = decoded.uid;
        }
        catch (_a) {
            res.status(401).json({ success: false, message: "Invalid or expired token" });
            return;
        }
        const { userId, disabled } = req.body || {};
        if (!userId ||
            typeof userId !== "string" ||
            typeof disabled !== "boolean") {
            res.status(400).json({
                success: false,
                message: "Missing or invalid userId/disabled",
            });
            return;
        }
        if (userId === callerUid) {
            // An admin disabling their own account through this path could lock
            // themselves out with nobody left able to reverse it.
            res.status(400).json({
                success: false,
                message: "You cannot change your own account's status",
            });
            return;
        }
        const db = (0, firestore_1.getFirestore)();
        const [callerSnap, targetSnap] = await Promise.all([
            db.collection("users").doc(callerUid).get(),
            db.collection("users").doc(userId).get(),
        ]);
        if (!callerSnap.exists) {
            res.status(403).json({ success: false, message: "Caller has no user record" });
            return;
        }
        if (!targetSnap.exists) {
            res.status(404).json({ success: false, message: "Target user not found" });
            return;
        }
        const callerData = callerSnap.data();
        const targetData = targetSnap.data();
        const callerIsAdmin = callerData.role === "clinic-admin" ||
            callerData.role === "clinic-super-admin" ||
            callerData.role === "super-admin";
        if (!callerIsAdmin || callerData.clinicId !== targetData.clinicId) {
            res.status(403).json({
                success: false,
                message: "Not authorised to change this account's status",
            });
            return;
        }
        await (0, auth_1.getAuth)().updateUser(userId, { disabled });
        if (disabled) {
            await (0, auth_1.getAuth)().revokeRefreshTokens(userId);
        }
        logger.info("setUserAccountDisabled: updated", {
            userId,
            disabled,
            callerUid,
        });
        res.json({ success: true });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error("setUserAccountDisabled: failed", { message });
        res.status(500).json({ success: false, message });
    }
});
/**
 * Permanently deletes a staff/doctor/expert LOGIN — the Firebase Auth
 * account, their `users/{uid}` Firestore doc, and their
 * `user_role_assignments` rows. Deliberately does NOT touch the separate
 * `doctors`/`experts` clinical profile (see userService's
 * syncClinicalProfileActiveStatus doc comment on why those are independent
 * records): a clinical profile's appointment/commission/visit history
 * needs to survive the person's login being removed, same as it already
 * survives deactivation.
 *
 * Done server-side in one call via the Admin SDK rather than split across
 * client Firestore writes + this function, so there's no window where the
 * Auth account is gone but the Firestore doc lingers (or vice versa) from
 * a partial client-side failure.
 */
exports.deleteUserAccount = (0, https_1.onRequest)({ cors: true }, async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ success: false, message: "Method not allowed" });
            return;
        }
        const authHeader = req.headers.authorization || "";
        if (!authHeader.startsWith("Bearer ")) {
            res.status(401).json({
                success: false,
                message: "Missing or invalid Authorization header",
            });
            return;
        }
        let callerUid;
        try {
            const decoded = await (0, auth_1.getAuth)().verifyIdToken(authHeader.substring(7));
            callerUid = decoded.uid;
        }
        catch (_a) {
            res.status(401).json({ success: false, message: "Invalid or expired token" });
            return;
        }
        const { userId } = req.body || {};
        if (!userId || typeof userId !== "string") {
            res.status(400).json({
                success: false,
                message: "Missing or invalid userId",
            });
            return;
        }
        if (userId === callerUid) {
            // Deleting your own account through this path could lock the
            // clinic out with nobody left able to administer it.
            res.status(400).json({
                success: false,
                message: "You cannot delete your own account",
            });
            return;
        }
        const db = (0, firestore_1.getFirestore)();
        const [callerSnap, targetSnap] = await Promise.all([
            db.collection("users").doc(callerUid).get(),
            db.collection("users").doc(userId).get(),
        ]);
        if (!callerSnap.exists) {
            res.status(403).json({ success: false, message: "Caller has no user record" });
            return;
        }
        if (!targetSnap.exists) {
            res.status(404).json({ success: false, message: "Target user not found" });
            return;
        }
        const callerData = callerSnap.data();
        const targetData = targetSnap.data();
        const callerIsAdmin = callerData.role === "clinic-admin" ||
            callerData.role === "clinic-super-admin" ||
            callerData.role === "super-admin";
        if (!callerIsAdmin || callerData.clinicId !== targetData.clinicId) {
            res.status(403).json({
                success: false,
                message: "Not authorised to delete this account",
            });
            return;
        }
        // Auth account first - if this throws, nothing else has happened yet
        // and the user record is still intact to retry against.
        try {
            await (0, auth_1.getAuth)().deleteUser(userId);
        }
        catch (authError) {
            // Already gone from Auth (e.g. a retry after a prior partial
            // failure) - fine, continue to clean up the Firestore side.
            if ((authError === null || authError === void 0 ? void 0 : authError.code) !== "auth/user-not-found")
                throw authError;
        }
        const assignmentsSnap = await db
            .collection("user_role_assignments")
            .where("userId", "==", userId)
            .get();
        const batch = db.batch();
        assignmentsSnap.docs.forEach((d) => batch.delete(d.ref));
        batch.delete(db.collection("users").doc(userId));
        await batch.commit();
        logger.info("deleteUserAccount: deleted", {
            userId,
            callerUid,
            assignmentsRemoved: assignmentsSnap.size,
        });
        res.json({ success: true });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error("deleteUserAccount: failed", { message });
        res.status(500).json({ success: false, message });
    }
});
//# sourceMappingURL=userAccountControl.js.map
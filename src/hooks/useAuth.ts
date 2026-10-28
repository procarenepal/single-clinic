import { useState, useEffect, useCallback, useMemo } from "react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updateProfile,
  updateEmail,
  EmailAuthProvider,
  reauthenticateWithCredential,
  verifyBeforeUpdateEmail,
  User as FirebaseUser,
} from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";

import { auth, db } from "../config/firebase";
import { User } from "../types/models";
import { onInvalidation } from "../services/invalidationChannel";
import { userService } from "../services/userService";
import { setCurrentClinicId } from "@/services/currentClinic";
import { cacheService } from "@/services/cacheService";

// Extended user type that includes Firebase user and our custom user data
interface ExtendedUser extends FirebaseUser {
  clinicId?: string;
  role?: string;
  isActive?: boolean;
  userData?: User;
}

export function useAuth(options: { dataOnly?: boolean } = {}) {
  const { dataOnly = false } = options;

  const [currentUser, setCurrentUser] = useState<ExtendedUser | null>(null);
  const [userClaims, setUserClaims] = useState<any>(null);
  const [userData, setUserData] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [clinicId, setClinicId] = useState<string | null>(null);
  // Added optimization state
  const [subscriptionValid, setSubscriptionValid] = useState<boolean | null>(
    null,
  );
  const [subscriptionLastChecked, setSubscriptionLastChecked] = useState<
    number | null
  >(null);
  const [permissionsReady, setPermissionsReady] = useState<boolean>(false);

  // Register new user - this is typically only used by admins in this system
  const register = async (email: string, password: string) => {
    return createUserWithEmailAndPassword(auth, email, password);
  };

  // Login existing user
  const login = async (email: string, password: string) => {
    return signInWithEmailAndPassword(auth, email, password);
  };

  // Logout current user
  const logout = async () => {
    // cacheService persists RBAC permissions and clinic-wide patient/
    // doctor/appointment lists to localStorage (TTL 3-10 min) — none of
    // the four logout call sites across the app cleared it, so that data
    // kept sitting in the browser's localStorage, readable by anyone with
    // access to the same device/profile, for up to its TTL after the
    // staff member who signed out believed the session had ended.
    cacheService.clearAll();

    return signOut(auth);
  };

  // Get the user data from Firestore
  const getUserData = async (uid: string) => {
    try {
      const userDocRef = doc(db, "users", uid);
      const userDoc = await getDoc(userDocRef);

      if (userDoc.exists()) {
        const data = userDoc.data();

        return { ...data, id: userDoc.id } as User;
      }

      return null;
    } catch (error) {
      console.error("Error fetching user data:", error);

      return null;
    }
  };

  // Check if the user has admin permissions for a clinic
  const isClinicAdmin = useCallback((): boolean => {
    return userData?.role === "clinic-admin";
  }, [userData?.role]);

  // System-owner tier no longer exists (single-clinic mode); kept as a
  // stable no-op for callers that still combine it with isClinicAdmin().
  const isSystemOwner = useCallback((): boolean => {
    return false;
  }, []);

  // Check if the user has permission to access a specific page
  const hasPagePermission = useCallback(
    async (pageId: string): Promise<boolean> => {
      if (!currentUser || !clinicId) {
        return false;
      }

      try {
        const { rbacService } = await import("../services/rbacService");

        return await rbacService.hasPagePermission(
          currentUser.uid,
          clinicId,
          pageId,
        );
      } catch (error) {
        console.error("Error checking page permission:", error);

        return false;
      }
    },
    [currentUser, clinicId, userData?.role],
  );

  // Synchronous cache-only permission check (returns null if not cached yet)
  const hasPagePermissionSync = useCallback(
    (pageId: string): boolean | null => {
      if (!currentUser || !clinicId) return false;
      try {
        const { cacheService } = require("../services/cacheService");
        const perms = cacheService.getUserPermissions(
          currentUser.uid,
          clinicId,
        );

        if (!perms) return null;

        return perms.pagePermissions.get(pageId) ?? false;
      } catch {
        return null;
      }
    },
    [currentUser, clinicId, userData?.role],
  );

  // Check if the user has permission to access a specific page by path (faster cached version)
  const hasPagePermissionByPath = useCallback(
    async (pagePath: string): Promise<boolean> => {
      if (!currentUser || !clinicId) {
        return false;
      }

      try {
        const { rbacService } = await import("../services/rbacService");
        const pageId = await rbacService.getPageIdByPath(
          currentUser.uid,
          clinicId,
          pagePath,
        );

        if (!pageId) {
          return false;
        }

        return await rbacService.hasPagePermission(
          currentUser.uid,
          clinicId,
          pageId,
        );
      } catch (error) {
        console.error("Error checking page permission by path:", error);

        return false;
      }
    },
    [currentUser, clinicId, userData?.role],
  );

  // Preload user permissions for better performance
  const preloadPermissions = useCallback(async (): Promise<void> => {
    if (!currentUser || !clinicId) {
      setPermissionsReady(true);

      return; // No user/clinic yet
    }

    try {
      const { rbacService } = await import("../services/rbacService");

      await rbacService.preloadUserPermissions(currentUser.uid, clinicId);
      setPermissionsReady(true);
    } catch (error) {
      console.error("Error preloading user permissions:", error);
      setPermissionsReady(false);
    }
  }, [currentUser, clinicId, userData?.role]);

  // Check clinic subscription status
  const checkClinicSubscription = useCallback(async (): Promise<boolean> => {
    if (!userData?.clinicId) {
      setSubscriptionValid(true);
      setSubscriptionLastChecked(Date.now());

      return true; // No clinic - always allow
    }

    try {
      const { clinicService } = await import("../services/clinicService");
      const clinic = await clinicService.getClinicById(userData.clinicId);

      if (!clinic) {
        return false; // Clinic not found
      }

      // Check if subscription is suspended, cancelled or expired
      const isSubscriptionSuspended = clinic.subscriptionStatus === "suspended";
      const isSubscriptionCancelled = clinic.subscriptionStatus === "cancelled";
      const isSubscriptionExpired =
        clinic.subscriptionEndDate &&
        new Date(clinic.subscriptionEndDate) < new Date();

      const valid =
        !isSubscriptionSuspended &&
        !isSubscriptionCancelled &&
        !isSubscriptionExpired;

      setSubscriptionValid(valid);
      setSubscriptionLastChecked(Date.now());

      return valid;
    } catch (error) {
      console.error("Error checking clinic subscription:", error);
      setSubscriptionValid(true);
      setSubscriptionLastChecked(Date.now());

      return true; // Default to allowing access if check fails
    }
  }, [userData?.role, userData?.clinicId]);

  // Get accessible pages for the current user
  const getAccessiblePages = useCallback(async (): Promise<any[]> => {
    if (!currentUser || !clinicId) {
      return [];
    }

    try {
      const { rbacService } = await import("../services/rbacService");

      return await rbacService.getAccessiblePagesForUser(
        currentUser.uid,
        clinicId,
      );
    } catch (error) {
      console.error("Error getting accessible pages:", error);

      return [];
    }
  }, [currentUser, clinicId, userData?.role]);

  // Update profile information (name, phone, photoURL)
  const updateProfileInfo = async (data: {
    displayName?: string;
    phone?: string;
    photoURL?: string;
  }) => {
    if (!currentUser) throw new Error("No user logged in");

    try {
      // 1. Update Firebase Auth Profile (for displayName and photoURL)
      if (data.displayName || data.photoURL) {
        await updateProfile(currentUser, {
          displayName: data.displayName || currentUser.displayName,
          photoURL: data.photoURL || currentUser.photoURL,
        });
      }

      // 2. Update Firestore User Document
      await userService.updateUser(currentUser.uid, {
        displayName: data.displayName,
        phone: data.phone,
        photoURL: data.photoURL,
      });

      // 3. Update Local State for immediate UI feedback
      const updatedUserData = { ...userData, ...data } as User;

      setUserData(updatedUserData);

      const updatedCurrentUser = { ...currentUser, ...data } as ExtendedUser;

      updatedCurrentUser.userData = updatedUserData;
      setCurrentUser(updatedCurrentUser);

      return { success: true };
    } catch (error) {
      console.error("Error updating profile info:", error);
      throw error;
    }
  };

  /**
   * Update user email address
   * @param {string} newEmail - New email address
   * @param {string} currentPassword - Current password for re-authentication
   */
  const updateEmailInfo = async (newEmail: string, currentPassword: string) => {
    if (!currentUser || !currentUser.email)
      throw new Error("No user logged in");

    try {
      // 1. Re-authenticate first (required for security-sensitive operations)
      const credential = EmailAuthProvider.credential(
        currentUser.email,
        currentPassword,
      );

      try {
        await reauthenticateWithCredential(currentUser, credential);
      } catch (reauthError: any) {
        console.error("Re-authentication failed:", reauthError);
        if (
          reauthError.code === "auth/wrong-password" ||
          reauthError.code === "auth/invalid-credential"
        ) {
          throw new Error("The current password you entered is incorrect.");
        }
        throw reauthError;
      }

      // 2. Update email in Firebase Auth
      // Note: verifyBeforeUpdateEmail is preferred as it verifies the new email before changing it
      // Some Firebase projects mandate this and throw auth/operation-not-allowed for updateEmail
      try {
        await verifyBeforeUpdateEmail(currentUser, newEmail);

        // Return success but with a pending flag
        // We DON'T update Firestore yet because the email hasn't actually changed in Auth
        // The user must click the link in their email first.
        return { success: true, pendingVerification: true };
      } catch (emailError: any) {
        console.error(
          "verifyBeforeUpdateEmail failed, trying updateEmail fallback:",
          emailError,
        );
        // Fallback for older configurations if verifyBeforeUpdateEmail isn't supported/allowed
        await updateEmail(currentUser, newEmail);

        // 3. Update email in Firestore User Document (only for instant updates)
        await userService.updateUser(currentUser.uid, { email: newEmail });

        // 4. Update local state
        const updatedUserData = { ...userData, email: newEmail } as User;

        setUserData(updatedUserData);

        const updatedCurrentUser = {
          ...currentUser,
          email: newEmail,
        } as ExtendedUser;

        updatedCurrentUser.userData = updatedUserData;
        setCurrentUser(updatedCurrentUser);

        return { success: true, pendingVerification: false };
      }
    } catch (error) {
      console.error("Error updating email info:", error);
      throw error;
    }
  };

  // Listen for authentication state changes
  useEffect(() => {
    if (dataOnly) return;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        try {
          // Get the ID token result which contains custom claims
          const idTokenResult = await firebaseUser.getIdTokenResult();

          setUserClaims(idTokenResult.claims);

          // Fetch additional user data from Firestore
          console.log("Fetching user data for UID:", firebaseUser.uid);
          const userDataFromFirestore = await getUserData(firebaseUser.uid);

          console.log("User data from Firestore:", userDataFromFirestore);

          if (userDataFromFirestore) {
            // Check if user is active
            if (!userDataFromFirestore.isActive) {
              console.warn("User is inactive! Logging them out instantly.");
              await signOut(auth);
              setCurrentUser(null);
              setUserData(null);
              setClinicId(null);
            setCurrentClinicId(null);
              setLoading(false);

              return;
            }

            // STANDALONE MODE: Assume subscription is always valid for the single installation
            setSubscriptionValid(true);
            setSubscriptionLastChecked(Date.now());

            // Create extended user object
            const extendedUser = firebaseUser as ExtendedUser;

            extendedUser.clinicId = userDataFromFirestore.clinicId;
            extendedUser.role = userDataFromFirestore.role;
            extendedUser.isActive = userDataFromFirestore.isActive;
            extendedUser.userData = userDataFromFirestore;
            // Set user data and preload permissions
            const userDataWithId = {
              ...userDataFromFirestore,
              id: firebaseUser.uid,
            };

            setCurrentUser(extendedUser);
            setUserData(userDataWithId);
            const effectiveClinicId =
              userDataFromFirestore.clinicId || "default";

            setClinicId(effectiveClinicId);
            setCurrentClinicId(effectiveClinicId);

            // STANDALONE MODE: Simplified permission preloading
            if (effectiveClinicId) {
              setTimeout(async () => {
                try {
                  const { rbacService } = await import(
                    "../services/rbacService"
                  );

                  await rbacService.preloadUserPermissions(
                    firebaseUser.uid,
                    userDataFromFirestore.clinicId,
                  );
                  setPermissionsReady(true);
                } catch (error) {
                  console.error(
                    "Error preloading permissions after auth:",
                    error,
                  );
                  setPermissionsReady(false);
                }
              }, 100);
            }
          } else {
            // User exists in Firebase Auth but not in Firestore
            setCurrentUser(firebaseUser as ExtendedUser);
          }
        } catch (error) {
          console.error("Error getting user claims:", error);
          setCurrentUser(firebaseUser as ExtendedUser);
        }
      } else {
        // No user is logged in
        setCurrentUser(null);
        setUserData(null);
        setClinicId(null);
            setCurrentClinicId(null);
        setSubscriptionValid(null);
        setPermissionsReady(false);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, [dataOnly]);

  // Focus / visibility-based subscription revalidation (throttled)
  useEffect(() => {
    if (dataOnly) return;
    const MIN_INTERVAL = 3 * 60 * 1000; // 3 minutes

    function maybeRevalidate() {
      if (!currentUser) return;
      const now = Date.now();

      if (
        subscriptionLastChecked &&
        now - subscriptionLastChecked < MIN_INTERVAL
      )
        return;
      checkClinicSubscription();
    }
    function onFocus() {
      maybeRevalidate();
    }
    function onVisibility() {
      if (document.visibilityState === "visible") maybeRevalidate();
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    dataOnly,
    currentUser,
    userData?.role,
    subscriptionLastChecked,
    checkClinicSubscription,
  ]);

  // Listen for cross-tab permission invalidations
  useEffect(() => {
    if (dataOnly || !currentUser || !clinicId) return;
    const off = onInvalidation((msg) => {
      if (msg.type === "permissions-invalidated" && msg.clinicId === clinicId) {
        if (msg.userIds && !msg.userIds.includes(currentUser.uid)) return;
        (async () => {
          try {
            const { rbacService } = await import("../services/rbacService");

            await rbacService.clearUserPermissionsCache(
              currentUser.uid,
              clinicId,
            );
            setPermissionsReady(false);
            await rbacService.preloadUserPermissions(currentUser.uid, clinicId);
            setPermissionsReady(true);
          } catch (e) {
            console.error("Error handling permission invalidation", e);
          }
        })();
      }
    });

    return () => {
      off();
    };
  }, [dataOnly]);

  // Memoize the return value to prevent unnecessary re-renders in consumers
  return useMemo(
    () => ({
      currentUser,
      userData,
      userClaims,
      isLoading: loading,
      clinicId,
      subscriptionValid,
      subscriptionLastChecked,
      permissionsReady,
      register,
      login,
      logout,
      getUserData,
      isClinicAdmin,
      isSystemOwner,
      hasPagePermission,
      hasPagePermissionSync,
      hasPagePermissionByPath,
      preloadPermissions,
      getAccessiblePages,
      checkClinicSubscription,
      updateProfileInfo,
      updateEmailInfo,
    }),
    [
      currentUser,
      userData,
      userClaims,
      loading,
      clinicId,
      subscriptionValid,
      subscriptionLastChecked,
      permissionsReady,
      isClinicAdmin,
      isSystemOwner,
      hasPagePermission,
      hasPagePermissionSync,
      hasPagePermissionByPath,
      preloadPermissions,
      getAccessiblePages,
      checkClinicSubscription,
      updateProfileInfo,
      updateEmailInfo,
    ],
  );
}

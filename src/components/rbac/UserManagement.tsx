import React, { useState, useEffect } from "react";
import {
  PlusIcon,
  EditIcon,
  UserIcon,
  ShieldIcon,
  MoreVerticalIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";

import { Role, UserRole, Doctor, Expert } from "../../types/models";
import { rbacService } from "../../services/rbacService";
import { userService } from "../../services/userService";
import { doctorService } from "../../services/doctorService";
import { expertService } from "../../services/expertService";
import { specialityService } from "../../services/specialityService";
import {
  missingClinicalFields,
  detectEmailCollision,
  emailCollisionMessage,
  normalizeEmail,
} from "../../services/core/staffCreationCore";
import { useAuthContext } from "../../context/AuthContext";

import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  useDisclosure,
} from "@/components/ui/modal";
import { addToast } from "@/components/ui/toast";
import {
  Card,
  CardBody,
  CardHeader,
  Button,
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Input,
  Select,
  SelectItem,
  Chip,
  Avatar,
  CheckboxGroup,
  Checkbox,
  Divider,
  Spinner,
  Dropdown,
  DropdownTrigger,
  DropdownMenu,
  DropdownItem,
} from "@/components/ui";

interface UserManagementProps {
  clinicId: string;
}

export const UserManagement: React.FC<UserManagementProps> = ({ clinicId }) => {
  const { currentUser, userData } = useAuthContext();
  const [users, setUsers] = useState<any[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [experts, setExperts] = useState<Expert[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedUser, setSelectedUser] = useState<any | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>("all");

  const { isOpen, onOpen, onClose } = useDisclosure();
  const {
    isOpen: isRoleModalOpen,
    onOpen: onRoleModalOpen,
    onClose: onRoleModalClose,
  } = useDisclosure();
  const {
    isOpen: isDeleteModalOpen,
    onOpen: onDeleteModalOpen,
    onClose: onDeleteModalClose,
  } = useDisclosure();
  const [userPendingDelete, setUserPendingDelete] = useState<any | null>(
    null,
  );
  const [isDeletingUser, setIsDeletingUser] = useState(false);

  const [modalMode, setModalMode] = useState<"create" | "edit">("create");

  const [formData, setFormData] = useState({
    email: "",
    displayName: "",
    selectedRoles: [] as string[],
    linkedProfileId: "", // New field for doctor/expert selection
    // Only used when no existing doctor/expert is selected above - creates
    // a brand-new clinical profile alongside the login instead of leaving
    // the new user with a "Doctor"/"Expert" RBAC role but no entry in the
    // Doctors/Experts list (which is what every scheduling/billing screen
    // actually reads, not the RBAC role).
    phone: "",
    speciality: "",
    licenseNumber: "",
    practitionerType: "",
    defaultCommission: "",
    consultationCharge: "",
  });
  const [specialities, setSpecialities] = useState<
    Array<{ key: string; label: string }>
  >([]);

  useEffect(() => {
    loadData();
  }, [clinicId, userData]);

  useEffect(() => {
    if (!clinicId) return;
    specialityService
      .getActiveSpecialitiesForDropdown(clinicId)
      .then((data: Array<{ key: string; label: string }>) =>
        setSpecialities(data),
      )
      .catch((error) => console.error("Error loading specialities:", error));
  }, [clinicId]);

  const loadData = async () => {
    try {
      setLoading(true);
      // Prepare filtering options based on current user's role and branch
      const userFilterOptions: any = {};
      const roleFilterOptions: any = {};

      const [usersData, rolesData, doctorsData, expertsData] =
        await Promise.all([
          rbacService.getClinicUsersWithRoles(clinicId, userFilterOptions),
          rbacService.getClinicRoles(clinicId, roleFilterOptions),
          doctorService.getDoctorsByClinic(clinicId),
          expertService.getExpertsByClinic(clinicId),
        ]);

      setUsers(usersData);
      setRoles(rolesData);
      setDoctors(doctorsData.filter((doc) => doc.isActive));
      setExperts(expertsData.filter((exp) => exp.isActive));
    } catch (error) {
      console.error("Error loading data:", error);
      addToast({
        title: "Error",
        description: "Failed to load users and roles",
        color: "danger",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleCreateUser = () => {
    setModalMode("create");
    setSelectedUser(null);
    setFormData({
      email: "",
      displayName: "",
      selectedRoles: [],
      linkedProfileId: "",
      phone: "",
      speciality: "",
      licenseNumber: "",
      practitionerType: "",
      defaultCommission: "",
      consultationCharge: "",
    });
    onOpen();
  };

  const handleEditUser = (user: any) => {
    setModalMode("edit");
    setSelectedUser(user);
    setFormData({
      email: user.email,
      displayName: user.displayName,
      selectedRoles: user.roles.map((role: Role) => role.id),
      linkedProfileId: "",
      phone: "",
      speciality: "",
      licenseNumber: "",
      practitionerType: "",
      defaultCommission: "",
      consultationCharge: "",
    });
    onOpen();
  };

  const handleManageRoles = (user: any) => {
    setSelectedUser(user);
    setFormData((prev) => ({
      ...prev,
      selectedRoles: user.roles.map((role: Role) => role.id),
    }));
    onRoleModalOpen();
  };

  const handleDoctorSelection = (doctorId: string) => {
    const selectedDoctor = doctors.find((doc) => doc.id === doctorId);

    if (selectedDoctor) {
      setFormData((prev) => ({
        ...prev,
        linkedProfileId: doctorId,
        // Only update email if the selected doctor has an email, otherwise preserve existing email
        email: selectedDoctor.email ? selectedDoctor.email : prev.email,
        displayName: selectedDoctor.name,
      }));
    }
  };

  const handleExpertSelection = (expertId: string) => {
    const selectedExpert = experts.find((exp) => exp.id === expertId);

    if (selectedExpert) {
      setFormData((prev) => ({
        ...prev,
        linkedProfileId: expertId,
        email: selectedExpert.email ? selectedExpert.email : prev.email,
        displayName: selectedExpert.name,
      }));
    }
  };

  // Check if any of the selected roles are linked to doctors/experts
  const isRoleLinkedToDoctor = () => {
    return formData.selectedRoles.some((roleId) => {
      const role = roles.find((r) => r.id === roleId);

      return role?.linkedToDoctor || false;
    });
  };

  // Check if the linked role is an Expert role (with fallback for legacy roles)
  const isRoleLinkedToExpert = () => {
    return formData.selectedRoles.some((roleId) => {
      const role = roles.find((r) => r.id === roleId);

      return (
        role?.linkedToExpert ||
        (role?.linkedToDoctor && role?.name.toLowerCase().includes("expert")) ||
        false
      );
    });
  };

  const handleSubmit = async () => {
    if (!formData.email.trim() || !formData.displayName.trim()) {
      addToast({
        title: "Missing information",
        description: "Email and display name are required",
        color: "danger",
      });

      return;
    }

    try {
      setIsSubmitting(true);

      if (modalMode === "create") {
        // Validate that at least one RBAC role is selected
        if (formData.selectedRoles.length === 0) {
          addToast({
            title: "Roles required",
            description: "Please select at least one role for the user",
            color: "danger",
          });
          setIsSubmitting(false);

          return;
        }

        // Validate roles BEFORE creating user to avoid rollback scenarios
        try {
          const roleValidation = await rbacService.validateRoleIds(
            clinicId,
            formData.selectedRoles,
          );

          if (!roleValidation.valid) {
            const errorMessage =
              roleValidation.error || "One or more selected roles are invalid";

            console.error("Role validation failed before user creation:", {
              clinicId,
              selectedRoles: formData.selectedRoles,
              validationResult: roleValidation,
            });

            // Log validation failure
            try {
              const { auditLogService } = await import(
                "@/services/auditLogService"
              );

              await auditLogService.logEvent(
                "validation_failed",
                clinicId,
                {
                  operation: "user_creation",
                  validationType: "role_validation",
                  selectedRoles: formData.selectedRoles,
                  invalidRoleIds: roleValidation.invalidIds,
                  userEmail: formData.email,
                  userName: formData.displayName,
                },
                "failure",
                errorMessage,
                {
                  branchId: undefined,
                },
              );
            } catch (logError) {
              console.error("Failed to log validation failure:", logError);
            }

            addToast({
              title: "Role validation failed",
              description: errorMessage,
              color: "danger",
            });
            setIsSubmitting(false);

            return;
          }
        } catch (validationError) {
          const errorMessage =
            validationError instanceof Error
              ? validationError.message
              : "Failed to validate roles. Please try again.";

          console.error(
            "Error validating roles before user creation:",
            validationError,
            {
              clinicId,
              selectedRoles: formData.selectedRoles,
            },
          );

          // Log validation error
          try {
            const { auditLogService } = await import(
              "@/services/auditLogService"
            );

            await auditLogService.logEvent(
              "validation_failed",
              clinicId,
              {
                operation: "user_creation",
                validationType: "role_validation",
                selectedRoles: formData.selectedRoles,
                userEmail: formData.email,
                userName: formData.displayName,
              },
              "failure",
              errorMessage,
              {
                branchId: undefined,
              },
            );
          } catch (logError) {
            console.error("Failed to log validation error:", logError);
          }

          addToast({
            title: "Role validation error",
            description: errorMessage,
            color: "danger",
          });
          setIsSubmitting(false);

          return;
        }

        let baseRole: UserRole = "staff";
        if (isRoleLinkedToExpert()) baseRole = "expert";
        else if (isRoleLinkedToDoctor()) baseRole = "doctor";

        // A Doctor/Expert-linked role with no existing profile selected
        // above means this is a brand-new clinician — create their clinical
        // profile now (what the Doctors/Experts list, scheduling and
        // billing actually read) rather than leaving them with RBAC
        // dashboard access but invisible everywhere else. Mirrors the
        // create-then-login order and validation Staff Management uses for
        // the same reason: a login failure afterward still leaves a usable
        // profile behind.
        let effectiveLinkedProfileId = formData.linkedProfileId;

        if (
          (baseRole === "doctor" || baseRole === "expert") &&
          !formData.linkedProfileId
        ) {
          const missing = missingClinicalFields({
            phone: formData.phone,
            speciality: formData.speciality,
            licenseNumber: formData.licenseNumber,
            practitionerType: formData.practitionerType,
          });

          if (missing.length > 0) {
            addToast({
              title: "Missing clinical profile details",
              description:
                missing.length === 1 &&
                missing[0] === "speciality" &&
                specialities.length === 0
                  ? "No specialities are configured yet — add one in Settings > Doctor Speciality first."
                  : `Please fill in all required ${baseRole} fields (phone, speciality, license number, type).`,
              color: "danger",
            });
            setIsSubmitting(false);

            return;
          }

          const normalizedNewEmail = normalizeEmail(formData.email);
          const [existingDoctor, existingExpert] = await Promise.all([
            baseRole === "doctor"
              ? doctorService.getDoctorByEmail(normalizedNewEmail, clinicId)
              : Promise.resolve(null),
            baseRole === "expert"
              ? expertService.getExpertByEmail(normalizedNewEmail, clinicId)
              : Promise.resolve(null),
          ]);
          const collision = detectEmailCollision(
            false,
            !!existingDoctor || !!existingExpert,
          );

          if (collision) {
            addToast({
              title: "Email already in use",
              description: emailCollisionMessage(collision),
              color: "danger",
            });
            setIsSubmitting(false);

            return;
          }

          const branchIdForProfile =
            (userData && userData.branchId) || clinicId;

          try {
            if (baseRole === "doctor") {
              effectiveLinkedProfileId = await doctorService.createDoctor({
                name: formData.displayName,
                doctorType: formData.practitionerType as
                  | "regular"
                  | "visiting",
                defaultCommission: parseFloat(formData.defaultCommission) || 0,
                speciality: formData.speciality,
                phone: formData.phone,
                email: normalizedNewEmail,
                nmcNumber: formData.licenseNumber,
                consultationCharge:
                  parseFloat(formData.consultationCharge) || 0,
                clinicId,
                branchId: branchIdForProfile,
                createdBy: currentUser!.uid,
              });
            } else {
              effectiveLinkedProfileId = await expertService.createExpert({
                name: formData.displayName,
                expertType: formData.practitionerType as
                  | "regular"
                  | "visiting",
                defaultCommission: parseFloat(formData.defaultCommission) || 0,
                speciality: formData.speciality,
                phone: formData.phone,
                email: normalizedNewEmail,
                licenseNumber: formData.licenseNumber,
                clinicId,
                branchId: branchIdForProfile,
                createdBy: currentUser!.uid,
              });
            }
          } catch (profileError) {
            const errorMessage =
              profileError instanceof Error
                ? profileError.message
                : `Failed to create ${baseRole} profile`;

            addToast({
              title: "Profile creation failed",
              description: errorMessage,
              color: "danger",
            });
            setIsSubmitting(false);

            return;
          }
        }

        const newUserData: any = {
          displayName: formData.displayName,
          clinicId,
          role: baseRole,
          isActive: true,
        };

        // If current user is a branch admin, assign new user to the same branch
        if (userData && userData.branchId) {
          newUserData.branchId = userData.branchId;
        }

        let userId: string;

        try {
          // No password is collected from the admin — userService.createUser
          // generates and discards a random one internally, and the new
          // user sets their own via the emailed reset link. (The admin
          // session is preserved via createUser's own secondary-app
          // approach, not by re-entering a password here.)
          userId = await userService.createUser(
            formData.email,
            undefined,
            newUserData,
            undefined,
            "rbac-user-management",
          );
        } catch (userCreationError) {
          const errorMessage =
            userCreationError instanceof Error
              ? userCreationError.message
              : "Failed to create user account";

          console.error("Error creating user:", userCreationError, {
            email: formData.email,
            clinicId,
          });

          addToast({
            title: "User creation failed",
            description: errorMessage,
            color: "danger",
          });
          setIsSubmitting(false);

          return;
        }

        // Assign RBAC roles to the user (roles already validated above)
        try {
          await rbacService.assignRolesToUser(
            userId,
            formData.selectedRoles,
            clinicId,
          );
        } catch (roleAssignmentError) {
          // If role assignment fails after user creation, deactivate the user
          try {
            await userService.deactivateUser(userId);
            console.warn(
              "User created but role assignment failed. User has been deactivated:",
              {
                userId,
                email: formData.email,
              },
            );
          } catch (deactivateError) {
            console.error(
              "Failed to deactivate user after role assignment failure:",
              deactivateError,
            );
          }

          const errorMessage =
            roleAssignmentError instanceof Error
              ? roleAssignmentError.message
              : "Failed to assign roles to user";

          console.error("Error assigning roles to user:", roleAssignmentError, {
            userId,
            selectedRoles: formData.selectedRoles,
            clinicId,
          });
          addToast({
            title: "Role assignment failed",
            description: `User created but role assignment failed: ${errorMessage}. The user account has been deactivated. Please contact support.`,
            color: "danger",
          });
          setIsSubmitting(false);
          await loadData(); // Reload to show the deactivated user

          return;
        }

        // Sync doctor/expert profile email if linked to an EXISTING profile
        // (a freshly-created one above already has the right email set at
        // creation time, so re-syncing it here would be a harmless no-op -
        // skip it rather than do the extra write).
        if (formData.linkedProfileId && effectiveLinkedProfileId) {
          try {
            if (isRoleLinkedToExpert()) {
              await expertService.updateExpert(effectiveLinkedProfileId, {
                email: formData.email,
              });
            } else if (isRoleLinkedToDoctor()) {
              await doctorService.updateDoctor(effectiveLinkedProfileId, {
                email: formData.email,
              });
            }
          } catch (syncError) {
            console.error("Error syncing profile email:", syncError);
          }
        }

        addToast({
          title: "User created",
          description:
            "User created. They'll be emailed a link to set their own password.",
          color: "success",
        });
      } else {
        // Update existing user
        try {
          let baseRole: UserRole = "staff";
          if (isRoleLinkedToExpert()) baseRole = "expert";
          else if (isRoleLinkedToDoctor()) baseRole = "doctor";

          await userService.updateUser(selectedUser!.id, {
            displayName: formData.displayName,
            role: baseRole,
          });
        } catch (updateError) {
          const errorMessage =
            updateError instanceof Error
              ? updateError.message
              : "Failed to update user information";

          console.error("Error updating user:", updateError, {
            userId: selectedUser!.id,
          });

          addToast({
            title: "Update failed",
            description: errorMessage,
            color: "danger",
          });
          setIsSubmitting(false);

          return;
        }

        // Validate roles before assignment
        if (formData.selectedRoles.length > 0) {
          try {
            const roleValidation = await rbacService.validateRoleIds(
              clinicId,
              formData.selectedRoles,
            );

            if (!roleValidation.valid) {
              const errorMessage =
                roleValidation.error ||
                "One or more selected roles are invalid";

              console.error("Role validation failed during user update:", {
                userId: selectedUser!.id,
                selectedRoles: formData.selectedRoles,
                validationResult: roleValidation,
              });
              addToast({
                title: "Role validation failed",
                description: errorMessage,
                color: "danger",
              });
              setIsSubmitting(false);

              return;
            }
          } catch (validationError) {
            const errorMessage =
              validationError instanceof Error
                ? validationError.message
                : "Failed to validate roles";

            console.error(
              "Error validating roles during user update:",
              validationError,
            );
            addToast({
              title: "Role validation error",
              description: errorMessage,
              color: "danger",
            });
            setIsSubmitting(false);

            return;
          }
        }

        // Update RBAC role assignments
        try {
          await rbacService.assignRolesToUser(
            selectedUser!.id,
            formData.selectedRoles,
            clinicId,
          );
        } catch (roleAssignmentError) {
          const errorMessage =
            roleAssignmentError instanceof Error
              ? roleAssignmentError.message
              : "Failed to update role assignments";

          console.error(
            "Error updating role assignments:",
            roleAssignmentError,
            {
              userId: selectedUser!.id,
              selectedRoles: formData.selectedRoles,
              clinicId,
            },
          );

          addToast({
            title: "Role assignment failed",
            description: errorMessage,
            color: "danger",
          });
          setIsSubmitting(false);

          return;
        }

        // Sync doctor/expert profile email if linked
        if (formData.linkedProfileId) {
          try {
            if (isRoleLinkedToExpert()) {
              await expertService.updateExpert(formData.linkedProfileId, {
                email: selectedUser!.email,
              });
            } else if (isRoleLinkedToDoctor()) {
              await doctorService.updateDoctor(formData.linkedProfileId, {
                email: selectedUser!.email,
              });
            }
          } catch (syncError) {
            console.error("Error syncing profile email:", syncError);
          }
        }

        addToast({
          title: "User updated",
          description: "User updated successfully",
          color: "success",
        });
      }

      await loadData();
      onClose();
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "An unexpected error occurred";

      console.error("Error saving user:", error, {
        modalMode,
        email: formData.email,
        clinicId,
      });
      addToast({
        title: "Failed to save user",
        description: errorMessage,
        color: "danger",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateRoles = async () => {
    if (!selectedUser) return;

    try {
      setIsSubmitting(true);
      
      let baseRole: UserRole = "staff";
      if (isRoleLinkedToExpert()) baseRole = "expert";
      else if (isRoleLinkedToDoctor()) baseRole = "doctor";

      await Promise.all([
        rbacService.assignRolesToUser(
          selectedUser.id,
          formData.selectedRoles,
          clinicId,
        ),
        userService.updateUser(selectedUser.id, { role: baseRole })
      ]);
      addToast({
        title: "Roles updated",
        description: "User roles updated successfully",
        color: "success",
      });
      await loadData();
      onRoleModalClose();
    } catch (error) {
      console.error("Error updating roles:", error);
      addToast({
        title: "Failed to update roles",
        description: "Failed to update user roles",
        color: "danger",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleUserStatus = async (user: any) => {
    try {
      await userService.setUserActive(user.id, !user.isActive);
      addToast({
        title: "User status updated",
        description: `User ${user.isActive ? "deactivated" : "activated"} successfully`,
        color: "success",
      });
      await loadData();
    } catch (error) {
      console.error("Error toggling user status:", error);
      addToast({
        title: "Failed to update status",
        description: "Failed to update user status",
        color: "danger",
      });
    }
  };

  const handleRequestDeleteUser = (user: any) => {
    setUserPendingDelete(user);
    onDeleteModalOpen();
  };

  const handleConfirmDeleteUser = async () => {
    if (!userPendingDelete) return;
    setIsDeletingUser(true);
    try {
      await userService.deleteUserAccount(userPendingDelete.id);
      addToast({
        title: "User deleted",
        description: `${userPendingDelete.displayName || userPendingDelete.email} has been permanently removed.`,
        color: "success",
      });
      onDeleteModalClose();
      setUserPendingDelete(null);
      await loadData();
    } catch (error) {
      console.error("Error deleting user:", error);
      addToast({
        title: "Failed to delete user",
        description:
          error instanceof Error ? error.message : "Failed to delete user",
        color: "danger",
      });
    } finally {
      setIsDeletingUser(false);
    }
  };

  const getUserRoleChips = (userRoles: Role[]) => {
    return (
      <div className="flex flex-wrap gap-1">
        {userRoles.slice(0, 2).map((role) => (
          <Chip key={role.id} color="primary" size="sm" variant="flat">
            {role.name}
          </Chip>
        ))}
        {userRoles.length > 2 && (
          <Chip color="default" size="sm" variant="flat">
            +{userRoles.length - 2} more
          </Chip>
        )}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center py-8">
        <Spinner size="lg" />
      </div>
    );
  }

  const filteredUsers = users.filter((user) => {
    // Search filter
    const searchLower = searchQuery.toLowerCase();
    const matchesSearch =
      user.displayName?.toLowerCase().includes(searchLower) ||
      user.email?.toLowerCase().includes(searchLower);

    // Role filter
    const matchesRole =
      roleFilter === "all" || user.roles.some((r: any) => r.id === roleFilter);

    return matchesSearch && matchesRole;
  });

  return (
    <div className="space-y-6">
      <Card className="shadow-none border border-divider">
        <CardHeader className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h3 className="text-xl font-semibold">User Management</h3>
            <p className="text-sm text-gray-600">
              Create and manage clinic staff with role-based permissions
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
            <Input
              className="w-full sm:w-64"
              placeholder="Search users..."
              startContent={<SearchIcon className="text-gray-400" size={16} />}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <Select
              className="w-full sm:w-48"
              placeholder="Filter by role"
              selectedKeys={[roleFilter]}
              onSelectionChange={(keys) =>
                setRoleFilter(Array.from(keys)[0] as string)
              }
            >
              <SelectItem key="all" value="all">
                All Roles
              </SelectItem>
              {roles.map((role) => (
                <SelectItem key={role.id} value={role.id}>
                  {role.name}
                </SelectItem>
              ))}
            </Select>
            <Button
              color="primary"
              startContent={<PlusIcon size={16} />}
              onPress={handleCreateUser}
            >
              Create User
            </Button>
          </div>
        </CardHeader>
        <CardBody>
          <Table aria-label="Users table">
            <TableHeader>
              <TableRow>
                <TableColumn>USER</TableColumn>
                <TableColumn>EMAIL</TableColumn>
                <TableColumn>ROLES</TableColumn>
                <TableColumn>STATUS</TableColumn>
                <TableColumn style={{ width: 80 }}>ACTIONS</TableColumn>
              </TableRow>
            </TableHeader>
            <TableBody emptyContent="No users found matching your filters.">
              {filteredUsers.map((user) => (
                <TableRow key={user.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Avatar
                        name={user.displayName}
                        size="sm"
                        src={user.photoURL}
                      />
                      <div>
                        <p className="font-medium">{user.displayName}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <p className="text-sm">{user.email}</p>
                  </TableCell>
                  <TableCell>
                    {user.roles.length > 0 ? (
                      <div className="flex items-center gap-2">
                        {getUserRoleChips(user.roles)}
                      </div>
                    ) : (
                      <Chip color="warning" size="sm" variant="flat">
                        No roles assigned
                      </Chip>
                    )}
                  </TableCell>
                  <TableCell>
                    <Chip
                      color={user.isActive ? "success" : "danger"}
                      size="sm"
                      variant="flat"
                    >
                      {user.isActive ? "Active" : "Inactive"}
                    </Chip>
                  </TableCell>
                  <TableCell>
                    <Dropdown>
                      <DropdownTrigger>
                        <Button isIconOnly size="sm" variant="light">
                          <MoreVerticalIcon size={16} />
                        </Button>
                      </DropdownTrigger>
                      <DropdownMenu>
                        <DropdownItem
                          key="edit"
                          startContent={<EditIcon size={14} />}
                          onPress={() => handleEditUser(user)}
                        >
                          Edit User
                        </DropdownItem>
                        <DropdownItem
                          key="roles"
                          startContent={<ShieldIcon size={14} />}
                          onPress={() => handleManageRoles(user)}
                        >
                          Manage Roles
                        </DropdownItem>
                        <DropdownItem
                          key="toggle"
                          startContent={<UserIcon size={14} />}
                          onPress={() => handleToggleUserStatus(user)}
                        >
                          {user.isActive ? "Deactivate" : "Activate"}
                        </DropdownItem>
                        {user.id !== currentUser?.uid && (
                          <DropdownItem
                            key="delete"
                            className="text-danger"
                            color="danger"
                            startContent={<Trash2Icon size={14} />}
                            onPress={() => handleRequestDeleteUser(user)}
                          >
                            Delete User
                          </DropdownItem>
                        )}
                      </DropdownMenu>
                    </Dropdown>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardBody>
      </Card>

      {/* Create/Edit User Modal */}
      <Modal
        isOpen={isOpen}
        scrollBehavior="inside"
        size="lg"
        onClose={onClose}
      >
        <ModalContent>
          <ModalHeader>
            {modalMode === "create" ? "Create New User" : "Edit User"}
          </ModalHeader>
          <ModalBody className="space-y-4">
            <div>
              <h4 className="text-lg font-medium mb-2">
                Role Assignments (Required)
              </h4>
              <div className="bg-green-50 p-3 rounded-lg border border-green-200 mb-4">
                <p className="text-sm text-green-800">
                  <strong>User Permissions:</strong> Select roles that control
                  which pages and features this user can access. You can assign
                  multiple roles for combined permissions. At least one role is
                  required.
                </p>
              </div>

              <CheckboxGroup
                className="space-y-2"
                value={formData.selectedRoles}
                onValueChange={(values) => {
                  setFormData((prev) => ({
                    ...prev,
                    selectedRoles: values,
                    linkedProfileId: "", // Reset profile selection when roles change
                  }));
                }}
              >
                {roles.map((role) => (
                  <Checkbox
                    key={role.id}
                    className="max-w-none"
                    value={role.id}
                  >
                    <div className="flex flex-col">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{role.name}</span>
                        {(role.linkedToDoctor || role.linkedToExpert) && (
                          <Chip color="secondary" size="sm" variant="flat">
                            {role.linkedToExpert ||
                            (role.linkedToDoctor &&
                              role.name.toLowerCase().includes("expert"))
                              ? "Expert Linked"
                              : "Doctor Linked"}
                          </Chip>
                        )}
                      </div>
                      <span className="text-xs text-gray-500">
                        {role.description}
                      </span>
                    </div>
                  </Checkbox>
                ))}
              </CheckboxGroup>
            </div>

            {/* Doctor/Expert Selection for roles linked to doctors/experts */}
            {modalMode === "create" &&
              (isRoleLinkedToDoctor() || isRoleLinkedToExpert()) && (
                <div>
                  {isRoleLinkedToExpert() ? (
                    <Select
                      description="Selecting an expert will automatically fill email and display name"
                      label="Select Expert (Auto-fill Details)"
                      placeholder="Choose an expert to auto-fill user details"
                      selectedKeys={
                        formData.linkedProfileId
                          ? [formData.linkedProfileId]
                          : []
                      }
                      onSelectionChange={(keys) => {
                        const expertId = Array.from(keys)[0] as string;

                        handleExpertSelection(expertId);
                      }}
                    >
                      {experts.map((expert) => (
                        <SelectItem key={expert.id}>
                          {expert.name} ({expert.speciality})
                        </SelectItem>
                      ))}
                    </Select>
                  ) : (
                    <Select
                      description="Selecting a doctor will automatically fill email and display name"
                      label="Select Doctor (Auto-fill Details)"
                      placeholder="Choose a doctor to auto-fill user details"
                      selectedKeys={
                        formData.linkedProfileId
                          ? [formData.linkedProfileId]
                          : []
                      }
                      onSelectionChange={(keys) => {
                        const doctorId = Array.from(keys)[0] as string;

                        handleDoctorSelection(doctorId);
                      }}
                    >
                      {doctors.map((doctor) => (
                        <SelectItem key={doctor.id}>
                          {doctor.name} ({doctor.speciality})
                        </SelectItem>
                      ))}
                    </Select>
                  )}
                </div>
              )}

            {/* Create a brand-new clinical profile when no existing
                doctor/expert was selected above - without this, the person
                gets a "Doctor"/"Expert" RBAC role and dashboard access but
                never appears in the Doctors/Experts list, since scheduling
                and billing read that collection, not RBAC roles. */}
            {modalMode === "create" &&
              (isRoleLinkedToDoctor() || isRoleLinkedToExpert()) &&
              !formData.linkedProfileId && (
                <div className="space-y-4">
                  <div className="bg-purple-50 p-3 rounded-lg border border-purple-200">
                    <p className="text-sm text-purple-800">
                      No existing {isRoleLinkedToExpert() ? "expert" : "doctor"}{" "}
                      selected above — fill these in to create a new{" "}
                      {isRoleLinkedToExpert() ? "expert" : "doctor"} profile
                      along with the login, so they also appear in the{" "}
                      {isRoleLinkedToExpert() ? "Experts" : "Doctors"} list.
                    </p>
                  </div>

                  <Input
                    isRequired
                    label="Phone"
                    placeholder="Enter phone number"
                    value={formData.phone}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        phone: e.target.value,
                      }))
                    }
                  />

                  <Select
                    isRequired
                    isDisabled={specialities.length === 0}
                    label="Speciality"
                    placeholder={
                      specialities.length === 0
                        ? "No specialities configured yet"
                        : "Select speciality"
                    }
                    selectedKeys={
                      formData.speciality ? [formData.speciality] : []
                    }
                    onSelectionChange={(keys) => {
                      const speciality = Array.from(keys)[0] as string;

                      setFormData((prev) => ({ ...prev, speciality }));
                    }}
                  >
                    {specialities.map((s) => (
                      <SelectItem key={s.key}>{s.label}</SelectItem>
                    ))}
                  </Select>

                  <Input
                    isRequired
                    label={
                      isRoleLinkedToExpert()
                        ? "License Number"
                        : "NMC Number (License)"
                    }
                    placeholder="Enter license #"
                    value={formData.licenseNumber}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        licenseNumber: e.target.value,
                      }))
                    }
                  />

                  <Select
                    isRequired
                    label={`${isRoleLinkedToExpert() ? "Expert" : "Doctor"} Type`}
                    placeholder="Select type"
                    selectedKeys={
                      formData.practitionerType
                        ? [formData.practitionerType]
                        : []
                    }
                    onSelectionChange={(keys) => {
                      const practitionerType = Array.from(keys)[0] as string;

                      setFormData((prev) => ({ ...prev, practitionerType }));
                    }}
                  >
                    <SelectItem key="regular">Regular</SelectItem>
                    <SelectItem key="visiting">Visiting</SelectItem>
                  </Select>

                  <Input
                    label="Default Commission (%)"
                    max="100"
                    min="0"
                    placeholder="Enter %"
                    step="0.01"
                    type="number"
                    value={formData.defaultCommission}
                    onChange={(e) =>
                      setFormData((prev) => ({
                        ...prev,
                        defaultCommission: e.target.value,
                      }))
                    }
                  />

                  {!isRoleLinkedToExpert() && (
                    <Input
                      label="Consultation Charge (NPR)"
                      min="0"
                      placeholder="Enter charge amount (e.g. 500)"
                      type="number"
                      value={formData.consultationCharge}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          consultationCharge: e.target.value,
                        }))
                      }
                    />
                  )}
                </div>
              )}

            <Divider />

            <Input
              isRequired
              isDisabled={modalMode === "edit"}
              label="Email"
              placeholder="Enter user email"
              type="email"
              value={formData.email}
              onChange={(e) =>
                setFormData((prev) => ({ ...prev, email: e.target.value }))
              }
            />

            <Input
              isRequired
              label="Display Name"
              placeholder="Enter display name"
              value={formData.displayName}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  displayName: e.target.value,
                }))
              }
            />

            {modalMode === "create" && (
              <p className="text-sm text-default-500">
                No password is set here — they'll receive an email to set
                their own.
              </p>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onClose}>
              Cancel
            </Button>
            <Button
              color="primary"
              isLoading={isSubmitting}
              onPress={handleSubmit}
            >
              {modalMode === "create" ? "Create User" : "Update User"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Manage Roles Modal */}
      <Modal isOpen={isRoleModalOpen} size="lg" onClose={onRoleModalClose}>
        <ModalContent>
          <ModalHeader>
            Manage Roles for {selectedUser?.displayName}
          </ModalHeader>
          <ModalBody className="space-y-4">
            <div>
              <div className="bg-amber-50 p-3 rounded-lg border border-amber-200 mb-4">
                <p className="text-sm text-amber-800">
                  <strong>Role Assignments:</strong> Select roles that control
                  which pages and features this user can access. Multiple roles
                  can be assigned for combined permissions.
                </p>
              </div>

              <CheckboxGroup
                className="space-y-2"
                value={formData.selectedRoles}
                onValueChange={(values) =>
                  setFormData((prev) => ({
                    ...prev,
                    selectedRoles: values,
                  }))
                }
              >
                {roles.map((role) => (
                  <Checkbox
                    key={role.id}
                    className="max-w-none"
                    value={role.id}
                  >
                    <div className="flex flex-col">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{role.name}</span>
                        {(role.linkedToDoctor || role.linkedToExpert) && (
                          <Chip color="secondary" size="sm" variant="flat">
                            {role.linkedToExpert ||
                            (role.linkedToDoctor &&
                              role.name.toLowerCase().includes("expert"))
                              ? "Expert Linked"
                              : "Doctor Linked"}
                          </Chip>
                        )}
                      </div>
                      <span className="text-xs text-gray-500">
                        {role.description}
                      </span>
                    </div>
                  </Checkbox>
                ))}
              </CheckboxGroup>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onRoleModalClose}>
              Cancel
            </Button>
            <Button
              color="primary"
              isLoading={isSubmitting}
              onPress={handleUpdateRoles}
            >
              Update Roles
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Delete User Confirmation Modal */}
      <Modal isOpen={isDeleteModalOpen} size="md" onClose={onDeleteModalClose}>
        <ModalContent>
          <ModalHeader>Delete User</ModalHeader>
          <ModalBody>
            <div className="bg-danger-50 p-3 rounded-lg border border-danger-200">
              <p className="text-sm text-danger-800">
                This permanently deletes{" "}
                <strong>
                  {userPendingDelete?.displayName || userPendingDelete?.email}
                </strong>
                's login — their account, email, and role assignments. This
                cannot be undone; they would need to be created again from
                scratch to regain access.
              </p>
            </div>
            <p className="text-sm text-default-500 mt-3">
              This does not delete their clinical profile (if they're a
              doctor or expert) — appointment, billing, and commission
              history tied to that profile is kept.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={onDeleteModalClose}>
              Cancel
            </Button>
            <Button
              color="danger"
              isLoading={isDeletingUser}
              onPress={handleConfirmDeleteUser}
            >
              Delete Permanently
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
};

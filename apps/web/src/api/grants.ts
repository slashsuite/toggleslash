/**
 * What the signed-in person may do, per project: the role the server granted (OIDC mode), or admin on every
 * project (the operator password). The root route reads it once per navigation (`currentAccess`) and pages
 * read it from the root context, to show only the controls the role allows. The server still decides every
 * call: this only hides what it would refuse.
 */
import { useRouteContext } from "@tanstack/react-router";

export type Role = "viewer" | "editor" | "admin";

export interface Access {
  /** The signed-in email (OIDC mode); `null` with the operator password. */
  email: string | null;
  /** Each project's role; `"all"` is admin on every project (the operator password). */
  grants: Record<string, Role> | "all";
  /** The grants could not be read: viewer on every project, and the shell says so. */
  degraded: boolean;
}

/** The operator password: one person, admin on every project. */
export const PASSWORD_ACCESS: Access = { email: null, grants: "all", degraded: false };

/** A failed read of the grants: read-only everywhere until the next navigation reads them again. */
export function degradedAccess(email: string | null): Access {
  return { email, grants: {}, degraded: true };
}

/** The role on one project. No access read, a failed read or no grant is viewer: the least that can do harm. */
export function roleOn(
  access: Access | null | undefined,
  project: string | null | undefined,
): Role {
  if (access == null || access.degraded) return "viewer";
  if (access.grants === "all") return "admin";
  return (project == null ? undefined : access.grants[project]) ?? "viewer";
}

/** An editor and an admin change flags, targeting and segments. */
export function canEdit(role: Role): boolean {
  return role !== "viewer";
}

/** Only an admin manages environments and SDK keys. */
export function canAdmin(role: Role): boolean {
  return role === "admin";
}

/** The projects the person is admin on, for a loader that must not make an admin-only call otherwise; `null` is every project. */
export function adminProjects(access: Access | null | undefined): string[] | null {
  if (access == null || access.degraded) return [];
  if (access.grants === "all") return null;
  return Object.entries(access.grants)
    .filter(([, role]) => role === "admin")
    .map(([project]) => project);
}

function isAccess(value: unknown): value is Access {
  return typeof value === "object" && value !== null && "grants" in value && "degraded" in value;
}

/** The access the root route read, from any route's component. */
export function useAccess(): Access | null {
  const context: unknown = useRouteContext({ strict: false });
  const access: unknown =
    typeof context === "object" && context !== null ? Reflect.get(context, "access") : null;
  return isAccess(access) ? access : null;
}

/** The role on `project` for the page's component. */
export function useRole(project: string | null | undefined): Role {
  return roleOn(useAccess(), project);
}

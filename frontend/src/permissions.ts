import type { Facility, ReportChannel, Role, User } from "./model";

export type Permission =
  | "analytics:view"
  | "portal:submit"
  | "portal:monitor"
  | "accounts:manage"
  | "investigations:read"
  | "investigations:write"
  | "planning:simulate"
  | "planning:allocate"
  | "bridge:plan_manage"
  | "bridge:receive"
  | "bridge:progress"
  | "replay:run";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  state_admin: [
    "analytics:view",
    "portal:monitor",
    "accounts:manage",
    "investigations:read",
    "investigations:write",
    "planning:simulate",
    "planning:allocate",
    "bridge:plan_manage",
    "bridge:progress",
    "replay:run",
  ],
  district_officer: [
    "analytics:view",
    "portal:monitor",
    "investigations:read",
    "investigations:write",
    "planning:simulate",
    "bridge:receive",
    "bridge:progress",
  ],
  analyst: ["analytics:view", "bridge:progress"],
  hospital_reporter: ["portal:submit"],
  laboratory_reporter: ["portal:submit"],
};

export const REPORTER_ROLES: readonly Role[] = [
  "hospital_reporter",
  "laboratory_reporter",
];

export function isReporterRole(role: Role): boolean {
  return REPORTER_ROLES.includes(role);
}

export function hasPermission(
  user: Pick<User, "role"> | null | undefined,
  permission: Permission,
): boolean {
  if (!user) return false;
  return ROLE_PERMISSIONS[user.role]?.includes(permission) ?? false;
}

export function homeRouteForRole(role: Role): string {
  return isReporterRole(role) ? "/portal" : "/";
}

export function channelsForRoleAndFacility(
  role: Role,
  facility: Pick<Facility, "capabilities">,
): ReportChannel[] {
  const caps = facility.capabilities ?? [];
  if (role === "laboratory_reporter") {
    return caps.includes("lab") ? ["lab"] : [];
  }
  if (role === "hospital_reporter") {
    if (!caps.includes("hospital")) return [];
    return (["hospital", "resources", "lab"] as const).filter((c) =>
      caps.includes(c),
    );
  }
  return [];
}

export function canAccessRoute(
  user: Pick<User, "role"> | null | undefined,
  pathname: string,
): boolean {
  if (!user) return false;
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/settings" || clean === "/help") return true;
  if (clean === "/portal" || clean.startsWith("/portal/")) {
    return hasPermission(user, "portal:submit");
  }
  if (clean === "/monitoring") {
    return hasPermission(user, "portal:monitor");
  }
  if (clean === "/accounts") {
    return hasPermission(user, "accounts:manage");
  }
  if (clean === "/shield") {
    return hasPermission(user, "planning:simulate");
  }
  if (clean === "/bridge") {
    return hasPermission(user, "investigations:read");
  }
  if (
    clean === "/" ||
    ["/pulse", "/echo", "/nexus", "/horizon", "/prism", "/data-trust", "/notifications"].includes(
      clean,
    ) ||
    clean.startsWith("/facilities/")
  ) {
    return hasPermission(user, "analytics:view");
  }
  return true;
}

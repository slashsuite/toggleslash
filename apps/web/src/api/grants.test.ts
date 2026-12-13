import { describe, expect, test } from "vitest";
import { adminProjects, degradedAccess, PASSWORD_ACCESS, roleOn, type Access } from "./grants";

const ada: Access = {
  email: "ada@example.test",
  grants: { shop: "editor", docs: "admin" },
  degraded: false,
};

describe("roleOn", () => {
  test("the operator password is admin everywhere", () => {
    expect(roleOn(PASSWORD_ACCESS, "anything")).toBe("admin");
  });

  test("a grant is the role on its project, and a project with none is viewer", () => {
    expect(roleOn(ada, "shop")).toBe("editor");
    expect(roleOn(ada, "docs")).toBe("admin");
    expect(roleOn(ada, "other")).toBe("viewer");
    expect(roleOn(ada, null)).toBe("viewer");
  });

  test("no access read and a failed read are viewer", () => {
    expect(roleOn(null, "shop")).toBe("viewer");
    expect(roleOn({ ...degradedAccess(null), grants: "all" }, "shop")).toBe("viewer");
  });
});

describe("adminProjects", () => {
  test("is every project for the password, the admin grants for a user, and none after a failed read", () => {
    expect(adminProjects(PASSWORD_ACCESS)).toBeNull();
    expect(adminProjects(ada)).toEqual(["docs"]);
    expect(adminProjects(degradedAccess("ada@example.test"))).toEqual([]);
    expect(adminProjects(null)).toEqual([]);
  });
});

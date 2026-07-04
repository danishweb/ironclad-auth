import { count, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { DbClient } from "./auth/resolve-user.js";
import {
	apps,
	appsOrgs,
	memberships,
	orgs,
	privileges,
	rolePrivileges,
	roles,
	users,
} from "./db/schema.js";

type Env = {
	Variables: {
		db: DbClient;
		userId: string;
		idpSub: string;
		email?: string;
	};
};

export const adminRouter = new Hono<Env>();

import { evaluateAuthorization } from "./authorization/evaluate-authorization.js";

const requirePrivilege = (privilege: string) => async (c: any, next: any) => {
	const allowed = await evaluateAuthorization(c.get("db"), {
		principalUserId: c.get("userId"),
		app: "ironclad-admin",
		org: "system",
		privilege,
	});
	
	// Temporarily fallback to manage:platform to avoid locking out existing admins who haven't run the migration or received the new roles yet
	const legacyAllowed = !allowed ? await evaluateAuthorization(c.get("db"), {
		principalUserId: c.get("userId"),
		app: "ironclad-admin",
		org: "system",
		privilege: "manage:platform",
	}) : false;

	if (!allowed && !legacyAllowed) {
		return c.json(
			{ error: `Forbidden: Requires ${privilege} privilege` },
			403,
		);
	}
	await next();
};

adminRouter.get("/stats", requirePrivilege("app:access"), async (c) => {
	const db = c.get("db");
	const [totalApps] = await db.select({ count: count() }).from(apps);
	const [totalOrgs] = await db.select({ count: count() }).from(orgs);
	const [totalUsers] = await db.select({ count: count() }).from(users);
	const [activeMemberships] = await db
		.select({ count: count() })
		.from(memberships)
		.where(eq(memberships.status, "active"));

	return c.json({
		totalApps: totalApps.count,
		totalOrgs: totalOrgs.count,
		totalUsers: totalUsers.count,
		activeMemberships: activeMemberships.count,
	});
});

// Users
adminRouter.get("/users", requirePrivilege("read:users"), async (c) => {
	const usersList = await c.get("db").select().from(users).limit(100);
	return c.json(usersList);
});
adminRouter.post("/users", requirePrivilege("write:users"), async (c) => {
	const body = await c.req.json();
	const [newUser] = await c
		.get("db")
		.insert(users)
		.values({
			email: body.email,
			displayName: body.displayName,
			status: body.status || "active",
		})
		.returning();
	return c.json(newUser);
});

// Apps
adminRouter.get("/apps", requirePrivilege("app:access"), async (c) =>
	c.json(await c.get("db").select().from(apps)),
);
adminRouter.post("/apps", requirePrivilege("app:access"), async (c) => {
	const body = await c.req.json();
	const db = c.get("db");
	
	const [newApp] = await db.insert(apps).values(body).returning();
	
	// Create default privileges and roles
	const standardPrivs = [
		{ code: "read:users", name: "Read Users" },
		{ code: "write:users", name: "Write Users" },
		{ code: "read:roles", name: "Read Roles" },
		{ code: "write:roles", name: "Write Roles" },
		{ code: "read:privileges", name: "Read Privileges" },
		{ code: "write:privileges", name: "Write Privileges" },
		{ code: "read:memberships", name: "Read Memberships" },
		{ code: "write:memberships", name: "Write Memberships" },
		{ code: "read:orgs", name: "Read Orgs" },
		{ code: "write:orgs", name: "Write Orgs" },
		{ code: "app:access", name: "App Access" },
	];
	
	const privsToInsert = standardPrivs.map(p => ({ appId: newApp.id, code: p.code, name: p.name }));
	const insertedPrivs = await db.insert(privileges).values(privsToInsert).returning();
	
	const [adminRole] = await db.insert(roles).values({ appId: newApp.id, code: "admin", name: "Admin" }).returning();
	const [standardRole] = await db.insert(roles).values({ appId: newApp.id, code: "standard_user", name: "Standard User" }).returning();
	
	const rolePrivsToInsert = insertedPrivs.map(p => ({ roleId: adminRole.id, privilegeId: p.id }));
	const appAccessPriv = insertedPrivs.find(p => p.code === "app:access");
	if (appAccessPriv) {
		rolePrivsToInsert.push({ roleId: standardRole.id, privilegeId: appAccessPriv.id });
	}
	
	await db.insert(rolePrivileges).values(rolePrivsToInsert);
	
	return c.json(newApp);
});
adminRouter.put("/apps/:id", requirePrivilege("app:access"), async (c) => {
	const body = await c.req.json();
	const [updatedApp] = await c
		.get("db")
		.update(apps)
		.set(body)
		.where(eq(apps.id, c.req.param("id")))
		.returning();
	return c.json(updatedApp);
});

// Orgs
adminRouter.get("/orgs", requirePrivilege("read:orgs"), async (c) =>
	c.json(await c.get("db").select().from(orgs)),
);
adminRouter.post("/orgs", requirePrivilege("write:orgs"), async (c) => {
	const body = await c.req.json();
	const [newOrg] = await c
		.get("db")
		.insert(orgs)
		.values({
			code: body.code,
			name: body.name,
			parentId: body.parentId || null,
		})
		.returning();
	return c.json(newOrg);
});
adminRouter.put("/orgs/:id", requirePrivilege("write:orgs"), async (c) => {
	const body = await c.req.json();
	const [updatedOrg] = await c
		.get("db")
		.update(orgs)
		.set(body)
		.where(eq(orgs.id, c.req.param("id")))
		.returning();
	return c.json(updatedOrg);
});

// AppOrgs
adminRouter.get("/app-orgs", requirePrivilege("read:orgs"), async (c) =>
	c.json(await c.get("db").select().from(appsOrgs)),
);
adminRouter.post("/app-orgs", requirePrivilege("write:orgs"), async (c) => {
	const body = await c.req.json();
	const [newAo] = await c.get("db").insert(appsOrgs).values(body).returning();
	return c.json(newAo);
});
adminRouter.delete("/app-orgs/:id", requirePrivilege("write:orgs"), async (c) => {
	await c
		.get("db")
		.delete(appsOrgs)
		.where(eq(appsOrgs.id, c.req.param("id")));
	return c.json({ success: true });
});

// Roles
adminRouter.get("/roles", requirePrivilege("read:roles"), async (c) =>
	c.json(await c.get("db").select().from(roles)),
);
adminRouter.post("/roles", requirePrivilege("write:roles"), async (c) => {
	const body = await c.req.json();
	const [newRole] = await c.get("db").insert(roles).values(body).returning();
	return c.json(newRole);
});
adminRouter.put("/roles/:id", requirePrivilege("write:roles"), async (c) => {
	const body = await c.req.json();
	const [updatedRole] = await c
		.get("db")
		.update(roles)
		.set(body)
		.where(eq(roles.id, c.req.param("id")))
		.returning();
	return c.json(updatedRole);
});
adminRouter.delete("/roles/:id", requirePrivilege("write:roles"), async (c) => {
	await c
		.get("db")
		.delete(roles)
		.where(eq(roles.id, c.req.param("id")));
	return c.json({ success: true });
});

// Privileges
adminRouter.get("/privileges", requirePrivilege("read:privileges"), async (c) =>
	c.json(await c.get("db").select().from(privileges)),
);
adminRouter.post("/privileges", requirePrivilege("write:privileges"), async (c) => {
	const body = await c.req.json();
	const [newPriv] = await c
		.get("db")
		.insert(privileges)
		.values(body)
		.returning();
	return c.json(newPriv);
});
adminRouter.delete("/privileges/:id", requirePrivilege("write:privileges"), async (c) => {
	await c
		.get("db")
		.delete(privileges)
		.where(eq(privileges.id, c.req.param("id")));
	return c.json({ success: true });
});

// Memberships
adminRouter.get("/memberships", requirePrivilege("read:memberships"), async (c) =>
	c.json(await c.get("db").select().from(memberships).limit(100)),
);
adminRouter.post("/memberships", requirePrivilege("write:memberships"), async (c) => {
	const body = await c.req.json();
	const [newMem] = await c
		.get("db")
		.insert(memberships)
		.values({
			userId: body.userId,
			appOrgId: body.appOrgId,
			roleId: body.roleId,
		})
		.returning();
	return c.json(newMem);
});
adminRouter.put("/memberships/:id", requirePrivilege("write:memberships"), async (c) => {
	const body = await c.req.json();
	const [updatedMem] = await c
		.get("db")
		.update(memberships)
		.set(body)
		.where(eq(memberships.id, c.req.param("id")))
		.returning();
	return c.json(updatedMem);
});
adminRouter.delete("/memberships/:id", requirePrivilege("write:memberships"), async (c) => {
	await c
		.get("db")
		.delete(memberships)
		.where(eq(memberships.id, c.req.param("id")));
	return c.json({ success: true });
});

// Role Privileges
adminRouter.get("/role-privileges", requirePrivilege("read:roles"), async (c) => {
	return c.json(await c.get("db").select().from(rolePrivileges));
});
adminRouter.post("/role-privileges", requirePrivilege("write:roles"), async (c) => {
	const body = await c.req.json();
	await c.get("db").insert(rolePrivileges).values(body).onConflictDoNothing();
	return c.json({ success: true });
});
adminRouter.delete("/role-privileges/:roleId/:privilegeId", requirePrivilege("write:roles"), async (c) => {
	// Note: Drizzle needs 'and' for multiple conditions, but for simplicity let's just delete by roleId and privilegeId
	const { and } = await import("drizzle-orm");
	await c
		.get("db")
		.delete(rolePrivileges)
		.where(
			and(
				eq(rolePrivileges.roleId, c.req.param("roleId")),
				eq(rolePrivileges.privilegeId, c.req.param("privilegeId")),
			),
		);
	return c.json({ success: true });
});

// Provider Links
adminRouter.get("/provider-links", requirePrivilege("read:users"), async (c) => {
	// Need to import providerLinks from schema
	const { providerLinks } = await import("./db/schema.js");
	return c.json(await c.get("db").select().from(providerLinks));
});

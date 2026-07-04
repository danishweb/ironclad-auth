import { db } from "../src/db/client.js";
import { apps, roles, privileges, rolePrivileges } from "../src/db/schema.js";
import { and, eq } from "drizzle-orm";

async function run() {
  console.log("Starting migration for default roles and privileges...");
  const allApps = await db.select().from(apps);
  
  for (const app of allApps) {
    console.log(`Processing app: ${app.name} (${app.code})`);
    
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
    
    // Create privileges
    const privIdMap = new Map<string, string>();
    for (const p of standardPrivs) {
      const existing = await db.select().from(privileges).where(and(eq(privileges.appId, app.id), eq(privileges.code, p.code))).limit(1);
      let privId;
      if (existing.length === 0) {
        const [inserted] = await db.insert(privileges).values({ appId: app.id, code: p.code, name: p.name }).returning();
        privId = inserted.id;
      } else {
        privId = existing[0].id;
      }
      privIdMap.set(p.code, privId);
    }
    
    // Create Admin role
    let adminRoleId;
    const existingAdmin = await db.select().from(roles).where(and(eq(roles.appId, app.id), eq(roles.code, "admin"))).limit(1);
    if (existingAdmin.length === 0) {
      const [insertedAdmin] = await db.insert(roles).values({ appId: app.id, code: "admin", name: "Admin" }).returning();
      adminRoleId = insertedAdmin.id;
    } else {
      adminRoleId = existingAdmin[0].id;
    }
    
    // Create Standard User role
    let standardRoleId;
    const existingStandard = await db.select().from(roles).where(and(eq(roles.appId, app.id), eq(roles.code, "standard_user"))).limit(1);
    if (existingStandard.length === 0) {
      const [insertedStandard] = await db.insert(roles).values({ appId: app.id, code: "standard_user", name: "Standard User" }).returning();
      standardRoleId = insertedStandard.id;
    } else {
      standardRoleId = existingStandard[0].id;
    }
    
    // Bind Admin to all privs
    for (const p of standardPrivs) {
      await db.insert(rolePrivileges).values({ roleId: adminRoleId, privilegeId: privIdMap.get(p.code)! }).onConflictDoNothing();
    }
    
    // Bind Standard User to app:access
    await db.insert(rolePrivileges).values({ roleId: standardRoleId, privilegeId: privIdMap.get("app:access")! }).onConflictDoNothing();
    
    console.log(`Finished app: ${app.name}`);
  }
  
  console.log("Migration complete!");
  process.exit(0);
}

run().catch(console.error);

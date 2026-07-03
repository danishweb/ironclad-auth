import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema.js";

export type DbClient = PostgresJsDatabase<typeof schema>;

function syntheticEmail(provider: string, providerSub: string): string {
	const safe = providerSub.replace(/[^a-zA-Z0-9._-]/g, "_");
	return `idp.${provider}.${safe}@internal.invalid`;
}

export class UserNotInvitedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UserNotInvitedError";
	}
}

/**
 * Maps IdP subject to an internal user.
 * In strict invite-only mode, the user must already exist in the database.
 */
export async function resolveOrCreateUser(
	db: DbClient,
	provider: string,
	providerSub: string,
	emailFromToken?: string,
): Promise<{ userId: string }> {
	return await db.transaction(async (tx) => {
		let userId: string;

		const existingLink = await tx
			.select()
			.from(schema.providerLinks)
			.where(
				and(
					eq(schema.providerLinks.provider, provider),
					eq(schema.providerLinks.providerSub, providerSub),
				),
			)
			.limit(1);

		if (existingLink[0]) {
			userId = existingLink[0].userId;
		} else {
			const email = emailFromToken ?? syntheticEmail(provider, providerSub);

			const [user] = await tx
				.select()
				.from(schema.users)
				.where(eq(schema.users.email, email))
				.limit(1);

			if (!user) {
				throw new UserNotInvitedError(
					`Access denied: The email ${email} has not been invited to this platform.`,
				);
			}

			await tx.insert(schema.providerLinks).values({
				provider,
				providerSub,
				userId: user.id,
				email: emailFromToken ?? null,
			});
			userId = user.id;
		}

		return { userId };
	});
}

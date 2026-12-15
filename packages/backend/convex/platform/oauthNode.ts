"use node";

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { DOCUMENT_UNUSABLE, fetchClientDocument } from "./lib/oauthDocument";
import "./lib/nodeConnect";

// Run in the Node runtime so the connection goes to the address the guard
// checked (lib/nodeConnect.ts): the URL is chosen by whoever sends the
// browser to the consent page.
export const fetchDocument = internalAction({
	args: { url: v.string() },
	returns: v.union(
		v.object({
			client: v.object({
				clientId: v.string(),
				source: v.literal("document"),
				name: v.string(),
				redirectUris: v.array(v.string()),
				clientUri: v.optional(v.string()),
			}),
			expiresAt: v.number(),
		}),
		v.object({ error: v.string() }),
	),
	handler: async (_ctx, { url }) => {
		const fetched = await fetchClientDocument(url);
		if ("problem" in fetched) {
			console.warn(
				`OAuth client metadata document refused: ${fetched.problem}`,
			);
			return { error: DOCUMENT_UNUSABLE };
		}
		return {
			client: { ...fetched.client, source: "document" as const },
			expiresAt: fetched.expiresAt,
		};
	},
});

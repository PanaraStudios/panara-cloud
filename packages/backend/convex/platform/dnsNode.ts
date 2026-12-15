"use node";

import {
	type Change,
	ChangeResourceRecordSetsCommand,
	ListHostedZonesCommand,
	ListResourceRecordSetsCommand,
	type ResourceRecordSet,
	Route53Client,
} from "@aws-sdk/client-route-53";
import { ConvexError, type Infer, v } from "convex/values";
import { internalAction } from "../_generated/server";
import {
	type DnsConfig,
	type DnsRecord,
	type DnsRecordInput,
	type DnsZone,
	dnsRecordType,
} from "./lib/dnsClients";

type RecordFields = Omit<DnsRecordInput, "zoneId">;
type SetType = ResourceRecordSet["Type"];

const DEFAULT_TTL = 300;

// Route53 names are absolute and end in a dot; the panel's do not.
const absolute = (name: string) => (name.endsWith(".") ? name : `${name}.`);
const withoutRootDot = (name: string) => name.replace(/\.$/, "");

// Route53 returns a character outside its plain set as a backslash and three
// octal digits ("*" is \052). Those are shown as the character, except a dot
// and a backslash: unescaped, they would read as a label separator or the
// start of another escape, and two different names could look the same.
const readableName = (name: string) =>
	name.replace(/\\([0-7]{3})/g, (escaped, octal: string) =>
		octal === "056" || octal === "134"
			? escaped
			: String.fromCharCode(Number.parseInt(octal, 8)),
	);

// A record set has no id in Route53. Its type and name identify it, so the
// two make up the id the panel passes around.
const recordId = (type: string, name: string) =>
	`${type}:${withoutRootDot(name)}`;

const identityOf = (id: string) => {
	const colon = id.indexOf(":");
	if (colon < 0) throw new ConvexError(`Invalid Route53 record id: "${id}"`);
	return { type: id.slice(0, colon), name: id.slice(colon + 1) };
};

// One value per line of the content. TXT values are sent in quotes.
const recordSetOf = (record: RecordFields): ResourceRecordSet => {
	const values = record.content
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
	const quoted = (value: string) =>
		record.type === "TXT" && !value.startsWith('"')
			? JSON.stringify(value)
			: value;
	return {
		Name: absolute(record.name),
		Type: record.type as SetType,
		TTL: record.ttl ?? DEFAULT_TTL,
		ResourceRecords: values.map((value) => ({ Value: quoted(value) })),
	};
};

// Follows a list call's continuation token to the last page.
async function* everyPage<Token, Page>(
	load: (token: Token | undefined) => Promise<Page>,
	next: (page: Page) => Token | undefined,
) {
	let token: Token | undefined;
	do {
		const page = await load(token);
		yield page;
		token = next(page);
	} while (token);
}

const route53 = (config: DnsConfig) => {
	// Route53 is a global service that is reached through us-east-1.
	const client = new Route53Client({
		region: "us-east-1",
		credentials: {
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
	});

	// The listing starts at the name and type asked for. When no such set
	// exists it returns the one that sorts after it, so the answer is checked.
	const find = async (zone: string, type: string, name: string) => {
		const page = await client.send(
			new ListResourceRecordSetsCommand({
				HostedZoneId: zone,
				StartRecordName: absolute(name),
				StartRecordType: type as SetType,
				MaxItems: 1,
			}),
		);
		const first = page.ResourceRecordSets?.[0];
		const isIt =
			first?.Type === type &&
			withoutRootDot(readableName(first.Name ?? "")) === withoutRootDot(name);
		return isIt ? first : undefined;
	};

	const apply = (zone: string, changes: Change[]) =>
		client.send(
			new ChangeResourceRecordSetsCommand({
				HostedZoneId: zone,
				ChangeBatch: { Changes: changes },
			}),
		);

	return {
		async zones(): Promise<DnsZone[]> {
			const zones: DnsZone[] = [];
			const pages = everyPage(
				(marker: string | undefined) =>
					client.send(
						new ListHostedZonesCommand({ Marker: marker, MaxItems: 100 }),
					),
				(page) => (page.IsTruncated ? page.NextMarker : undefined),
			);
			for await (const page of pages) {
				for (const zone of page.HostedZones ?? []) {
					if (!zone.Id || !zone.Name) continue;
					zones.push({
						id: zone.Id.replace(/^\/hostedzone\//, ""),
						name: withoutRootDot(zone.Name),
					});
				}
			}
			return zones;
		},

		async records(zone: string): Promise<DnsRecord[]> {
			const records: DnsRecord[] = [];
			const pages = everyPage(
				(from: { name: string; type?: SetType } | undefined) =>
					client.send(
						new ListResourceRecordSetsCommand({
							HostedZoneId: zone,
							StartRecordName: from?.name,
							StartRecordType: from?.type,
						}),
					),
				(page) =>
					page.IsTruncated && page.NextRecordName
						? { name: page.NextRecordName, type: page.NextRecordType }
						: undefined,
			);
			for await (const page of pages) {
				for (const set of page.ResourceRecordSets ?? []) {
					// An alias set points at an AWS resource and has no values.
					if (!set.Name || !set.Type || !set.ResourceRecords?.length) continue;
					const name = readableName(set.Name);
					records.push({
						id: recordId(set.Type, name),
						type: set.Type,
						name: withoutRootDot(name),
						content: set.ResourceRecords.map((value) => value.Value).join("\n"),
						ttl: set.TTL ?? DEFAULT_TTL,
					});
				}
			}
			return records;
		},

		// An UPSERT replaces the whole set, so the values already there are
		// sent again with the new ones.
		async upsert(zone: string, record: RecordFields) {
			const current = await find(zone, record.type, record.name);
			const set = recordSetOf(record);
			if (current?.ResourceRecords?.length) {
				const values = new Set(
					[...current.ResourceRecords, ...(set.ResourceRecords ?? [])].map(
						(value) => value.Value,
					),
				);
				set.ResourceRecords = [...values].map((Value) => ({ Value }));
			}
			await apply(zone, [{ Action: "UPSERT", ResourceRecordSet: set }]);
			return { id: recordId(record.type, record.name) };
		},

		// A new name or type makes a new set; the old one is deleted in the
		// same batch, so either both changes happen or neither.
		async update(zone: string, id: string, record: RecordFields) {
			const old = identityOf(id);
			const moved =
				old.type !== record.type ||
				withoutRootDot(old.name) !== withoutRootDot(record.name);
			const previous = moved ? await find(zone, old.type, old.name) : undefined;
			await apply(zone, [
				...(previous
					? [{ Action: "DELETE" as const, ResourceRecordSet: previous }]
					: []),
				{ Action: "UPSERT", ResourceRecordSet: recordSetOf(record) },
			]);
			return { id: recordId(record.type, record.name) };
		},

		// A DELETE must repeat the set exactly as it is stored.
		async remove(zone: string, id: string) {
			const { type, name } = identityOf(id);
			const current = await find(zone, type, name);
			if (!current) {
				throw new ConvexError(`Route53: record "${name}" (${type}) not found`);
			}
			await apply(zone, [{ Action: "DELETE", ResourceRecordSet: current }]);
		},

		async check() {
			await client.send(new ListHostedZonesCommand({ MaxItems: 1 }));
		},
	};
};

const recordFields = {
	type: dnsRecordType,
	name: v.string(),
	content: v.string(),
	ttl: v.optional(v.number()),
	proxied: v.optional(v.boolean()),
};

const operation = v.union(
	v.object({ kind: v.literal("listZones") }),
	v.object({ kind: v.literal("listRecords"), zoneId: v.string() }),
	v.object({
		kind: v.literal("upsertRecord"),
		record: v.object({ zoneId: v.string(), ...recordFields }),
	}),
	v.object({
		kind: v.literal("updateRecord"),
		zoneId: v.string(),
		recordId: v.string(),
		record: v.object(recordFields),
	}),
	v.object({
		kind: v.literal("deleteRecord"),
		zoneId: v.string(),
		recordId: v.string(),
	}),
	v.object({ kind: v.literal("testConnection") }),
);

const perform = async (
	dns: ReturnType<typeof route53>,
	op: Infer<typeof operation>,
): Promise<unknown> => {
	switch (op.kind) {
		case "listZones":
			return await dns.zones();
		case "listRecords":
			return await dns.records(op.zoneId);
		case "upsertRecord": {
			const { zoneId, ...record } = op.record;
			return await dns.upsert(zoneId, record);
		}
		case "updateRecord":
			return await dns.update(op.zoneId, op.recordId, op.record);
		case "deleteRecord":
			await dns.remove(op.zoneId, op.recordId);
			return null;
		case "testConnection":
			await dns.check();
			return null;
	}
};

export const run = internalAction({
	args: { config: v.record(v.string(), v.string()), op: operation },
	handler: async (_ctx, { config, op }): Promise<unknown> => {
		try {
			return await perform(route53(config), op);
		} catch (error) {
			// An SDK error is not a ConvexError, and anything else reaches the
			// caller as "Server Error".
			throw new ConvexError(
				error instanceof Error ? error.message : String(error),
			);
		}
	},
});

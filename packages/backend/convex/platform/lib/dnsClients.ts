import { ConvexError, type Infer, v } from "convex/values";
import type { dnsProviderType } from "../../tables/platform";
import { providerFetch } from "./fetch";
import type { ProviderSpec } from "./providerConfig";

export type DnsProviderType = Infer<typeof dnsProviderType>;
export type DnsConfig = Record<string, string>;

export const dnsRecordType = v.union(
	v.literal("A"),
	v.literal("AAAA"),
	v.literal("CNAME"),
	v.literal("MX"),
	v.literal("TXT"),
	v.literal("NS"),
	v.literal("SRV"),
	v.literal("CAA"),
	v.literal("PTR"),
);
export type DnsRecordType = Infer<typeof dnsRecordType>;

export interface DnsZone {
	id: string;
	name: string;
}

export interface DnsRecordInput {
	zoneId: string;
	type: DnsRecordType;
	name: string;
	content: string;
	ttl?: number;
	proxied?: boolean;
}

export interface DnsRecord {
	id: string;
	type: string;
	name: string;
	content: string;
	ttl: number;
	proxied?: boolean;
}

type RecordFields = Omit<DnsRecordInput, "zoneId">;

export interface DnsClient {
	listZones(config: DnsConfig): Promise<DnsZone[]>;
	listRecords(config: DnsConfig, zoneId: string): Promise<DnsRecord[]>;
	upsertRecord(
		config: DnsConfig,
		record: DnsRecordInput,
	): Promise<{ id: string }>;
	updateRecord(
		config: DnsConfig,
		zoneId: string,
		recordId: string,
		record: RecordFields,
	): Promise<{ id: string }>;
	deleteRecord(
		config: DnsConfig,
		zoneId: string,
		recordId: string,
	): Promise<void>;
	testConnection(config: DnsConfig): Promise<void>;
}

export const OVH_ENDPOINTS: Record<string, string> = {
	"ovh-eu": "https://eu.api.ovh.com/1.0",
	"ovh-ca": "https://ca.api.ovh.com/1.0",
	"ovh-us": "https://api.us.ovhcloud.com/1.0",
	"kimsufi-eu": "https://eu.api.kimsufi.com/1.0",
	"kimsufi-ca": "https://ca.api.kimsufi.com/1.0",
	"soyoustart-eu": "https://eu.api.soyoustart.com/1.0",
	"soyoustart-ca": "https://ca.api.soyoustart.com/1.0",
};

const credential = { required: true, secret: true } as const;

export const DNS_SPECS: Record<DnsProviderType, ProviderSpec> = {
	cloudflare: { apiToken: credential },
	route53: { accessKeyId: credential, secretAccessKey: credential },
	porkbun: { apiKey: credential, secretApiKey: credential },
	infomaniak: { apiToken: credential },
	ovh: {
		endpoint: { default: "ovh-eu", oneOf: Object.keys(OVH_ENDPOINTS) },
		applicationKey: { required: true },
		applicationSecret: credential,
		consumerKey: credential,
		zone: {},
	},
};

// Route53 needs the AWS SDK, so it runs in the Node action (../dnsNode.ts).
export const NODE_DNS_TYPES = new Set<DnsProviderType>(["route53"]);

// One provider account: what a client does once its credentials are known.
interface Account {
	zones(): Promise<DnsZone[]>;
	records(zone: string): Promise<DnsRecord[]>;
	upsert(zone: string, record: RecordFields): Promise<{ id: string }>;
	update(
		zone: string,
		id: string,
		record: RecordFields,
	): Promise<{ id: string }>;
	remove(zone: string, id: string): Promise<void>;
	check(): Promise<void>;
}

const clientFor = (open: (config: DnsConfig) => Account): DnsClient => ({
	listZones: async (config) => open(config).zones(),
	listRecords: async (config, zoneId) => open(config).records(zoneId),
	upsertRecord: async (config, { zoneId, ...record }) =>
		open(config).upsert(zoneId, record),
	updateRecord: async (config, zoneId, recordId, record) =>
		open(config).update(zoneId, recordId, record),
	deleteRecord: async (config, zoneId, recordId) =>
		open(config).remove(zoneId, recordId),
	testConnection: async (config) => open(config).check(),
});

const JSON_TYPE = { "Content-Type": "application/json" };

// An answer's JSON, or null when the body is not JSON. A body that cannot be
// read at all still fails the request.
const jsonOf = async (response: Response): Promise<unknown> => {
	const text = await response.text();
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const requestFailed = (
	provider: string,
	request: string,
	status: number,
	detail?: string,
) =>
	new ConvexError(
		`${provider}: request to ${request} failed${detail ? `: ${detail}` : ` (status ${status})`}`,
	);

const withoutFinalDot = (name: string) => name.replace(/\.$/, "");

// The part of a record's name in front of its zone: "" for the zone itself,
// the whole name when it is not in the zone.
const labelsBefore = (zone: string, name: string) => {
	if (name === zone) return "";
	return name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : name;
};

// "<number> <rest>": how a priority is written in front of an MX or SRV value.
const LEADING_NUMBER = /^(\d+)\s+(\S.*)$/;

const CLOUDFLARE_PAGE = 50;
// The only record types Cloudflare can proxy.
export const PROXIABLE_RECORD_TYPES: readonly string[] = ["A", "AAAA", "CNAME"];

type CloudflareRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	ttl: number;
	priority?: number;
	proxied?: boolean;
	data?: Record<string, unknown>;
};

// Cloudflare takes an MX priority as a field of its own and SRV and CAA as
// structured data; everything else is plain content.
type CloudflareValue =
	| { content: string; priority?: number }
	| { data: Record<string, string | number> };

const cloudflareValue = (type: string, content: string): CloudflareValue => {
	const text = content.trim();
	if (type === "MX") {
		const [, priority, host] = LEADING_NUMBER.exec(text) ?? [];
		return host === undefined
			? { content: text, priority: 10 }
			: { content: host, priority: Number(priority) };
	}
	if (type === "SRV") {
		const parts = text.split(/\s+/);
		if (parts.length !== 4 || !parts[3]) {
			throw new ConvexError(
				`Cloudflare: an SRV value must be "priority weight port target", got "${text}"`,
			);
		}
		const [priority, weight, port] = parts.map(Number) as [
			number,
			number,
			number,
		];
		return { data: { priority, weight, port, target: parts[3] } };
	}
	if (type === "CAA") {
		const [, flags, tag, value] =
			/^(\d+)\s+(\S+)\s+"?([^"]+)"?$/.exec(text) ?? [];
		if (flags === undefined || tag === undefined || value === undefined) {
			throw new ConvexError(
				`Cloudflare: a CAA value must be \`flags tag "value"\`, got "${text}"`,
			);
		}
		return { data: { flags: Number(flags), tag, value } };
	}
	return { content: text };
};

// A record's content as the panel shows it: an MX priority leads the host.
const cloudflareContent = (record: {
	type: string;
	content: string;
	priority?: number;
}) =>
	record.type === "MX" && typeof record.priority === "number"
		? `${record.priority} ${record.content}`
		: record.content;

const cloudflareBody = (record: RecordFields) => ({
	type: record.type,
	name: record.name,
	...cloudflareValue(record.type, record.content),
	...(record.proxied !== undefined &&
	PROXIABLE_RECORD_TYPES.includes(record.type)
		? { proxied: record.proxied }
		: {}),
	// 1 is Cloudflare's "automatic".
	ttl: record.ttl ?? 1,
});

const cloudflare = (config: DnsConfig): Account => {
	const call = async <T>(
		path: string,
		method?: string,
		payload?: unknown,
	): Promise<T> => {
		const response = await providerFetch(
			`https://api.cloudflare.com/client/v4${path}`,
			{
				...(method ? { method } : {}),
				...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
				headers: {
					Authorization: `Bearer ${config.apiToken.trim()}`,
					...JSON_TYPE,
				},
			},
		);
		const answer = (await jsonOf(response)) as {
			success?: boolean;
			errors?: { message: string }[];
			result: T;
		} | null;
		if (response.ok && answer?.success) return answer.result;
		throw requestFailed(
			"Cloudflare",
			path,
			response.status,
			answer?.errors?.map((error) => error.message).join(", "),
		);
	};

	// `list` ends in "?" or "&": the paging parameters follow it. Each page is
	// read before the next is asked for, so a bad item stops the paging.
	const everyPage = async <T, U>(list: string, read: (item: T) => U) => {
		const items: U[] = [];
		for (let page = 1; ; page += 1) {
			const batch = await call<T[]>(
				`${list}per_page=${CLOUDFLARE_PAGE}&page=${page}`,
			);
			items.push(...batch.map(read));
			if (batch.length < CLOUDFLARE_PAGE) return items;
		}
	};

	const recordsOf = (zone: string) => `/zones/${zone}/dns_records`;

	return {
		async zones() {
			return await everyPage("/zones?", ({ id, name }: DnsZone) => ({
				id,
				name,
			}));
		},

		async records(zone) {
			return await everyPage(
				`${recordsOf(zone)}?`,
				(record: CloudflareRecord) => ({
					id: record.id,
					type: record.type,
					name: record.name,
					content: cloudflareContent(record),
					ttl: record.ttl,
					proxied: record.proxied,
				}),
			);
		},

		async upsert(zone, record) {
			const body = cloudflareBody(record);
			const wanted = cloudflareValue(record.type, record.content);
			const sameValue = (candidate: CloudflareRecord) =>
				"data" in wanted
					? Object.entries(wanted.data).every(
							([key, value]) => candidate.data?.[key] === value,
						)
					: cloudflareContent(candidate) ===
						cloudflareContent({ type: record.type, ...wanted });
			const named = await call<CloudflareRecord[]>(
				`${recordsOf(zone)}?type=${record.type}&name=${encodeURIComponent(record.name)}`,
			);
			const existing = named.find(sameValue);
			const saved = existing
				? await call<{ id: string }>(
						`${recordsOf(zone)}/${existing.id}`,
						"PUT",
						body,
					)
				: await call<{ id: string }>(recordsOf(zone), "POST", body);
			return { id: saved.id };
		},

		async update(zone, id, record) {
			const saved = await call<{ id: string }>(
				`${recordsOf(zone)}/${id}`,
				"PUT",
				cloudflareBody(record),
			);
			return { id: saved.id };
		},

		async remove(zone, id) {
			await call(`${recordsOf(zone)}/${id}`, "DELETE");
		},

		async check() {
			await call("/zones?per_page=1");
		},
	};
};

type PorkbunRecord = {
	id: string;
	name: string;
	type: string;
	content: string;
	ttl: string;
	prio?: string | null;
};

// Porkbun keeps the priority of MX and SRV records beside the content.
const porkbunValue = (type: string, content: string) => {
	const text = content.trim();
	const [, prio, rest] =
		type === "MX" || type === "SRV" ? (LEADING_NUMBER.exec(text) ?? []) : [];
	return rest === undefined ? { content: text } : { content: rest, prio };
};

const porkbunContent = (record: {
	type: string;
	content: string;
	prio?: string | null;
}) =>
	(record.type === "MX" || record.type === "SRV") && record.prio != null
		? `${record.prio} ${record.content}`
		: record.content;

const porkbun = (config: DnsConfig): Account => {
	// Every call is a POST with the two keys in its body, reads included.
	const call = async <T>(
		path: string,
		fields: Record<string, unknown> = {},
	): Promise<T> => {
		const response = await providerFetch(
			`https://api.porkbun.com/api/json/v3${path}`,
			{
				method: "POST",
				headers: JSON_TYPE,
				body: JSON.stringify({
					apikey: config.apiKey,
					secretapikey: config.secretApiKey,
					...fields,
				}),
			},
		);
		const answer = (await jsonOf(response)) as
			| (T & { status?: string; message?: string })
			| null;
		if (response.ok && answer?.status === "SUCCESS") return answer;
		throw requestFailed("Porkbun", path, response.status, answer?.message);
	};

	// A record is named by its labels alone, without the domain.
	const fieldsOf = (domain: string, record: RecordFields) => {
		const { content, prio } = porkbunValue(record.type, record.content);
		return {
			name: labelsBefore(domain, record.name),
			type: record.type,
			content,
			...(prio ? { prio } : {}),
			ttl: record.ttl ?? 600,
		};
	};

	return {
		async zones() {
			const { domains } = await call<{ domains: { domain: string }[] }>(
				"/domain/listAll",
			);
			return domains.map(({ domain }) => ({ id: domain, name: domain }));
		},

		async records(domain) {
			const { records } = await call<{ records: PorkbunRecord[] }>(
				`/dns/retrieve/${domain}`,
			);
			return records.map((record) => ({
				id: record.id,
				type: record.type,
				name: record.name,
				content: porkbunContent(record),
				ttl: Number(record.ttl),
			}));
		},

		async upsert(domain, record) {
			const fields = fieldsOf(domain, record);
			const wanted = porkbunContent({
				type: record.type,
				...porkbunValue(record.type, record.content),
			});
			const { records } = await call<{ records: PorkbunRecord[] }>(
				`/dns/retrieveByNameType/${domain}/${record.type}/${fields.name}`,
			);
			const existing = records.find(
				(candidate) => porkbunContent(candidate) === wanted,
			);
			if (existing) {
				await call(`/dns/edit/${domain}/${existing.id}`, fields);
				return { id: existing.id };
			}
			const created = await call<{ id: string | number }>(
				`/dns/create/${domain}`,
				fields,
			);
			return { id: String(created.id) };
		},

		async update(domain, id, record) {
			await call(`/dns/edit/${domain}/${id}`, fieldsOf(domain, record));
			return { id };
		},

		async remove(domain, id) {
			await call(`/dns/delete/${domain}/${id}`);
		},

		async check() {
			await call("/ping");
		},
	};
};

type InfomaniakRecord = {
	id: number | string;
	type: string;
	source: string;
	target: string;
	ttl: number;
};

type InfomaniakAnswer<T> = {
	result?: string;
	data?: T;
	error?: { code?: string; description?: string };
	pages?: number;
};

// A record's `source` is its name inside the zone. The zone itself is "."
// when written; records made by hand may also carry "" or "@".
const INFOMANIAK_APEX = ["", ".", "@"];

const infomaniakSource = (zone: string, name: string) => {
	const host = withoutFinalDot(name);
	return host === zone ? "." : labelsBefore(zone, host);
};

// TXT targets are kept in quotes. They are shown without them, so saving a
// record again does not wrap it a second time.
const infomaniakTarget = (type: string, content: string) => {
	const text = content.trim();
	const quoted = text.startsWith('"') && text.endsWith('"');
	return type === "TXT" && !quoted ? JSON.stringify(text) : text;
};

const infomaniakContent = (target: string) => {
	if (target.length < 2 || !target.startsWith('"') || !target.endsWith('"')) {
		return target;
	}
	try {
		const inner: unknown = JSON.parse(target);
		return typeof inner === "string" ? inner : target;
	} catch {
		return target;
	}
};

const infomaniak = (config: DnsConfig): Account => {
	const call = async <T>(
		path: string,
		method?: string,
		payload?: unknown,
	): Promise<InfomaniakAnswer<T>> => {
		const response = await providerFetch(`https://api.infomaniak.com${path}`, {
			...(method ? { method } : {}),
			...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
			headers: {
				Authorization: `Bearer ${config.apiToken.trim()}`,
				...JSON_TYPE,
			},
		});
		const answer = (await jsonOf(response)) as InfomaniakAnswer<T> | null;
		if (response.ok && answer?.result === "success") return answer;
		throw requestFailed(
			"Infomaniak",
			path,
			response.status,
			answer?.error?.description ?? answer?.error?.code,
		);
	};

	const recordsOf = (zone: string) =>
		`/2/zones/${encodeURIComponent(zone)}/records`;

	const bodyOf = (zone: string, record: RecordFields) => ({
		type: record.type,
		source: infomaniakSource(zone, record.name),
		target: infomaniakTarget(record.type, record.content),
		// A TTL is mandatory, from 60 to 86400.
		ttl: record.ttl ?? 300,
	});

	return {
		// The v2 record API is addressed by zone name, so the name is the id.
		async zones() {
			const products: { customer_name: string }[] = [];
			for (let page = 1; ; page += 1) {
				const answer = await call<{ customer_name: string }[]>(
					`/1/products?service_name=domain&page=${page}&per_page=100`,
				);
				products.push(...(answer.data ?? []));
				if (page >= (answer.pages ?? 1)) break;
			}
			return products.map(({ customer_name: name }) => ({ id: name, name }));
		},

		async records(zone) {
			const { data } = await call<InfomaniakRecord[]>(
				`${recordsOf(zone)}?with=records_description`,
			);
			return (data as InfomaniakRecord[]).map((record) => ({
				id: String(record.id),
				type: record.type,
				name: INFOMANIAK_APEX.includes(record.source)
					? zone
					: `${record.source}.${zone}`,
				content: infomaniakContent(record.target),
				ttl: Number(record.ttl),
			}));
		},

		async upsert(zone, record) {
			const body = bodyOf(zone, record);
			const wanted = infomaniakContent(body.target);
			const filter = new URLSearchParams({
				"filter[source]": body.source,
				"filter[types][]": record.type,
			});
			const { data } = await call<InfomaniakRecord[]>(
				`${recordsOf(zone)}?${filter}`,
			);
			// The filter may return more than was asked for. Updating a record
			// that only resembles this one would overwrite it, so each is checked.
			const existing = (data as InfomaniakRecord[]).find(
				(candidate) =>
					candidate.type === record.type &&
					(INFOMANIAK_APEX.includes(candidate.source)
						? "."
						: candidate.source) === body.source &&
					infomaniakContent(candidate.target) === wanted,
			);
			if (existing) {
				await call(`${recordsOf(zone)}/${existing.id}`, "PUT", body);
				return { id: String(existing.id) };
			}
			// The answer is the new record, or only its id.
			const { data: created } = await call<InfomaniakRecord | number | string>(
				recordsOf(zone),
				"POST",
				body,
			);
			return {
				id: String(
					typeof created === "object" && created !== null
						? created.id
						: created,
				),
			};
		},

		async update(zone, id, record) {
			await call(`${recordsOf(zone)}/${id}`, "PUT", bodyOf(zone, record));
			return { id };
		},

		async remove(zone, id) {
			await call(`${recordsOf(zone)}/${id}`, "DELETE");
		},

		async check() {
			await call("/1/products?service_name=domain&per_page=1");
		},
	};
};

type OvhRecord = {
	id: number;
	zone: string;
	fieldType: string;
	subDomain: string | null;
	target: string;
	ttl: number | null;
};

const OVH_PARALLEL_READS = 8;
const OVH_CLOCK_TRUSTED_MS = 60 * 60 * 1000;

// OVH refuses a request whose signed timestamp is off its own clock, so the
// difference to each API's clock is measured and kept for an hour.
const ovhClockOffsets = new Map<string, { seconds: number; readAt: number }>();

const unixTime = () => Math.floor(Date.now() / 1000);

const ovhTime = async (api: string) => {
	let offset = ovhClockOffsets.get(api);
	if (!offset || Date.now() - offset.readAt >= OVH_CLOCK_TRUSTED_MS) {
		const response = await providerFetch(`${api}/auth/time`);
		const theirs = Number(await response.text());
		if (!response.ok || !Number.isFinite(theirs)) {
			throw new ConvexError(
				`OVH: could not read the API server time (status ${response.status})`,
			);
		}
		offset = { seconds: theirs - unixTime(), readAt: Date.now() };
		ovhClockOffsets.set(api, offset);
	}
	return unixTime() + offset.seconds;
};

const sha1Hex = async (text: string) => {
	const digest = await crypto.subtle.digest(
		"SHA-1",
		new TextEncoder().encode(text),
	);
	let hex = "";
	for (const byte of new Uint8Array(digest)) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
};

// Runs `task` on every item, at most `width` at once, keeping their order.
const inParallel = async <T, R>(
	items: T[],
	width: number,
	task: (item: T) => Promise<R>,
) => {
	const results: R[] = [];
	// The workers share one iterator, so each item is taken once.
	const queue = items.entries();
	const worker = async () => {
		for (const [index, item] of queue) results[index] = await task(item);
	};
	await Promise.all(
		Array.from({ length: Math.min(width, items.length) }, worker),
	);
	return results;
};

const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const ovh = (config: DnsConfig): Account => {
	const call = async <T>(
		method: "GET" | "POST" | "PUT" | "DELETE",
		path: string,
		payload?: unknown,
	): Promise<T> => {
		const api = OVH_ENDPOINTS[config.endpoint ?? "ovh-eu"];
		if (!api) {
			throw new ConvexError(`OVH: unknown endpoint "${config.endpoint}"`);
		}
		const url = `${api}${path}`;
		const body = payload === undefined ? "" : JSON.stringify(payload);
		const timestamp = await ovhTime(api);
		const signature = await sha1Hex(
			[
				config.applicationSecret,
				config.consumerKey,
				method,
				url,
				body,
				timestamp,
			].join("+"),
		);
		const response = await providerFetch(url, {
			method,
			...(body ? { body } : {}),
			headers: {
				...JSON_TYPE,
				"X-Ovh-Application": config.applicationKey,
				"X-Ovh-Consumer": config.consumerKey,
				"X-Ovh-Timestamp": String(timestamp),
				"X-Ovh-Signature": `$1$${signature}`,
			},
		});
		const answer = await jsonOf(response);
		if (response.ok) return answer as T;
		throw requestFailed(
			"OVH",
			`${method} ${path}`,
			response.status,
			answer && typeof answer === "object" && "message" in answer
				? String(answer.message)
				: undefined,
		);
	};

	const zonePath = (zone: string) => `/domain/zone/${encodeURIComponent(zone)}`;

	const nameOf = (zone: string, subDomain: string | null) =>
		subDomain ? `${subDomain}.${zone}` : zone;

	const targetOf = (zone: string, record: RecordFields) => ({
		subDomain: labelsBefore(zone, withoutFinalDot(record.name)),
		target: record.content,
		...(record.ttl === undefined ? {} : { ttl: record.ttl }),
	});

	// The `zone` setting ties the provider to one zone.
	const stayInZone = (zone: string) => {
		if (config.zone && zone !== config.zone) {
			throw new ConvexError(
				`OVH: this provider is restricted to the zone "${config.zone}", not "${zone}"`,
			);
		}
	};

	// Listing zones needs a right of its own: a rule for `/domain/zone/*` does
	// not match the bare path.
	const zoneNames = async () => {
		try {
			return await call<string[]>("GET", "/domain/zone");
		} catch (error) {
			if (!reasonOf(error).includes("has not been granted")) throw error;
			throw new ConvexError(
				"OVH: the credentials are missing the `GET /domain/zone` right, which lists your zones. A `GET /domain/zone/*` rule does not cover it, so add the rule without the wildcard as well.",
			);
		}
	};

	// A change is served only after the zone is refreshed. By then the change
	// itself has gone through, which is what a failure here has to say.
	const publish = async (zone: string) => {
		try {
			await call("POST", `${zonePath(zone)}/refresh`);
		} catch (error) {
			throw new ConvexError(
				`OVH: the record change was applied, but refreshing zone "${zone}" failed, so it is not served yet. The next successful change to this zone will publish it, or you can refresh the zone from the OVH manager. Cause: ${reasonOf(error)}`,
			);
		}
	};

	// Puts a deleted record back after its replacement could not be created.
	// Resolves when it is back and published: the caller then reports the
	// original failure. Otherwise it says which of the two steps failed, since
	// only a failed re-creation leaves the record gone.
	const putBack = async (zone: string, record: OvhRecord, cause: unknown) => {
		try {
			await call("POST", `${zonePath(zone)}/record`, {
				fieldType: record.fieldType,
				subDomain: record.subDomain ?? "",
				target: record.target,
				...(record.ttl === null ? {} : { ttl: record.ttl }),
			});
		} catch {
			throw new ConvexError(
				`OVH: could not replace the record and could not restore the original one, which has been deleted. Recreate it manually: ${record.fieldType} ${nameOf(zone, record.subDomain)} -> ${record.target}. Original failure: ${reasonOf(cause)}`,
			);
		}
		try {
			await publish(zone);
		} catch {
			throw new ConvexError(
				`OVH: the replacement failed and the original record was restored, but refreshing zone "${zone}" failed, so the restore is not served yet. Do not recreate it: the next successful change to this zone will publish it. Original failure: ${reasonOf(cause)}`,
			);
		}
	};

	const create = (zone: string, record: RecordFields) =>
		call<OvhRecord>("POST", `${zonePath(zone)}/record`, {
			fieldType: record.type,
			...targetOf(zone, record),
		});

	return {
		async zones() {
			const names = config.zone ? [config.zone] : await zoneNames();
			return names.map((name) => ({ id: name, name }));
		},

		// The list call returns ids only; each record is a request of its own.
		async records(zone) {
			stayInZone(zone);
			const ids = await call<number[]>("GET", `${zonePath(zone)}/record`);
			const records = await inParallel(ids, OVH_PARALLEL_READS, (id) =>
				call<OvhRecord>("GET", `${zonePath(zone)}/record/${id}`),
			);
			return records.map((record) => ({
				id: String(record.id),
				type: record.fieldType,
				name: nameOf(zone, record.subDomain),
				content: record.target,
				ttl: record.ttl ?? 0,
			}));
		},

		async upsert(zone, record) {
			stayInZone(zone);
			const value = targetOf(zone, record);
			const ids = await call<number[]>(
				"GET",
				`${zonePath(zone)}/record?fieldType=${encodeURIComponent(record.type)}&subDomain=${encodeURIComponent(value.subDomain)}`,
			);
			let saved: { id: number } | null = null;
			for (const id of ids) {
				const candidate = await call<OvhRecord>(
					"GET",
					`${zonePath(zone)}/record/${id}`,
				);
				if (candidate.target !== record.content) continue;
				await call("PUT", `${zonePath(zone)}/record/${id}`, value);
				saved = { id };
				break;
			}
			saved ??= await create(zone, record);
			await publish(zone);
			return { id: String(saved.id) };
		},

		async update(zone, id, record) {
			stayInZone(zone);
			const path = `${zonePath(zone)}/record/${id}`;
			const current = await call<OvhRecord>("GET", path);
			if (current.fieldType === record.type) {
				await call("PUT", path, targetOf(zone, record));
				await publish(zone);
				return { id };
			}
			// A record's type is fixed, so changing it means a new record. The
			// old one goes first: OVH does not accept a CNAME beside other data
			// of the same name.
			await call("DELETE", path);
			const replacement = await create(zone, record).catch(async (error) => {
				await putBack(zone, current, error);
				throw error;
			});
			await publish(zone);
			return { id: String(replacement.id) };
		},

		async remove(zone, id) {
			stayInZone(zone);
			await call("DELETE", `${zonePath(zone)}/record/${id}`);
			await publish(zone);
		},

		async check() {
			if (config.zone) await call("GET", zonePath(config.zone));
			else await zoneNames();
		},
	};
};

export const FETCH_DNS_CLIENTS: Partial<Record<DnsProviderType, DnsClient>> = {
	cloudflare: clientFor(cloudflare),
	porkbun: clientFor(porkbun),
	infomaniak: clientFor(infomaniak),
	ovh: clientFor(ovh),
};

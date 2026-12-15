import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../_generated/api";
import { setup } from "../test.setup";

// A stand-in for the AWS SDK: it records what is sent and answers from the
// test.
const aws = vi.hoisted(() => ({
	clients: [] as unknown[],
	sent: [] as { command: string; input: Record<string, unknown> }[],
	answer: (_command: string, _input: Record<string, unknown>): unknown => ({}),
}));

vi.mock("@aws-sdk/client-route-53", () => {
	const command = (name: string) =>
		class {
			name = name;
			constructor(public input: Record<string, unknown>) {}
		};
	return {
		Route53Client: class {
			constructor(config: unknown) {
				aws.clients.push(config);
			}
			async send(sent: { name: string; input: Record<string, unknown> }) {
				aws.sent.push({ command: sent.name, input: sent.input });
				return aws.answer(sent.name, sent.input);
			}
		},
		ListHostedZonesCommand: command("ListHostedZones"),
		ListResourceRecordSetsCommand: command("ListResourceRecordSets"),
		ChangeResourceRecordSetsCommand: command("ChangeResourceRecordSets"),
	};
});

const config = { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "aws-secret" };

type Op = Parameters<typeof run>[0];

const run = (
	op:
		| { kind: "listZones" | "testConnection" }
		| { kind: "listRecords"; zoneId: string }
		| { kind: "upsertRecord"; record: Record<string, unknown> }
		| {
				kind: "updateRecord";
				zoneId: string;
				recordId: string;
				record: Record<string, unknown>;
		  }
		| { kind: "deleteRecord"; zoneId: string; recordId: string },
) => setup().action(internal.platform.dnsNode.run, { config, op: op as never });

const failure = async (op: Op) => {
	try {
		await run(op);
	} catch (error) {
		expect(error).toBeInstanceOf(ConvexError);
		return (error as ConvexError<string>).data;
	}
	return "no error";
};

// What a lookup of one exact record set finds.
const found = (sets: unknown[]) => {
	aws.answer = (command) =>
		command === "ListResourceRecordSets" ? { ResourceRecordSets: sets } : {};
};

const changes = () =>
	aws.sent
		.filter((sent) => sent.command === "ChangeResourceRecordSets")
		.map((sent) => sent.input);

beforeEach(() => {
	aws.clients.length = 0;
	aws.sent.length = 0;
	aws.answer = () => ({});
});

describe("Route53", () => {
	test("zones are listed page by page with the global endpoint's region", async () => {
		aws.answer = (_command, input) =>
			input.Marker === undefined
				? {
						HostedZones: [
							{ Id: "/hostedzone/Z1", Name: "example.com." },
							{ Id: "/hostedzone/Z2" },
							{ Name: "nameless.example." },
						],
						IsTruncated: true,
						NextMarker: "m2",
					}
				: {
						HostedZones: [{ Id: "Z3", Name: "example.org" }],
						IsTruncated: false,
						NextMarker: "ignored",
					};
		expect(await run({ kind: "listZones" })).toEqual([
			{ id: "Z1", name: "example.com" },
			{ id: "Z3", name: "example.org" },
		]);
		expect(aws.sent).toMatchInlineSnapshot(`
			[
			  {
			    "command": "ListHostedZones",
			    "input": {
			      "Marker": undefined,
			      "MaxItems": 100,
			    },
			  },
			  {
			    "command": "ListHostedZones",
			    "input": {
			      "Marker": "m2",
			      "MaxItems": 100,
			    },
			  },
			]
		`);
		expect(aws.clients[0]).toEqual({
			region: "us-east-1",
			credentials: {
				accessKeyId: "AKIAEXAMPLE",
				secretAccessKey: "aws-secret",
			},
		});

		aws.sent.length = 0;
		aws.answer = () => ({});
		expect(await run({ kind: "listZones" })).toEqual([]);
		expect(await run({ kind: "testConnection" })).toBeNull();
		expect(aws.sent.map((sent) => sent.input)).toEqual([
			{ Marker: undefined, MaxItems: 100 },
			{ MaxItems: 1 },
		]);
	});

	test("record sets become records; alias sets are left out", async () => {
		aws.answer = (_command, input) =>
			input.StartRecordName === undefined
				? {
						ResourceRecordSets: [
							{
								Name: "example.com.",
								Type: "MX",
								TTL: 60,
								ResourceRecords: [
									{ Value: "10 mx1.example.com" },
									{ Value: "20 mx2.example.com" },
								],
							},
							{
								Name: "\\052.example.com.",
								Type: "A",
								ResourceRecords: [{ Value: "192.0.2.1" }],
							},
							{
								Name: "a\\056b\\134c\\100.example.com.",
								Type: "TXT",
								TTL: 0,
								ResourceRecords: [{ Value: '"hi"' }],
							},
							{ Name: "alias.example.com.", Type: "A", AliasTarget: {} },
							{ Name: "empty.example.com.", Type: "A", ResourceRecords: [] },
							{ Type: "A", ResourceRecords: [{ Value: "192.0.2.2" }] },
						],
						IsTruncated: true,
						NextRecordName: "next.example.com.",
						NextRecordType: "AAAA",
					}
				: {
						ResourceRecordSets: [
							{
								Name: "next.example.com.",
								Type: "AAAA",
								TTL: 300,
								ResourceRecords: [{ Value: "2001:db8::1" }],
							},
						],
						NextRecordName: "ignored-when-not-truncated.",
					};
		expect(
			await run({ kind: "listRecords", zoneId: "Z1" }),
		).toMatchInlineSnapshot(`
			[
			  {
			    "content": "10 mx1.example.com
			20 mx2.example.com",
			    "id": "MX:example.com",
			    "name": "example.com",
			    "ttl": 60,
			    "type": "MX",
			  },
			  {
			    "content": "192.0.2.1",
			    "id": "A:*.example.com",
			    "name": "*.example.com",
			    "ttl": 300,
			    "type": "A",
			  },
			  {
			    "content": ""hi"",
			    "id": "TXT:a\\056b\\134c@.example.com",
			    "name": "a\\056b\\134c@.example.com",
			    "ttl": 0,
			    "type": "TXT",
			  },
			  {
			    "content": "2001:db8::1",
			    "id": "AAAA:next.example.com",
			    "name": "next.example.com",
			    "ttl": 300,
			    "type": "AAAA",
			  },
			]
		`);
		expect(aws.sent.map((sent) => sent.input)).toEqual([
			{
				HostedZoneId: "Z1",
				StartRecordName: undefined,
				StartRecordType: undefined,
			},
			{
				HostedZoneId: "Z1",
				StartRecordName: "next.example.com.",
				StartRecordType: "AAAA",
			},
		]);
	});

	test("upsert adds to the values a record set already has", async () => {
		const upsert = (record: Record<string, unknown>) =>
			run({ kind: "upsertRecord", record: { zoneId: "Z1", ...record } });

		found([
			{
				Name: "www.example.com.",
				Type: "A",
				TTL: 60,
				ResourceRecords: [{ Value: "192.0.2.1" }, { Value: "192.0.2.2" }],
			},
		]);
		expect(
			await upsert({
				type: "A",
				name: "www.example.com",
				content: " 192.0.2.2 \n\n192.0.2.3\n",
			}),
		).toEqual({ id: "A:www.example.com" });
		expect(aws.sent).toMatchInlineSnapshot(`
			[
			  {
			    "command": "ListResourceRecordSets",
			    "input": {
			      "HostedZoneId": "Z1",
			      "MaxItems": 1,
			      "StartRecordName": "www.example.com.",
			      "StartRecordType": "A",
			    },
			  },
			  {
			    "command": "ChangeResourceRecordSets",
			    "input": {
			      "ChangeBatch": {
			        "Changes": [
			          {
			            "Action": "UPSERT",
			            "ResourceRecordSet": {
			              "Name": "www.example.com.",
			              "ResourceRecords": [
			                {
			                  "Value": "192.0.2.1",
			                },
			                {
			                  "Value": "192.0.2.2",
			                },
			                {
			                  "Value": "192.0.2.3",
			                },
			              ],
			              "TTL": 300,
			              "Type": "A",
			            },
			          },
			        ],
			      },
			      "HostedZoneId": "Z1",
			    },
			  },
			]
		`);

		// The lookup starts at the name and may return the set after it.
		aws.sent.length = 0;
		found([
			{
				Name: "zzz.example.com.",
				Type: "TXT",
				ResourceRecords: [{ Value: '"other"' }],
			},
		]);
		expect(
			await upsert({
				type: "TXT",
				name: "txt.example.com.",
				content: 'v=spf1 "x" -all\n"already quoted"',
				ttl: 120,
			}),
		).toEqual({ id: "TXT:txt.example.com" });
		found([
			{
				Name: "txt.example.com.",
				Type: "CNAME",
				ResourceRecords: [{ Value: "elsewhere.example.com" }],
			},
		]);
		await upsert({ type: "TXT", name: "txt.example.com", content: "x" });
		found([{ Name: "\\052.example.com.", Type: "A", ResourceRecords: [] }]);
		await upsert({ type: "A", name: "*.example.com", content: "192.0.2.9" });
		expect(changes()).toMatchInlineSnapshot(`
			[
			  {
			    "ChangeBatch": {
			      "Changes": [
			        {
			          "Action": "UPSERT",
			          "ResourceRecordSet": {
			            "Name": "txt.example.com.",
			            "ResourceRecords": [
			              {
			                "Value": ""v=spf1 \\"x\\" -all"",
			              },
			              {
			                "Value": ""already quoted"",
			              },
			            ],
			            "TTL": 120,
			            "Type": "TXT",
			          },
			        },
			      ],
			    },
			    "HostedZoneId": "Z1",
			  },
			  {
			    "ChangeBatch": {
			      "Changes": [
			        {
			          "Action": "UPSERT",
			          "ResourceRecordSet": {
			            "Name": "txt.example.com.",
			            "ResourceRecords": [
			              {
			                "Value": ""x"",
			              },
			            ],
			            "TTL": 300,
			            "Type": "TXT",
			          },
			        },
			      ],
			    },
			    "HostedZoneId": "Z1",
			  },
			  {
			    "ChangeBatch": {
			      "Changes": [
			        {
			          "Action": "UPSERT",
			          "ResourceRecordSet": {
			            "Name": "*.example.com.",
			            "ResourceRecords": [
			              {
			                "Value": "192.0.2.9",
			              },
			            ],
			            "TTL": 300,
			            "Type": "A",
			          },
			        },
			      ],
			    },
			    "HostedZoneId": "Z1",
			  },
			]
		`);
	});

	test("update replaces the set, and removes the old one when its name or type changed", async () => {
		const existing = {
			Name: "old.example.com.",
			Type: "A",
			TTL: 60,
			ResourceRecords: [{ Value: "192.0.2.1" }],
		};
		const update = (recordId: string, record: Record<string, unknown>) =>
			run({ kind: "updateRecord", zoneId: "Z1", recordId, record });

		found([existing]);
		expect(
			await update("A:old.example.com", {
				type: "A",
				name: "old.example.com.",
				content: "192.0.2.5",
			}),
		).toEqual({ id: "A:old.example.com" });
		expect(aws.sent).toHaveLength(1);

		expect(
			await update("A:old.example.com", {
				type: "CNAME",
				name: "new.example.com",
				content: "target.example.com",
				ttl: 30,
			}),
		).toEqual({ id: "CNAME:new.example.com" });
		found([]);
		await update("AAAA:gone.example.com", {
			type: "A",
			name: "gone.example.com",
			content: "192.0.2.6",
		});
		expect(aws.sent).toMatchInlineSnapshot(`
			[
			  {
			    "command": "ChangeResourceRecordSets",
			    "input": {
			      "ChangeBatch": {
			        "Changes": [
			          {
			            "Action": "UPSERT",
			            "ResourceRecordSet": {
			              "Name": "old.example.com.",
			              "ResourceRecords": [
			                {
			                  "Value": "192.0.2.5",
			                },
			              ],
			              "TTL": 300,
			              "Type": "A",
			            },
			          },
			        ],
			      },
			      "HostedZoneId": "Z1",
			    },
			  },
			  {
			    "command": "ListResourceRecordSets",
			    "input": {
			      "HostedZoneId": "Z1",
			      "MaxItems": 1,
			      "StartRecordName": "old.example.com.",
			      "StartRecordType": "A",
			    },
			  },
			  {
			    "command": "ChangeResourceRecordSets",
			    "input": {
			      "ChangeBatch": {
			        "Changes": [
			          {
			            "Action": "DELETE",
			            "ResourceRecordSet": {
			              "Name": "old.example.com.",
			              "ResourceRecords": [
			                {
			                  "Value": "192.0.2.1",
			                },
			              ],
			              "TTL": 60,
			              "Type": "A",
			            },
			          },
			          {
			            "Action": "UPSERT",
			            "ResourceRecordSet": {
			              "Name": "new.example.com.",
			              "ResourceRecords": [
			                {
			                  "Value": "target.example.com",
			                },
			              ],
			              "TTL": 30,
			              "Type": "CNAME",
			            },
			          },
			        ],
			      },
			      "HostedZoneId": "Z1",
			    },
			  },
			  {
			    "command": "ListResourceRecordSets",
			    "input": {
			      "HostedZoneId": "Z1",
			      "MaxItems": 1,
			      "StartRecordName": "gone.example.com.",
			      "StartRecordType": "AAAA",
			    },
			  },
			  {
			    "command": "ChangeResourceRecordSets",
			    "input": {
			      "ChangeBatch": {
			        "Changes": [
			          {
			            "Action": "UPSERT",
			            "ResourceRecordSet": {
			              "Name": "gone.example.com.",
			              "ResourceRecords": [
			                {
			                  "Value": "192.0.2.6",
			                },
			              ],
			              "TTL": 300,
			              "Type": "A",
			            },
			          },
			        ],
			      },
			      "HostedZoneId": "Z1",
			    },
			  },
			]
		`);

		expect(
			await failure({
				kind: "updateRecord",
				zoneId: "Z1",
				recordId: "no-separator",
				record: { type: "A", name: "x.example.com", content: "192.0.2.1" },
			}),
		).toBe('Invalid Route53 record id: "no-separator"');
	});

	test("delete removes the exact set it finds", async () => {
		const existing = {
			Name: "www.example.com.",
			Type: "A",
			TTL: 60,
			ResourceRecords: [{ Value: "192.0.2.1" }],
		};
		found([existing]);
		expect(
			await run({
				kind: "deleteRecord",
				zoneId: "Z1",
				recordId: "A:www.example.com",
			}),
		).toBeNull();
		expect(changes()).toEqual([
			{
				HostedZoneId: "Z1",
				ChangeBatch: {
					Changes: [{ Action: "DELETE", ResourceRecordSet: existing }],
				},
			},
		]);

		aws.sent.length = 0;
		const missing = {
			kind: "deleteRecord" as const,
			zoneId: "Z1",
			recordId: "AAAA:www.example.com",
		};
		expect(await failure(missing)).toBe(
			'Route53: record "www.example.com" (AAAA) not found',
		);
		found([]);
		expect(await failure(missing)).toBe(
			'Route53: record "www.example.com" (AAAA) not found',
		);
		expect(await failure({ ...missing, recordId: "bad" })).toBe(
			'Invalid Route53 record id: "bad"',
		);
		expect(changes()).toEqual([]);
	});

	test("an SDK failure is reported with its message", async () => {
		aws.answer = () => {
			throw new Error("The security token included in the request is invalid");
		};
		for (const op of [
			{ kind: "testConnection" },
			{ kind: "listZones" },
			{ kind: "listRecords", zoneId: "Z1" },
		] as const) {
			expect(await failure(op)).toBe(
				"The security token included in the request is invalid",
			);
		}
		aws.answer = () => {
			throw "not an error object";
		};
		expect(await failure({ kind: "testConnection" })).toBe(
			"not an error object",
		);
	});
});

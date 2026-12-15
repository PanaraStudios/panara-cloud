import { EventEmitter } from "node:events";
import { connect } from "node:net";
import { describe, expect, test } from "vitest";
import WebSocket from "ws";
import { quote } from "../lib/shell";
import {
	type AccessLogEntry,
	hourlyCounts,
	parseAccessLog,
	parseQuery,
	queryAccessLog,
} from "./accessLog";
import { LiveConnection } from "./connection";
import {
	decodeWriteContent,
	deleteContainerPath,
	deleteVolumePath,
	encodeContent,
	MAX_WRITE_BYTES,
	normalizePath,
	parseListing,
	writeContainerFile,
	writeVolumeFile,
} from "./files";
import {
	metricsPath,
	monitoringImage,
	monitoringServiceSpec,
	outdatedMonitoring,
} from "./monitoring";
import { labelFilters, labelsAllow } from "./ownership";
import { parseClientMessage, type Redeemed } from "./protocol";
import {
	containerOptions,
	execScript,
	lifetimeCommand,
	startSandbox,
	validateEnv,
} from "./sandbox";
import { startLiveServer } from "./server";
import {
	allStatsCommand,
	eventsCommand,
	logsCommand,
	parseHostStats,
	parseStatsLines,
	startEvents,
} from "./streams";
import { packEntry, readFirstEntry } from "./tar";

describe("protocol", () => {
	test("parses control messages and treats other text as keystrokes", () => {
		expect(
			parseClientMessage('{"type":"resize","cols":120,"rows":40}', false),
		).toEqual({
			type: "resize",
			cols: 120,
			rows: 40,
		});
		expect(
			parseClientMessage('{"type":"resize","cols":0,"rows":40}', false),
		).toBeNull();
		expect(parseClientMessage("ls -la\r", false)).toEqual({
			type: "input",
			data: "ls -la\r",
		});
		expect(parseClientMessage("{not json", false)).toEqual({
			type: "input",
			data: "{not json",
		});
		expect(
			parseClientMessage('{"type":"exec","id":"1","cmd":"echo"}', false),
		).toEqual({
			type: "request",
			id: "1",
			op: "exec",
			payload: { cmd: "echo" },
		});
		expect(parseClientMessage(Buffer.from('{"type":"x"}'), true)).toEqual({
			type: "input",
			data: '{"type":"x"}',
		});
	});
});

describe("commands", () => {
	const logs = {
		kind: "containerLogs" as const,
		scope: { type: "host" as const, organizationId: "o" },
		containerId: "app-1",
		runType: "native" as const,
		tail: 100,
		since: "all",
		timestamps: true,
	};

	test("logs quote every value", () => {
		expect(logsCommand(logs)).toBe(
			"docker container logs --timestamps --tail 100 --follow app-1 2>&1",
		);
		expect(
			logsCommand({
				...logs,
				runType: "swarm",
				since: "5m",
				search: "a'$(id)",
				timestamps: false,
			}),
		).toBe(
			`docker service logs --raw --tail 100 --since 5m --follow app-1 2>&1 | grep --line-buffered -iF -- "a'\\$(id)"`,
		);
	});

	test("events are filtered by the restriction's labels", () => {
		expect(eventsCommand(null)).toBe("docker events --format '{{json .}}'");
		expect(eventsCommand({ organizationId: "org1", serviceId: "svc" })).toBe(
			"docker events --format '{{json .}}' --filter label\\=panara-cloud.organization\\=org1 --filter label\\=panara-cloud.service.id\\=svc",
		);
	});

	test("sandbox exec passes env through a heredoc, not the command line", () => {
		const script = execScript(
			"abc",
			{
				cmd: "echo $SECRET",
				env: { SECRET: "s3cr3t" },
				user: "1000:1000",
				cwd: "/home/user",
			},
			"marker",
		);
		const [first] = script.split("\n");
		expect(first).toContain(
			"docker exec --env-file /dev/fd/3 -w /home/user -u 1000\\:1000 abc",
		);
		expect(first).not.toContain("s3cr3t");
		expect(script).toContain("\nSECRET=s3cr3t\nPANARA_CLOUD_EXEC_ID=marker\n");
		expect(() => validateEnv({ "BAD-KEY": "x" })).toThrow(
			/Invalid environment/,
		);
		expect(() => validateEnv({ OK: "a\nb" })).toThrow(/Invalid environment/);
	});

	test("sandbox containers are locked down and self-expire", () => {
		const options = containerOptions({
			sandboxId: "sb1",
			organizationId: "org1",
			image: "alpine:3.20",
			cpu: 0.5,
			memoryMb: 256,
			pidsLimit: 64,
			networkMode: "isolated",
			env: "A=1\n# comment\nB=2",
			workdir: "/home/user",
			timeoutMs: 30_000,
			deadlineAt: 2_000_000_000_000,
			runtime: null,
		});
		expect(options.name).toBe("panara-cloud-sandbox-sb1");
		expect(options.Env).toEqual(["HOME=/home/user", "A=1", "B=2"]);
		expect(options.HostConfig).toMatchObject({
			CapDrop: ["ALL"],
			SecurityOpt: ["no-new-privileges"],
			NanoCpus: 500_000_000,
			PidsLimit: 64,
			AutoRemove: true,
			NetworkMode: "panara-cloud-sandboxes-isolated",
		});
		expect(options.Labels).toMatchObject({
			"panara-cloud.organization": "org1",
			"panara-cloud.sandbox.id": "sb1",
			// The sandbox runs an image its user chose, labels and all.
			"traefik.enable": "false",
		});
		const [, , script] = lifetimeCommand(2_000_000_000_000, 30_000);
		expect(script).toContain("echo 30 2>/dev/null > /.panara-cloud/timeout");
		expect(script).toContain("exec sleep $(( 2000000000 - $(date +%s) ))");
	});

	test("monitoring service port is never public", () => {
		const remote = monitoringServiceSpec({
			isLocal: false,
			port: 4500,
			metricsConfig: { a: 1 },
		});
		expect(remote.TaskTemplate).toMatchObject({
			Networks: [{ Target: "host" }],
			ContainerSpec: {
				Env: expect.arrayContaining(["MONITORING_LISTEN_HOST=127.0.0.1"]),
			},
		});
		expect(remote.EndpointSpec).toBeUndefined();
		const local = monitoringServiceSpec({
			isLocal: true,
			port: 4500,
			metricsConfig: {},
			publish: false,
		});
		expect(local.EndpointSpec).toBeUndefined();
		expect(local.TaskTemplate).toMatchObject({
			Networks: [{ Target: "panara-cloud-network" }],
			ContainerSpec: { Image: monitoringImage() },
		});
		const devAgent = monitoringServiceSpec({
			isLocal: true,
			port: 4500,
			metricsConfig: {},
			publish: true,
		});
		expect(devAgent.EndpointSpec?.Ports?.[0]).toMatchObject({
			PublishedPort: 4500,
			PublishMode: "host",
		});
		expect(metricsPath(50, null)).toBe("/metrics?limit=50");
		expect(metricsPath(10, "my app")).toBe(
			"/metrics/containers?limit=10&appName=my%20app",
		);
	});
});

describe("monitoring reconcile", () => {
	const config = { server: { port: 4600, token: "t" } };
	const running = (image: string) =>
		monitoringServiceSpec({
			isLocal: true,
			port: 4600,
			metricsConfig: config,
			image,
		}) as Parameters<typeof outdatedMonitoring>[0] & object;

	test("a collector on the expected image and layout is left alone", () => {
		const spec = running("reg/panara-cloud-monitoring:1.4.2");
		spec.TaskTemplate = {
			...spec.TaskTemplate,
			ContainerSpec: {
				...spec.TaskTemplate?.ContainerSpec,
				Image: "reg/panara-cloud-monitoring:1.4.2@sha256:abc",
			},
		};
		expect(
			outdatedMonitoring(spec, "reg/panara-cloud-monitoring:1.4.2"),
		).toBeNull();
	});

	test("an older image or layout is redeployed with its settings", () => {
		expect(
			outdatedMonitoring(
				running("reg/panara-cloud-monitoring:1.4.1"),
				"reg/panara-cloud-monitoring:1.4.2",
			),
		).toEqual({ port: 4600, metricsConfig: config });
		const oldLayout = running("reg/panara-cloud-monitoring:1.4.2");
		oldLayout.Labels = { "panara-cloud": "true" };
		expect(
			outdatedMonitoring(oldLayout, "reg/panara-cloud-monitoring:1.4.2"),
		).toEqual({ port: 4600, metricsConfig: config });
	});

	test("a collector without a readable config is not touched", () => {
		expect(outdatedMonitoring(undefined, "x:1")).toBeNull();
		expect(
			outdatedMonitoring(
				{ TaskTemplate: { ContainerSpec: { Image: "x:0", Env: ["A=1"] } } },
				"x:1",
			),
		).toBeNull();
	});
});

describe("monitoring image", () => {
	test("defaults to Panara Cloud's own image", () => {
		expect(monitoringImage({})).toBe(
			"ghcr.io/panarastudios/panara-cloud-monitoring:latest",
		);
		expect(monitoringImage({ PANARA_CLOUD_VERSION: "0.0.0-dev" })).toBe(
			"ghcr.io/panarastudios/panara-cloud-monitoring:latest",
		);
	});

	test("follows the panel's release version or channel", () => {
		expect(monitoringImage({ PANARA_CLOUD_VERSION: "1.4.2" })).toBe(
			"ghcr.io/panarastudios/panara-cloud-monitoring:1.4.2",
		);
		expect(
			monitoringImage({
				PANARA_CLOUD_VERSION: "1.4.2-canary.abc1234",
				PANARA_CLOUD_RELEASE_TAG: "canary",
			}),
		).toBe("ghcr.io/panarastudios/panara-cloud-monitoring:canary");
	});

	test("uses the panel's registry and owner", () => {
		expect(
			monitoringImage({
				PANARA_CLOUD_REGISTRY: "registry.example.com:5000/acme/",
				PANARA_CLOUD_VERSION: "2.0.0",
			}),
		).toBe("registry.example.com:5000/acme/panara-cloud-monitoring:2.0.0");
		expect(
			monitoringImage({
				PANARA_CLOUD_IMAGES:
					"panara-cloud-web=ghcr.io/acme/panara-cloud-web,panara-cloud-agent=ghcr.io/acme/panara-cloud-agent:9.9.9",
				PANARA_CLOUD_VERSION: "2.0.0",
			}),
		).toBe("ghcr.io/acme/panara-cloud-monitoring:2.0.0");
		expect(
			monitoringImage({ PANARA_CLOUD_IMAGES: "web=acme/custom-web" }),
		).toBe("ghcr.io/panarastudios/panara-cloud-monitoring:latest");
	});

	test("an explicit image wins; with a tag or digest it is used as is", () => {
		expect(
			monitoringImage({
				PANARA_CLOUD_MONITORING_IMAGE: "localhost:5000/mon",
				PANARA_CLOUD_REGISTRY: "ghcr.io/acme",
				PANARA_CLOUD_VERSION: "3.1.0",
			}),
		).toBe("localhost:5000/mon:3.1.0");
		expect(
			monitoringImage({
				PANARA_CLOUD_MONITORING_IMAGE: "acme/mon:pinned",
				PANARA_CLOUD_VERSION: "3.1.0",
			}),
		).toBe("acme/mon:pinned");
		expect(
			monitoringImage({ PANARA_CLOUD_MONITORING_IMAGE: "acme/mon@sha256:abc" }),
		).toBe("acme/mon@sha256:abc");
	});
});

describe("ownership", () => {
	const labels = {
		"panara-cloud.organization": "org1",
		"panara-cloud.service.id": "svc1",
	};
	test("restricted sessions only reach labelled containers", () => {
		expect(labelsAllow(null, null)).toBe(true);
		expect(labelsAllow(labels, { organizationId: "org1" })).toBe(true);
		expect(
			labelsAllow(labels, { organizationId: "org1", serviceId: "svc1" }),
		).toBe(true);
		expect(
			labelsAllow(labels, { organizationId: "org1", serviceId: "svc2" }),
		).toBe(false);
		expect(labelsAllow(labels, { organizationId: "org2" })).toBe(false);
		expect(labelsAllow(null, { organizationId: "org1" })).toBe(false);
		expect(labelsAllow({}, { organizationId: "org1" })).toBe(false);
		const sandbox = {
			"panara-cloud.organization": "org1",
			"panara-cloud.sandbox": "true",
		};
		expect(labelsAllow(sandbox, { organizationId: "org1" })).toBe(false);
		expect(labelsAllow(sandbox, null)).toBe(true);
		expect(labelFilters(null)).toEqual([]);
	});
});

describe("files", () => {
	test("tar round trip", () => {
		const tar = packEntry({
			name: "hello.txt",
			type: "file",
			content: Buffer.from("hi\n"),
			uid: 1000,
			gid: 1000,
		});
		expect(tar.length % 512).toBe(0);
		expect(readFirstEntry(tar)).toMatchObject({
			name: "hello.txt",
			type: "file",
			size: 3,
			mode: 0o644,
		});
		expect(readFirstEntry(tar)?.content.toString()).toBe("hi\n");
		expect(
			readFirstEntry(packEntry({ name: "dir", type: "directory" })),
		).toMatchObject({
			name: "dir/",
			type: "directory",
		});
	});

	test("parses stat and ls listings", () => {
		expect(
			parseListing(
				"regular file\t12\t1700000000\t644\t/app/b.txt\ndirectory\t4096\t1700000000\t755\t/app/a\n",
			),
		).toEqual([
			{
				name: "a",
				type: "directory",
				size: 4096,
				mode: "755",
				modifiedAt: "2023-11-14T22:13:20.000Z",
			},
			{
				name: "b.txt",
				type: "file",
				size: 12,
				mode: "644",
				modifiedAt: "2023-11-14T22:13:20.000Z",
			},
		]);
		expect(
			parseListing("__LS__\nz\ny/\n").map((e) => [e.name, e.type]),
		).toEqual([
			["y", "directory"],
			["z", "file"],
		]);
	});

	test("paths and content encoding", () => {
		expect(normalizePath("/a/../b//c")).toBe("/b/c");
		expect(() => normalizePath("relative")).toThrow(/absolute/);
		expect(encodeContent(Buffer.from("text"))).toEqual({
			encoding: "utf8",
			content: "text",
		});
		expect(encodeContent(Buffer.from([0, 255]))).toEqual({
			encoding: "base64",
			content: "AP8=",
		});
	});
});

type Ran = { command: string; input?: string | Buffer };

const fakeConn = (code = 0, stderr = "") => {
	const ran: Ran[] = [];
	const conn = {
		run: async (command: string, options: { input?: string | Buffer } = {}) => {
			ran.push({ command, input: options.input });
			return { code, stdout: "", stderr };
		},
	} as unknown as LiveConnection;
	return { conn, ran };
};

describe("file changes", () => {
	test("decodes utf8 and base64 content within the size limit", () => {
		expect(decodeWriteContent("hi", undefined).toString()).toBe("hi");
		expect(decodeWriteContent("aGk=", "base64").toString()).toBe("hi");
		expect(() => decodeWriteContent(42, "utf8")).toThrow(/string/);
		expect(() =>
			decodeWriteContent("a".repeat(MAX_WRITE_BYTES + 1), "utf8"),
		).toThrow(/limit/);
	});

	test("writes a container file through docker cp of a tar archive", async () => {
		const { conn, ran } = fakeConn();
		await expect(
			writeContainerFile(conn, "abc123", "/app/conf/a.txt", Buffer.from("x")),
		).resolves.toEqual({ path: "/app/conf/a.txt", size: 1 });
		expect(ran[0]?.command).toBe(
			`base64 -d | docker cp - ${quote("abc123:/app/conf")}`,
		);
		const tar = Buffer.from(String(ran[0]?.input), "base64");
		expect(readFirstEntry(tar)).toMatchObject({ name: "a.txt", size: 1 });
	});

	test("deletes paths but never the root", async () => {
		const { conn, ran } = fakeConn();
		await deleteContainerPath(conn, "abc123", "/tmp/x y");
		expect(ran[0]?.command).toBe(
			`docker exec ${quote("abc123")} rm -rf -- ${quote("/tmp/x y")}`,
		);
		await expect(deleteContainerPath(conn, "abc123", "/")).rejects.toThrow(
			/file/,
		);
		await deleteVolumePath(conn, "data", "/old");
		expect(ran[1]?.command).toContain(`-v ${quote("data:/v")} `);
		expect(ran[1]?.command).toContain(quote("/v/old"));
	});

	test("volume writes mount the volume writable and pipe the content", async () => {
		const { conn, ran } = fakeConn();
		await writeVolumeFile(conn, "data", "/a/b.txt", Buffer.from("hi"));
		expect(ran[0]?.command).toContain("docker run --rm -i ");
		expect(ran[0]?.command).toContain(`-v ${quote("data:/v")} `);
		expect(ran[0]?.input).toBe("aGk=");
	});

	test("reports the failure reason", async () => {
		const { conn } = fakeConn(1, "Error: No such container: abc\n");
		await expect(
			writeContainerFile(conn, "abc", "/a", Buffer.from("x")),
		).rejects.toThrow("Error: No such container: abc");
	});
});

describe("all-container stats", () => {
	test("filters by the session's labels", () => {
		expect(allStatsCommand(null)).toBe(
			`ids=$(docker ps -q); [ -z "$ids" ] || docker stats --no-stream --format '{{json .}}' $ids`,
		);
		expect(allStatsCommand({ organizationId: "org1" })).toContain(
			`docker ps -q --filter ${quote("label=panara-cloud.organization=org1")})`,
		);
	});

	test("parses one JSON row per line", () => {
		expect(
			parseStatsLines('{"Name":"a","CPUPerc":"1%"}\nwarning\n{"Name":"b"}\n'),
		).toEqual([{ Name: "a", CPUPerc: "1%" }, { Name: "b" }]);
	});
});

describe("host stats", () => {
	test("computes CPU from successive samples", () => {
		const text = (user: number, idle: number) =>
			[
				`cpu  ${user} 0 0 ${idle} 0 0 0 0 0 0`,
				"MemTotal:       1000 kB\nMemFree:  100 kB\nMemAvailable:    400 kB",
				"Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 100 40 60 40% /",
				"0.50 0.40 0.30 1/100 1234",
			].join("\n---\n");
		const first = parseHostStats(text(100, 900), null);
		expect(first.stats.cpuPercent).toBeNull();
		const second = parseHostStats(text(150, 950), first.sample);
		expect(second.stats).toMatchObject({
			cpuPercent: 50,
			memoryTotal: 1024000,
			memoryUsed: 614400,
			memoryPercent: 60,
			diskTotal: 102400,
			diskUsed: 40960,
			load: [0.5, 0.4, 0.3],
		});
	});
});

const entry = (overrides: Partial<AccessLogEntry>): string =>
	JSON.stringify({
		StartUTC: "2026-11-17T10:15:00Z",
		DownstreamStatus: 200,
		RequestHost: "app.example.com",
		RequestPath: "/",
		RequestMethod: "GET",
		ServiceName: "app@docker",
		...overrides,
	});

describe("access log", () => {
	const raw = [
		entry({ RequestPath: "/a", StartUTC: "2026-11-17T10:15:00Z" }),
		entry({
			DownstreamStatus: 404,
			RequestPath: "/missing",
			StartUTC: "2026-11-17T11:01:00Z",
		}),
		entry({
			ClientHost: "203.0.113.9",
			DownstreamStatus: 502,
			RequestHost: "api.example.com",
			StartUTC: "2026-11-17T11:30:00Z",
		}),
		entry({ ServiceName: "panara-cloud-service-app@file" }),
		"not json",
		"{broken",
	].join("\n");

	test("parses, filters, sorts and paginates", () => {
		const entries = parseAccessLog(raw);
		expect(entries).toHaveLength(3);
		const all = queryAccessLog(entries, {
			page: { pageIndex: 0, pageSize: 2 },
		});
		expect(all.totalCount).toBe(3);
		expect(all.data.map((e) => e.StartUTC)).toEqual([
			"2026-11-17T11:30:00Z",
			"2026-11-17T11:01:00Z",
		]);
		expect(
			queryAccessLog(entries, { page: { pageIndex: 1, pageSize: 2 } }).data,
		).toHaveLength(1);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				status: ["client", "server"],
			}).totalCount,
		).toBe(2);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				host: "API.",
			}).totalCount,
		).toBe(1);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				path: "/miss",
			}).totalCount,
		).toBe(1);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				dateRange: { start: "2026-11-17T11:00:00Z" },
			}).totalCount,
		).toBe(2);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				client: "203.0.113.9",
			}).data.map((e) => e.StartUTC),
		).toEqual(["2026-11-17T11:30:00Z"]);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				client: "203.0.113",
			}).totalCount,
		).toBe(0);
		expect(
			queryAccessLog(entries, {
				page: { pageIndex: 0, pageSize: 10 },
				sort: { id: "StartUTC", desc: false },
				dateRange: { start: "2026-11-17T11:01:00Z" },
			}).data.map((e) => e.StartUTC),
		).toEqual(["2026-11-17T11:01:00Z", "2026-11-17T11:30:00Z"]);
		expect(hourlyCounts(entries)).toEqual([
			{ hour: "2026-11-17T10:00:00Z", count: 1 },
			{ hour: "2026-11-17T11:00:00Z", count: 2 },
		]);
	});

	test("query parsing drops unknown values", () => {
		expect(
			parseQuery({
				page: { pageIndex: 2, pageSize: 25 },
				status: ["server", "bogus"],
				sort: { id: "x y" },
				client: "203.0.113.9",
			}),
		).toMatchObject({
			page: { pageIndex: 2, pageSize: 25 },
			status: ["server"],
			sort: undefined,
			client: "203.0.113.9",
		});
	});
});

const redeemedFor = (
	sessionId: string,
	request: Redeemed["request"],
	more: Partial<Redeemed> = {},
): Redeemed => ({
	sessionId: sessionId as Redeemed["sessionId"],
	organizationId: "org1",
	userId: "u1",
	byApiKey: false,
	request,
	restriction: null,
	target: { type: "local" },
	extra: { type: "none" },
	...more,
});

const connectClient = (port: number, token: string) =>
	new Promise<{
		ws: WebSocket;
		messages: unknown[];
		closed: Promise<{ code: number; reason: string }>;
	}>((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/live?token=${token}`);
		const messages: unknown[] = [];
		const closed = new Promise<{ code: number; reason: string }>((done) =>
			ws.on("close", (code, reason) =>
				done({ code, reason: reason.toString() }),
			),
		);
		ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
		ws.on("open", () => resolve({ ws, messages, closed }));
		ws.on("unexpected-response", (_req, res) =>
			reject(new Error(`HTTP ${res.statusCode}`)),
		);
		ws.on("error", reject);
	});

const waitFor = async (check: () => boolean, ms = 3000) => {
	const start = Date.now();
	while (!check()) {
		if (Date.now() - start > ms) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 10));
	}
};

describe("live server", () => {
	const setupServer = (
		options: {
			idleMs?: number;
			redeemGate?: Promise<void>;
			// How many reports fail before one gets through.
			reportFailures?: number;
			reportRetryMs?: number;
		} = {},
	) => {
		const closed: [string, string][] = [];
		const reports = { attempts: 0 };
		const tokens = new Map<string, Redeemed>([
			[
				"access-token-0123456789",
				redeemedFor("s1", { kind: "accessLog", organizationId: "org1" }),
			],
			[
				"access-token-abcdefghij",
				redeemedFor("s2", { kind: "accessLog", organizationId: "org1" }),
			],
			[
				"key-access-token-012345",
				redeemedFor(
					"k1",
					{ kind: "accessLog", organizationId: "org1" },
					{ byApiKey: true },
				),
			],
			[
				"key-sandbox-token-01234",
				redeemedFor(
					"k2",
					{ kind: "sandbox", sandboxId: "sb1" as never },
					{
						byApiKey: true,
						extra: {
							type: "sandbox",
							sandboxId: "sb1" as never,
							containerId: "c0ffee",
							user: "1000:1000",
							workdir: "/home/user",
						},
					},
				),
			],
		]);
		const server = startLiveServer({
			port: 0,
			host: "127.0.0.1",
			idleMs: options.idleMs,
			redeem: async (token) => {
				await options.redeemGate;
				const redeemed = tokens.get(token);
				if (!redeemed) throw new Error("Invalid or used token");
				tokens.delete(token);
				return redeemed;
			},
			reportClosed: async (sessionId, reason) => {
				reports.attempts += 1;
				if (reports.attempts <= (options.reportFailures ?? 0)) {
					throw new Error("backend unavailable");
				}
				closed.push([sessionId, reason]);
			},
			reportRetryMs: options.reportRetryMs ?? 5,
			services: { touchSandbox: async () => true, sandboxGone: async () => {} },
			openConnection: LiveConnection.open,
		});
		return { server, closed, reports };
	};

	test("rejects bad tokens before upgrading and tokens are single-use", async () => {
		const { server } = setupServer();
		const port = await server.listening;
		await expect(connectClient(port, "nope")).rejects.toThrow(/HTTP 401/);
		const { ws } = await connectClient(port, "access-token-0123456789");
		ws.close();
		await expect(
			connectClient(port, "access-token-0123456789"),
		).rejects.toThrow(/HTTP 401/);
		await server.close();
	});

	test("serves requests, then a kill closes the stream and is reported", async () => {
		const { server, closed } = setupServer();
		const port = await server.listening;
		const client = await connectClient(port, "access-token-0123456789");
		client.ws.send(
			JSON.stringify({
				type: "query",
				id: "q1",
				page: { pageIndex: 0, pageSize: 10 },
			}),
		);
		await waitFor(() =>
			client.messages.some((m) => (m as { type: string }).type === "result"),
		);
		expect(client.messages[0]).toEqual({
			type: "ready",
			sessionId: "s1",
			kind: "accessLog",
		});
		expect(client.messages[1]).toEqual({
			type: "result",
			id: "q1",
			ok: true,
			data: { data: [], totalCount: 0 },
		});
		server.kill("s1");
		expect(await client.closed).toEqual({ code: 4009, reason: "Killed" });
		await waitFor(() => closed.length === 1);
		expect(closed).toEqual([["s1", "Killed"]]);
		await server.close();
	});

	test("a redeemed session whose handshake ws refuses is reported closed", async () => {
		const { server, closed } = setupServer();
		const port = await server.listening;
		const socket = connect(port, "127.0.0.1");
		let reply = "";
		socket.on("data", (data) => {
			reply += data.toString();
		});
		const ended = new Promise((done) => socket.once("close", done));
		// No Sec-WebSocket-Key.
		socket.write(
			"GET /live?token=access-token-0123456789 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\r\n",
		);
		await ended;
		expect(reply).toMatch(/^HTTP\/1\.1 400 /);
		await waitFor(() => closed.length === 1);
		expect(closed).toEqual([["s1", "handshake failed"]]);
		expect(server.sessionCount()).toBe(0);
		await server.close();
	});

	test("a kill for a session that is not a stream here is reported closed", async () => {
		const { server, closed } = setupServer();
		await server.listening;
		server.kill("s9");
		await waitFor(() => closed.length === 1);
		expect(closed).toEqual([["s9", "Killed"]]);
		await server.close();
	});

	// A report that is dropped leaves the session open in the backend until
	// the agent restarts.
	test("a report the backend refuses is tried again, a bounded number of times", async () => {
		const failedHandshake = async (port: number) => {
			const socket = connect(port, "127.0.0.1");
			socket.on("data", () => {});
			const ended = new Promise((done) => socket.once("close", done));
			socket.write(
				"GET /live?token=access-token-0123456789 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n\r\n",
			);
			await ended;
		};
		const recovering = setupServer({ reportFailures: 2 });
		await failedHandshake(await recovering.server.listening);
		await waitFor(() => recovering.closed.length === 1);
		expect(recovering.closed).toEqual([["s1", "handshake failed"]]);
		expect(recovering.reports.attempts).toBe(3);
		await recovering.server.close();

		const down = setupServer({ reportFailures: Number.POSITIVE_INFINITY });
		await down.server.listening;
		down.server.kill("s9");
		await waitFor(() => down.reports.attempts === 4);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(down.reports.attempts).toBe(4);
		await down.server.close();

		// A server that is closing reports once and does not wait to retry.
		const closing = setupServer({ reportFailures: Number.POSITIVE_INFINITY });
		await closing.server.listening;
		closing.server.kill("s9");
		await closing.server.close();
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(closing.reports.attempts).toBe(1);

		// Nor does a retry that was already waiting when it closed.
		const waiting = setupServer({
			reportFailures: Number.POSITIVE_INFINITY,
			reportRetryMs: 150,
		});
		await waiting.server.listening;
		waiting.server.kill("s9");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(waiting.reports.attempts).toBe(1);
		await waiting.server.close();
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(waiting.reports.attempts).toBe(1);
	});

	test("a session killed while its token is being redeemed never starts", async () => {
		let open = () => {};
		const redeemGate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const { server, closed } = setupServer({ redeemGate });
		const port = await server.listening;
		const client = connectClient(port, "access-token-0123456789");
		server.kill("s1");
		open();
		await expect(client).rejects.toThrow(/HTTP 401/);
		expect(closed).toEqual([["s1", "Killed"]]);
		expect(server.sessionCount()).toBe(0);
		await server.close();
	});

	test("an API key gets a sandbox session and nothing else", async () => {
		const { server, closed } = setupServer();
		const port = await server.listening;
		await expect(
			connectClient(port, "key-access-token-012345"),
		).rejects.toThrow(/HTTP 403/);
		await waitFor(() => closed.length === 1);
		expect(closed).toEqual([["k1", "refused: API key session"]]);
		expect(server.sessionCount()).toBe(0);

		const client = await connectClient(port, "key-sandbox-token-01234");
		await waitFor(() => client.messages.length === 1);
		expect(client.messages[0]).toEqual({
			type: "ready",
			sessionId: "k2",
			kind: "sandbox",
		});
		// Keystrokes and operations other than exec and files do nothing.
		client.ws.send("id\r");
		client.ws.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
		client.ws.send(JSON.stringify({ type: "query", id: "q1" }));
		await waitFor(() => client.messages.length === 2);
		expect(client.messages[1]).toEqual({
			type: "result",
			id: "q1",
			ok: false,
			error: "Unknown operation: query",
		});
		client.ws.close();
		await server.close();
	});

	test("interactive sessions close when idle", async () => {
		const { server, closed } = setupServer({ idleMs: 100 });
		const port = await server.listening;
		const client = await connectClient(port, "access-token-abcdefghij");
		expect(await client.closed).toEqual({ code: 4008, reason: "Idle timeout" });
		await waitFor(() => closed.length === 1);
		expect(closed[0]).toEqual(["s2", "Idle timeout"]);
		await server.close();
	});
});

describe("the Docker events stream", () => {
	// The host of a live session can be a server its organization controls.
	test("a line that never ends is dropped once, with a notice, and later events still arrive", async () => {
		const proc = Object.assign(new EventEmitter(), { kill: () => {} });
		const sent: unknown[] = [];
		await startEvents({
			redeemed: { request: {}, restriction: null },
			conn: { kind: "local", spawn: async () => proc },
			send: (message: unknown) => sent.push(message),
			close: () => {},
		} as never);
		const chunk = Buffer.from("x".repeat(32 * 1024));
		const one = Buffer.from("x");
		const started = performance.now();
		proc.emit("stdout", Buffer.from('{"Action":"start"}\nnot json\n'));
		for (let i = 0; i < 200; i++) proc.emit("stdout", chunk);
		for (let i = 0; i < 5000; i++) proc.emit("stdout", one);
		proc.emit("stdout", Buffer.from('\n{"Action":"die"}\n'));
		expect(performance.now() - started).toBeLessThan(2000);
		expect(sent).toEqual([
			{ type: "event", data: { Action: "start" } },
			{ type: "data", data: "not json\n" },
			{ type: "data", data: "[a line longer than 256 KiB was dropped]\n" },
			{ type: "event", data: { Action: "die" } },
		]);
	});
});

describe("sandbox session requests", () => {
	const sandboxSession = (touchSandbox: () => Promise<boolean | string>) => {
		const sent: unknown[] = [];
		const closes: string[] = [];
		const handler = startSandbox({
			redeemed: redeemedFor(
				"k2",
				{ kind: "sandbox", sandboxId: "sb1" as never },
				{
					byApiKey: true,
					extra: {
						type: "sandbox",
						sandboxId: "sb1" as never,
						containerId: "c0ffee",
						user: "1000:1000",
						workdir: "/home/user",
					},
				},
			),
			conn: {} as never,
			size: { cols: 80, rows: 24 },
			send: (message) => sent.push(message),
			close: (_code, reason) => closes.push(reason),
			services: { touchSandbox, sandboxGone: async () => {} },
			log: () => {},
		});
		return { handler, sent, closes };
	};
	const request = (id: string, payload: Record<string, unknown> = {}) => ({
		type: "request" as const,
		id,
		op: "query",
		payload,
	});

	test("a refused operation keeps the session open", async () => {
		const { handler, sent, closes } = sandboxSession(
			async () => "Rate limit exceeded; retry in 12s",
		);
		(await handler).onMessage?.(request("r1"));
		await waitFor(() => sent.length === 1);
		expect(sent[0]).toEqual({
			type: "result",
			id: "r1",
			ok: false,
			error: "Rate limit exceeded; retry in 12s",
		});
		expect(closes).toEqual([]);
	});

	test("requests beyond the queue's count or bytes are refused at once", async () => {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { handler, sent } = sandboxSession(async () => {
			await gate;
			return true;
		});
		const session = await handler;
		for (const id of ["r1", "r2", "r3", "r4", "r5"]) {
			session.onMessage?.(request(id));
		}
		expect(sent).toEqual([
			{
				type: "result",
				id: "r5",
				ok: false,
				error: "Busy: wait for earlier requests to finish",
			},
		]);
		release();
		await waitFor(() => sent.length === 5);
		const big = "x".repeat(20 * 1024 * 1024);
		session.onMessage?.(request("w1", { content: big }));
		session.onMessage?.(request("w2", { content: big }));
		await waitFor(() => sent.length === 7);
		expect(sent[5]).toMatchObject({ id: "w2", ok: false, error: /Busy/ });
		expect(sent[6]).toMatchObject({ id: "w1", ok: false });
	});

	test("requests still queued when the session closes don't run", async () => {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let touches = 0;
		const { handler, sent } = sandboxSession(async () => {
			touches += 1;
			await gate;
			return true;
		});
		const session = await handler;
		session.onMessage?.(request("r1"));
		session.onMessage?.(request("r2"));
		await waitFor(() => touches === 1);
		await session.dispose?.();
		release();
		await waitFor(() => sent.length === 2);
		expect(touches).toBe(1);
		expect(sent[1]).toEqual({
			type: "result",
			id: "r2",
			ok: false,
			error: "Session closed",
		});
	});
});

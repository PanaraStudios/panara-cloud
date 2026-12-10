import { describe, test } from "vitest";
import type { Host } from "../host/types";
import { goldenFile, recordingDocker } from "../testing/golden";
import {
	type CleanupScope,
	cleanupCommandsFor,
	createNetwork,
	dockerSafeExec,
} from "./docker";

const golden = goldenFile(`${__dirname}/dockerScripts.golden.json`);

const SCOPES: CleanupScope[] = [
	"containers",
	"images",
	"volumes",
	"builders",
	"system",
	"patches",
	"monitoring",
	"all",
];

describe("cleanup scripts", () => {
	for (const scope of SCOPES) {
		test(scope, () => {
			golden(`cleanup-${scope}`, cleanupCommandsFor(scope).join("\n#---\n"));
		});
	}

	test("waiting for an idle Docker", () => {
		golden("safe-exec", dockerSafeExec("echo 'run me'"));
	});
});

describe("createNetwork", () => {
	const create = async (
		network: Parameters<typeof createNetwork>[1],
		existing = false,
	) => {
		const docker = recordingDocker((call) => {
			if (call === "getNetwork(edge).inspect") {
				return existing ? { Id: "net-old" } : new Error("missing");
			}
			if (call === "createNetwork") return { id: "net-new" };
			return undefined;
		});
		const host = { docker: () => docker.docker } as unknown as Host;
		const id = await createNetwork(host, network);
		return { id, calls: docker.calls };
	};

	const base = {
		name: "edge",
		driver: "overlay" as const,
		internal: false,
		attachable: true,
		enableIPv4: true,
		enableIPv6: false,
	};

	test("request bodies", async () => {
		golden("network-plain", await create(base));
		golden(
			"network-full",
			await create({
				...base,
				driver: "bridge",
				internal: true,
				enableIPv6: true,
				mtu: 1400,
				ipam: {
					driver: "",
					config: [
						{ subnet: "10.9.0.0/24", gateway: "10.9.0.1" },
						{ subnet: "fd00::/64", ipRange: "fd00::/80" },
					],
				},
			}),
		);
		golden(
			"network-ipam-empty",
			await create({ ...base, mtu: 0, ipam: { driver: "custom", config: [] } }),
		);
		golden("network-existing", await create(base, true));
	});
});

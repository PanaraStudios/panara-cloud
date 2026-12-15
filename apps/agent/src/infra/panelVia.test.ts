import { expect, test } from "vitest";
import type { Host } from "../host/types";
import { dockerError, recordingDocker } from "../testing/golden";
import { ensurePanelVia, VIA_SECRET_ENV } from "./panelVia";
import {
	INTERNAL_HEADERS_PATH,
	MAIN_CONFIG_PATH,
	mainTraefikConfig,
	PANEL_CONFIG_PATH,
	panelRoutingConfig,
	toYaml,
	VIA_CONFIG_PATH,
	VIA_SECRET_PATH,
} from "./traefik/config";

const SECRET = "c".repeat(64);
const PANEL = {
	host: "panel.example.com",
	https: true,
	certificateType: "letsencrypt" as const,
};

const setup = (
	files: Record<string, string>,
	respond: (call: string) => unknown = () => undefined,
) => {
	const modes: Record<string, number | undefined> = {};
	const { docker, calls } = recordingDocker(respond);
	const host = {
		readFile: async (path: string) => files[path] ?? null,
		writeFile: async (path: string, content: string, mode?: number) => {
			files[path] = content;
			modes[path] = mode;
		},
		exec: async () => ({ code: 0, output: "" }),
		run: async () => "",
		docker: () => docker,
	} as unknown as Host;
	const lines: string[] = [];
	return {
		run: () => ensurePanelVia(host, "panara-cloud-web", (l) => lines.push(l)),
		calls,
		lines,
		modes,
	};
};

const webService = (env: string[]) => ({
	Version: { Index: 41 },
	Spec: {
		Name: "panara-cloud-web",
		TaskTemplate: {
			ContainerSpec: { Image: "web@sha256:abc", Env: env },
			ForceUpdate: 2,
		},
	},
});

test("an install updated from the panel gets a secret, the web service and the routing", async () => {
	const files: Record<string, string> = {
		[MAIN_CONFIG_PATH]: toYaml({ entryPoints: { web: { address: ":80" } } }),
		[PANEL_CONFIG_PATH]: toYaml(panelRoutingConfig(PANEL, [])),
	};
	const { run, calls, lines, modes } = setup(files, (call) =>
		call.endsWith(".inspect") ? webService(["PORT=3000"]) : undefined,
	);
	await run();
	const secret = files[VIA_SECRET_PATH] ?? "";
	expect(secret).toMatch(/^[0-9a-f]{64}$/);
	expect(modes[VIA_SECRET_PATH]).toBe(0o600);
	const update = calls.find((c) => c.call.endsWith(".update"));
	expect(update?.call).toBe("getService(panara-cloud-web).update");
	expect(update?.args[0]).toMatchObject({
		version: 41,
		TaskTemplate: {
			ContainerSpec: {
				Image: "web@sha256:abc",
				Env: ["PORT=3000", `${VIA_SECRET_ENV}=${secret}`],
			},
			ForceUpdate: 2,
		},
	});
	expect(files[VIA_CONFIG_PATH]).toContain(secret);
	expect(files[PANEL_CONFIG_PATH]).toContain("panara-cloud-via");
	expect(files[INTERNAL_HEADERS_PATH]).toContain("X-Panara-Via");
	expect(files[MAIN_CONFIG_PATH]).toContain("panara-cloud-strip-internal@file");
	expect(lines.join("\n")).not.toContain(secret);
});

test("an install that has it all is left alone", async () => {
	const files: Record<string, string> = {
		[VIA_SECRET_PATH]: SECRET,
		[MAIN_CONFIG_PATH]: toYaml(mainTraefikConfig(true)),
	};
	const { run, calls, lines } = setup(files, (call) =>
		call.endsWith(".inspect")
			? webService(["PORT=3000", `${VIA_SECRET_ENV}=${SECRET}`])
			: undefined,
	);
	await run();
	expect(files[VIA_SECRET_PATH]).toBe(SECRET);
	expect(calls.map((c) => c.call)).toEqual([
		"getService(panara-cloud-web).inspect",
	]);
	expect(lines).toEqual([]);
	expect(files[PANEL_CONFIG_PATH]).toBeUndefined();
});

test("a web service with another secret gets this one in its place", async () => {
	const files: Record<string, string> = { [VIA_SECRET_PATH]: SECRET };
	const { run, calls } = setup(files, (call) =>
		call.endsWith(".inspect")
			? webService([`${VIA_SECRET_ENV}=old`, "PORT=3000"])
			: undefined,
	);
	await run();
	const update = calls.find((c) => c.call.endsWith(".update"));
	expect(
		(
			update?.args[0] as {
				TaskTemplate: { ContainerSpec: { Env: string[] } };
			}
		).TaskTemplate.ContainerSpec.Env,
	).toEqual(["PORT=3000", `${VIA_SECRET_ENV}=${SECRET}`]);
});

test("a panel that is not a Swarm service is told what to set", async () => {
	const files: Record<string, string> = { [VIA_SECRET_PATH]: SECRET };
	const { run, lines } = setup(files, () => dockerError(404));
	await run();
	expect(lines.join("\n")).toContain(
		`set ${VIA_SECRET_ENV} on it to the contents of ${VIA_SECRET_PATH}`,
	);
});

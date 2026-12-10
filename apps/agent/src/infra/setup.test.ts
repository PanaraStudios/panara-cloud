import { expect, test } from "vitest";
import { goldenFile, recordingHost } from "../testing/golden";
import {
	auditScript,
	runSetupScript,
	setupScript,
	swarmRole,
	validateScript,
	validateServer,
} from "./setup";

const golden = goldenFile(`${__dirname}/setup.golden.json`);

test("setup scripts per server type", () => {
	golden("setup-deploy", setupScript({ serverType: "deploy" }));
	golden(
		"setup-deploy-public-advertised",
		setupScript({
			serverType: "deploy",
			advertiseAddr: "198.51.100.2; reboot",
			swarmPublic: true,
		}),
	);
	golden("setup-build", setupScript({ serverType: "build" }));
});

test("validation and audit scripts", () => {
	golden("validate-script", validateScript);
	golden("audit-script", auditScript);
});

test("running the setup streams its output", async () => {
	const { host, commands } = recordingHost();
	const onOutput = () => {};
	await runSetupScript(host, { serverType: "build" }, onOutput);
	expect(commands).toEqual([setupScript({ serverType: "build" })]);
});

test("validation results", async () => {
	const { host, commands } = recordingHost(() =>
		[
			"docker=28.5.0",
			"rclone=",
			"nixpacks=1.41.0",
			"railpack=0.15.4",
			"pack=0.40.11",
			"traefik=3.6.1",
			"swarm=active",
			"network=true",
			"mainDirectory=false",
			"privilegeMode=sudo",
			"dockerGroup=true",
			"  noise line",
		].join("\n"),
	);
	golden("validate-result", await validateServer(host));
	golden("validate-command", commands[0]);
	const bare = recordingHost(() => "privilegeMode=weird");
	golden("validate-result-empty", await validateServer(bare.host));
});

test("swarm role", async () => {
	const answers = ["active true", "active false", "inactive false", ""];
	const { host, commands } = recordingHost(() => answers.shift() ?? "");
	expect(await swarmRole(host)).toBe("manager");
	expect(await swarmRole(host)).toBe("worker");
	expect(await swarmRole(host)).toBe("inactive");
	expect(await swarmRole(host)).toBe("inactive");
	golden("swarm-role-command", commands[0]);
});

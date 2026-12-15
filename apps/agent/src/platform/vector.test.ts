import type Dockerode from "dockerode";
import { describe, expect, test } from "vitest";
import { type Host, HostCommandError } from "../host";
import {
	syncVectorConfig,
	VECTOR_IMAGE,
	vectorServiceSettings,
	vectorValidateCommand,
} from "./vector";

const pinned = `${VECTOR_IMAGE}@sha256:abc`;

// A host whose `docker run` (the validation) answers with `validation`.
const fakeHost = (validation: { code: number; output: string }) => {
	const commands: string[] = [];
	const docker = {
		getImage: () => ({
			inspect: async () => ({ RepoDigests: ["timberio/vector@sha256:abc"] }),
		}),
	} as unknown as Dockerode;
	const host = {
		run: async (command: string) => {
			commands.push(command);
			if (command.includes("docker run") && validation.code !== 0) {
				throw new HostCommandError(command, validation.code, validation.output);
			}
			return "";
		},
		exec: async (command: string) => {
			commands.push(command);
			return { code: 0, output: "" };
		},
		writeFile: async () => {},
		docker: () => docker,
	} as unknown as Host;
	return { host, commands };
};

describe("validating the Vector config", () => {
	test("goes through the same folder mount as the Vector service", () => {
		const command = vectorValidateCommand(
			"/etc/panara-cloud/vector",
			"vector.yaml.candidate.1a2b",
			pinned,
		);
		expect(command).toContain(
			"--mount type\\=bind\\,source\\=/etc/panara-cloud/vector\\,target\\=/etc/vector\\,readonly",
		);
		expect(command).not.toMatch(/ -v [^ ]*candidate/);
		expect(command).toContain(
			"vector validate --skip-healthchecks --config-yaml /etc/vector/vector.yaml.candidate.1a2b",
		);
		const service = vectorServiceSettings(pinned).TaskTemplate as {
			ContainerSpec: { Mounts: { Source: string; Target: string }[] };
		};
		expect(service.ContainerSpec.Mounts).toContainEqual(
			expect.objectContaining({
				Source: "/etc/panara-cloud/vector",
				Target: "/etc/vector",
			}),
		);
	});

	test("a valid config is moved into place", async () => {
		const { host, commands } = fakeHost({ code: 0, output: "" });
		await expect(syncVectorConfig(host, "sources: {}", [])).resolves.toBe(
			"/etc/panara-cloud/vector/vector.yaml",
		);
		const validate = commands.find((c) => c.includes("docker run"));
		expect(validate).toContain("timberio/vector");
		expect(validate).toContain("--mount");
		expect(commands.at(-1)).toMatch(/mv .*vector\.yaml\.candidate\.[0-9a-f]+/);
	});

	test("an invalid config is refused with Vector's words, secrets redacted", async () => {
		const { host, commands } = fakeHost({
			code: 78,
			output: 'x Input "nope" for sink "loki" doesn\'t match; token s3cret',
		});
		await expect(
			syncVectorConfig(host, "sources: {}", ["s3cret"]),
		).rejects.toThrow(
			'Generated Vector config failed validation, not applying it: x Input "nope" for sink "loki" doesn\'t match; token [redacted]',
		);
		expect(commands.at(-1)).toMatch(/rm -f .*candidate/);
		expect(commands.some((c) => c.includes(" mv "))).toBe(false);
	});

	test.each([
		'docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /etc/panara-cloud/vector',
		"panara-cloud-vector-config-not-visible-to-docker",
	])("a folder Docker can't see is explained: %s", async (output) => {
		const { host } = fakeHost({ code: 1, output });
		await expect(syncVectorConfig(host, "sources: {}", [])).rejects.toThrow(
			"Docker cannot see the Vector config written to /etc/panara-cloud/vector",
		);
	});
});

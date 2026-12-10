import type Dockerode from "dockerode";
import { describe, expect, it } from "vitest";
import { hostShellOptions, ownContainerId, removeHostShells } from "./terminal";

const ID = "251e67b09c667ce72b98c8bd14ec673b84dc8271d1151d3d6bfd62a8890f2f2e";

describe("ownContainerId", () => {
	it("reads the container from Docker's bind-mounted files", () => {
		const mountinfo = [
			"1 0 0:1 / / rw - overlay overlay rw",
			`2 1 8:1 /var/lib/docker/containers/${ID}/hostname /etc/hostname rw - ext4 /dev/sda1 rw`,
		].join("\n");
		expect(ownContainerId(mountinfo, "agent-host")).toBe(ID);
	});

	it("falls back to the hostname", () => {
		expect(ownContainerId("", "251e67b09c66")).toBe("251e67b09c66");
	});
});

describe("hostShellOptions", () => {
	const options = hostShellOptions("sha256:abc", "deploy");

	it("logs the user in on the host, not in the container", () => {
		expect(options.Entrypoint).toEqual(["nsenter"]);
		expect(options.Cmd).toEqual([
			"--target=1",
			"--mount",
			"--uts",
			"--ipc",
			"--net",
			"--pid",
			"--cgroup",
			"--",
			"su",
			"-l",
			"deploy",
		]);
		expect(options.HostConfig).toMatchObject({
			Privileged: true,
			PidMode: "host",
			NetworkMode: "none",
			AutoRemove: true,
		});
	});

	it("is an interactive terminal the agent can find again", () => {
		expect(options).toMatchObject({ Tty: true, OpenStdin: true });
		expect(options.Labels).toMatchObject({
			"panara-cloud.role": "host-terminal",
		});
	});
});

describe("removeHostShells", () => {
	it("removes only host shells", async () => {
		const removed: string[] = [];
		let filters: unknown;
		const docker = {
			listContainers: async (query: { filters: unknown }) => {
				filters = query.filters;
				return [{ Id: "a" }, { Id: "b" }];
			},
			getContainer: (id: string) => ({
				remove: async () => {
					removed.push(id);
					if (id === "b") throw new Error("already gone");
				},
			}),
		} as unknown as Dockerode;
		expect(await removeHostShells(docker)).toBe(2);
		expect(filters).toEqual({ label: ["panara-cloud.role=host-terminal"] });
		expect(removed).toEqual(["a", "b"]);
	});
});

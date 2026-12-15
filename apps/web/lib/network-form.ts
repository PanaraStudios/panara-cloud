import { z } from "zod";

// Only bridge and overlay can be created: "host"/"none" are Docker
// singletons and macvlan/ipvlan need driver options we don't expose.
export const NETWORK_DRIVERS = ["bridge", "overlay"] as const;

const ipamEntry = z.object({
	subnet: z.string(),
	ipRange: z.string(),
	gateway: z.string(),
});

export const networkSchema = z
	.object({
		name: z
			.string()
			.refine((value) => value.trim() !== "", "Enter a name for the network"),
		driver: z.enum(NETWORK_DRIVERS),
		internal: z.boolean(),
		attachable: z.boolean(),
		enableIPv4: z.boolean(),
		enableIPv6: z.boolean(),
		mtu: z
			.string()
			.refine(
				(value) =>
					value === "" ||
					(/^\d+$/.test(value) && +value >= 68 && +value <= 65535),
				"Use a number from 68 to 65535",
			),
		ipamDriver: z.string(),
		ipamConfig: z.array(ipamEntry),
	})
	.superRefine((input, ctx) => {
		if (!input.enableIPv4 && !input.enableIPv6) {
			ctx.addIssue({
				code: "custom",
				path: ["enableIPv4"],
				message: "Turn on IPv4, IPv6 or both",
			});
		}
		for (const [index, entry] of input.ipamConfig.entries()) {
			if (!entry.subnet && (entry.gateway || entry.ipRange)) {
				ctx.addIssue({
					code: "custom",
					path: ["ipamConfig", index, "subnet"],
					message: "Enter the subnet the gateway and range belong to",
				});
			}
		}
	});

export type NetworkFormValues = z.infer<typeof networkSchema>;

export const networkDefaults: NetworkFormValues = {
	name: "",
	driver: "bridge",
	internal: false,
	attachable: false,
	enableIPv4: true,
	enableIPv6: false,
	mtu: "",
	ipamDriver: "",
	ipamConfig: [],
};

/** Whether the address management part holds anything. */
export function usesIpam(
	values: Pick<NetworkFormValues, "ipamDriver" | "ipamConfig">,
) {
	return values.ipamDriver.trim() !== "" || values.ipamConfig.length > 0;
}

/** What `infra.networks.create` gets, besides the organization and server. */
export function networkInput(values: NetworkFormValues) {
	return {
		name: values.name,
		driver: values.driver,
		internal: values.internal,
		attachable: values.attachable,
		enableIPv4: values.enableIPv4,
		enableIPv6: values.enableIPv6,
		mtu: values.mtu ? Number(values.mtu) : undefined,
		ipamDriver: values.ipamDriver.trim() || undefined,
		ipamConfig: values.ipamConfig.map((entry) => ({
			subnet: entry.subnet || undefined,
			gateway: entry.gateway || undefined,
			ipRange: entry.ipRange || undefined,
		})),
	};
}

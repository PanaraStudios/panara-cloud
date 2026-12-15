import { z } from "zod";

/** The certificate form: plain strings for creating and editing. The stored
    private key is never sent back, so editing leaves it empty to keep it. */
export type CertificateFormValues = {
	name: string;
	certificateData: string;
	privateKey: string;
	serverId: string;
};

export function certificateDefaults(): CertificateFormValues {
	return { name: "", certificateData: "", privateKey: "", serverId: "" };
}

export function certificateValues(stored: {
	name: string;
	certificateData: string;
}): CertificateFormValues {
	return { ...certificateDefaults(), ...stored };
}

export function certificateSchema(creating: boolean) {
	return z.object({
		name: z.string().min(1, "Enter a name for the certificate"),
		certificateData: z
			.string()
			.min(1, "Paste the certificate, from its BEGIN line to its END line"),
		privateKey: creating
			? z.string().min(1, "Paste the private key that goes with it")
			: z.string(),
		serverId: z.string(),
	});
}

/** What create and update send: an empty private key keeps the saved one,
    and the Panara Cloud host is no server at all. */
export function certificateFields(values: CertificateFormValues) {
	return {
		name: values.name,
		certificateData: values.certificateData,
		privateKey: values.privateKey,
		serverId:
			values.serverId && values.serverId !== "local"
				? values.serverId
				: undefined,
	};
}

"use node";

import { ConvexError, v } from "convex/values";
import nodemailer from "nodemailer";
import { internalAction } from "../_generated/server";
import { assertAllowedHost, providerFetch } from "./lib/fetch";
import { checkedAddress } from "./lib/nodeConnect";

// A channel's webhook is sent from the Node runtime, where the connection is
// made to the address the outbound guard checked.
export const sendHttp = internalAction({
	args: {
		url: v.string(),
		method: v.string(),
		// Pairs: a header name may not be a valid Convex object key.
		headers: v.array(v.array(v.string())),
		body: v.optional(v.string()),
	},
	handler: async (_ctx, { url, method, headers, body }) => {
		const response = await providerFetch(url, {
			method,
			headers: Object.fromEntries(headers),
			body,
		});
		return {
			ok: response.ok,
			status: response.status,
			statusText: response.statusText,
			body: response.ok
				? ""
				: (await response.text().catch(() => "")).slice(0, 500),
		};
	},
});

export const sendSmtp = internalAction({
	args: {
		host: v.string(),
		port: v.number(),
		username: v.string(),
		password: v.string(),
		from: v.string(),
		to: v.array(v.string()),
		subject: v.string(),
		html: v.string(),
		text: v.optional(v.string()),
		// The instance's own server, from the backend's environment: the
		// outbound guard is for hosts a tenant chose.
		trusted: v.optional(v.boolean()),
	},
	handler: async (_ctx, args) => {
		const target = args.trusted
			? null
			: assertAllowedHost(args.host, args.port, "SMTP server");
		const name = target?.hostname.replace(/^\[|\]$|\.+$/g, "");
		// nodemailer resolves a name itself, so it gets the address that was
		// checked; the certificate is still verified against the name.
		const host = target ? await checkedAddress(target) : args.host;
		const transporter = nodemailer.createTransport({
			host,
			servername: name && name !== host ? name : undefined,
			port: args.port,
			// Port 465 is implicit TLS; other ports upgrade with STARTTLS.
			secure: args.port === 465,
			auth: args.username
				? { user: args.username, pass: args.password }
				: undefined,
		});
		try {
			await transporter.sendMail({
				from: args.from,
				to: args.to.join(", "),
				subject: args.subject,
				html: args.html,
				text: args.text,
				textEncoding: "base64",
			});
		} catch (error) {
			throw new ConvexError(
				`Failed to send email: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	},
});

import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { type ActionCtx, internalAction } from "../_generated/server";
import { errorMessage } from "./lib/fetch";
import {
	buildChannelRequest,
	buildMessage,
	type Credentials,
	type NotificationChannel,
	type NotificationMessage,
	notificationEvent,
} from "./lib/notificationMessages";

export const sendMessage = async (
	ctx: ActionCtx,
	channel: NotificationChannel,
	credentials: Credentials,
	message: NotificationMessage,
) => {
	const request = buildChannelRequest(channel, credentials, message);
	if (request.kind === "smtp") {
		const { kind: _, ...mail } = request;
		await ctx.runAction(internal.platform.notificationsNode.sendSmtp, mail);
		return;
	}
	const { method = "GET", headers, body } = request.init;
	const response = await ctx.runAction(
		internal.platform.notificationsNode.sendHttp,
		{
			url: request.url,
			method,
			headers: [...new Headers(headers)],
			body: typeof body === "string" ? body : undefined,
		},
	);
	if (!response.ok) {
		throw new ConvexError(
			`Failed to send ${channel.type} notification: ${response.status} ${response.statusText} ${response.body}`.trim(),
		);
	}
};

export const deliver = internalAction({
	args: {
		notificationId: v.id("notifications"),
		event: notificationEvent,
		sentAt: v.number(),
	},
	handler: async (ctx, { notificationId, event, sentAt }) => {
		const target = await ctx.runQuery(
			internal.platform.notifications.loadForDelivery,
			{ notificationId },
		);
		if (!target) return;
		try {
			await sendMessage(
				ctx,
				target.channel,
				target.credentials,
				buildMessage(event, sentAt),
			);
		} catch (error) {
			console.error(
				`Notification "${target.name}" (${target.channel.type}) failed for ${event.type}: ${errorMessage(error)}`,
			);
		}
	},
});

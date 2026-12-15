"use client";

import { useEffect, useState } from "react";
import { authClient, authResult } from "@/lib/auth/client";

export type PendingInvitation = {
	id: string;
	organizationId: string;
	organizationName?: string;
	role: string;
	status: string;
	expiresAt: Date | string;
};

/** `pollMs` re-checks on an interval (the no-organization screen waits for one). */
export function usePendingInvitations(pollMs?: number) {
	const [invitations, setInvitations] = useState<PendingInvitation[]>([]);
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (!pollMs) return;
		const timer = setInterval(() => setTick((value) => value + 1), pollMs);
		return () => clearInterval(timer);
	}, [pollMs]);
	useEffect(() => {
		let cancelled = false;
		void tick;
		authResult(authClient.organization.listUserInvitations())
			.then((rows) => {
				if (cancelled) return;
				const now = Date.now();
				setInvitations(
					(rows as PendingInvitation[]).filter(
						(row) =>
							row.status === "pending" &&
							new Date(row.expiresAt).getTime() > now,
					),
				);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);
	return invitations;
}

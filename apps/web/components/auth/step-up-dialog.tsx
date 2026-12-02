"use client";

import { api } from "@panara-cloud/backend/api";
import { useConvexAuth, useQuery } from "convex/react";
import { FingerprintIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { FormError, OtpBoxes } from "@/components/auth/ui";
import { Segmented } from "@/components/shared/segmented";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthError, authClient } from "@/lib/auth/client";
import { authMessage } from "@/lib/auth/errors";
import {
	ACCOUNT_STEP_UP,
	finishStepUp,
	STEP_UP_HEADER,
	type StepUpRequest,
	subscribeStepUp,
} from "@/lib/auth/step-up";
import { useOrganizations } from "@/lib/organization";

type Method = "password" | "totp" | "passkey";

const METHOD_LABELS: Record<Method, string> = {
	password: "Password",
	totp: "Authenticator code",
	passkey: "Passkey",
};

const fail = (error: { message?: string; code?: string; status?: number }) => {
	throw new AuthError(
		error.message || "Something went wrong. Please try again.",
		error.code,
		error.status,
	);
};

const confirmWith = async (
	method: Method,
	scope: string,
	secret: string,
): Promise<void> => {
	const organizationId = scope === ACCOUNT_STEP_UP ? undefined : scope;
	if (method === "password") {
		const { error } = await authClient.$fetch("/step-up/password", {
			method: "POST",
			body: { password: secret, ...(organizationId ? { organizationId } : {}) },
		});
		if (error) fail(error);
		return;
	}
	if (method === "totp") {
		const { error } = await authClient.$fetch("/two-factor/verify-totp", {
			method: "POST",
			body: { code: secret },
			headers: { [STEP_UP_HEADER]: scope },
		});
		if (error) fail(error);
		return;
	}
	const result = await authClient.signIn.passkey({
		fetchOptions: { headers: { [STEP_UP_HEADER]: scope } },
	});
	if (result?.error) {
		if (
			/cancel|not allowed|abort|timed out/i.test(result.error.message ?? "")
		) {
			throw new AuthError(
				"The passkey request was cancelled or no passkey was found for this site.",
			);
		}
		fail(result.error);
	}
};

function useStepUpRequest() {
	const [request, setRequest] = useState<StepUpRequest | null>(null);
	useEffect(() => subscribeStepUp(setRequest), []);
	return request;
}

/** "Confirm it's you": opened by any call the backend refuses for want of a
    recent step-up (lib/auth/step-up.ts), which runs again once confirmed. */
export function StepUpDialog() {
	const request = useStepUpRequest();
	const { isAuthenticated } = useConvexAuth();
	const security = useQuery(
		api.account.security,
		request && isAuthenticated ? {} : "skip",
	);
	const organizations = useOrganizations();
	const methods: Method[] = security
		? [
				...(security.hasPassword ? (["password"] as const) : []),
				...(security.passkeys > 0 ? (["passkey"] as const) : []),
				...(security.twoFactorEnabled ? (["totp"] as const) : []),
			]
		: [];
	const [chosen, setChosen] = useState<Method | null>(null);
	const method = chosen && methods.includes(chosen) ? chosen : methods[0];
	const [secret, setSecret] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const passwordId = useId();
	const codeId = useId();

	useEffect(() => {
		if (!request) return;
		setSecret("");
		setError("");
		setPending(false);
		setChosen(null);
	}, [request]);

	const scope = request?.scope;
	const organization =
		scope && scope !== ACCOUNT_STEP_UP
			? organizations?.find((org) => org.id === scope)
			: undefined;
	const description =
		scope === ACCOUNT_STEP_UP
			? "This change needs a recent sign-in. Confirm your identity instead of signing in again."
			: `${organization?.name ?? "This organization"} asks you to confirm your identity before dangerous actions. It lasts 5 minutes in this organization.`;

	const submit = async () => {
		if (!scope || !method) return;
		setPending(true);
		setError("");
		try {
			await confirmWith(method, scope, secret);
			finishStepUp(true);
		} catch (caught) {
			setError(authMessage(caught));
			setPending(false);
		}
	};

	return (
		<Dialog
			open={request !== null}
			onOpenChange={(open) => {
				if (!open && !pending) finishStepUp(false);
			}}
		>
			<DialogContent className="sm:max-w-md" data-testid="step-up-dialog">
				<form
					method="post"
					className="flex flex-col gap-5"
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2">
							<ShieldCheckIcon aria-hidden="true" className="size-4" />
							Confirm it's you
						</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</DialogHeader>
					{methods.length > 1 && method ? (
						<Segmented
							aria-label="How to confirm"
							value={method}
							onValueChange={(next) => {
								setChosen(next);
								setSecret("");
								setError("");
							}}
							items={methods.map((value) => ({
								value,
								label: METHOD_LABELS[value],
							}))}
						/>
					) : null}
					{security === undefined ? (
						<p className="text-muted-foreground text-sm">Loading…</p>
					) : method === "password" ? (
						<div className="flex flex-col gap-2">
							<Label htmlFor={passwordId}>Password</Label>
							<Input
								id={passwordId}
								type="password"
								autoComplete="current-password"
								autoFocus
								value={secret}
								onChange={(event) => setSecret(event.target.value)}
							/>
						</div>
					) : method === "totp" ? (
						<div className="flex flex-col gap-2">
							<Label htmlFor={codeId}>Code from your authenticator app</Label>
							<OtpBoxes
								id={codeId}
								value={secret}
								onChange={setSecret}
								autoFocus
							/>
						</div>
					) : method === "passkey" ? (
						<p className="text-muted-foreground text-sm">
							Use a passkey saved for this account. You stay signed in as you
							are.
						</p>
					) : (
						<p className="text-muted-foreground text-sm">
							This account has no password, passkey or authenticator to confirm
							with. Add one under Account → Security, or sign in again.
						</p>
					)}
					<FormError>{error}</FormError>
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onClick={() => finishStepUp(false)}
						>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={
								pending ||
								!method ||
								(method === "password" && !secret) ||
								(method === "totp" && secret.length < 6)
							}
						>
							{method === "passkey" ? (
								<FingerprintIcon data-icon="inline-start" />
							) : (
								<ShieldCheckIcon data-icon="inline-start" />
							)}
							{pending
								? "Checking…"
								: method === "passkey"
									? "Use passkey"
									: "Confirm"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

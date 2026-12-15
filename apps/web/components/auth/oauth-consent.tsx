"use client";

import { api } from "@panara-cloud/backend/api";
import { useAction, useConvexAuth, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, ConnectIcon, WarningIcon } from "@/components/glyphs";
import { SignOutButton } from "@/components/sign-out-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { authClient } from "@/lib/auth/client";
import { errorMessage } from "@/lib/auth/errors";
import { withNext } from "@/lib/next-path";
import { useRouter, useSearchParams } from "@/lib/router";
import Link from "@/lib/router/link";
import { AuthHeading, FormError } from "./ui";

type Prepared = FunctionReturnType<typeof api.platform.oauth.prepare>;
type Consent = Extract<Prepared, { kind: "consent" }>;

const READ = "mcp:read";
const WRITE = "mcp:write";
const SANDBOX = "mcp:sandbox";

const SCOPES: Record<string, { label: string; description: string }> = {
	[READ]: {
		label: "Read",
		description:
			"See projects, services, servers, deployments and logs you can see, including environment variables and secrets.",
	},
	[WRITE]: {
		label: "Make changes",
		description:
			"Deploy, change settings and run any container on your servers, as far as your role allows.",
	},
	[SANDBOX]: {
		label: "Run sandbox commands",
		description:
			"Run commands in sandboxes your role can reach. Only allow this for an app you trust with a shell.",
	},
};

// A scope brings the ones below it, as the backend grants them.
const withImplied = (scopes: Set<string>) => {
	const next = new Set(scopes);
	if (next.has(SANDBOX)) next.add(WRITE);
	if (next.has(WRITE)) next.add(READ);
	return next;
};

export function OAuthConsent() {
	const search = useSearchParams();
	const query = search.toString();
	const here = `/oauth/authorize${query ? `?${query}` : ""}`;
	const router = useRouter();
	const { isAuthenticated, isLoading } = useConvexAuth();
	const prepare = useAction(api.platform.oauth.prepare);
	const [prepared, setPrepared] = useState<Prepared | null>(null);
	const [loadError, setLoadError] = useState("");
	const started = useRef(false);

	const params = useMemo(() => {
		const first: Record<string, string> = {};
		for (const [name, value] of new URLSearchParams(query)) {
			if (!(name in first)) first[name] = value;
		}
		return first;
	}, [query]);

	useEffect(() => {
		if (!isLoading && !isAuthenticated) {
			router.replace(withNext("/login", here));
		}
	}, [isLoading, isAuthenticated, here, router]);

	useEffect(() => {
		// Each call opens a request on the server; one per visit is enough.
		if (!isAuthenticated || started.current) return;
		started.current = true;
		prepare({ params })
			.then(setPrepared)
			.catch((error) => setLoadError(errorMessage(error)));
	}, [isAuthenticated, prepare, params]);

	if (loadError || prepared?.kind === "error") {
		const returnTo = prepared?.kind === "error" ? prepared.returnTo : undefined;
		return (
			<div className="flex flex-col gap-6">
				<AuthHeading
					title="This app can't connect"
					description="The app sent an incomplete or invalid request. Start again from the app; if it keeps happening, its developer needs to fix it."
				/>
				<FormError>
					{loadError || (prepared?.kind === "error" ? prepared.message : "")}
				</FormError>
				<div className="flex flex-wrap gap-2">
					{returnTo ? (
						<Button onClick={() => window.location.assign(returnTo.url)}>
							Return to {returnTo.host}
							<ArrowRightIcon data-icon="inline-end" />
						</Button>
					) : null}
					<Link href="/" className={buttonVariants({ variant: "outline" })}>
						Go to Panara Cloud
					</Link>
				</div>
			</div>
		);
	}

	if (prepared?.kind !== "consent") {
		return <p role="status">Checking the app's request…</p>;
	}

	return <ConsentForm consent={prepared} here={here} />;
}

function ConsentForm({ consent, here }: { consent: Consent; here: string }) {
	const session = authClient.useSession();
	const approve = useAction(api.platform.oauth.approve);
	const deny = useMutation(api.platform.oauth.deny);
	const { client, organizations } = consent;
	const [organizationId, setOrganizationId] = useState(
		organizations.length === 1 ? organizations[0].id : "",
	);
	const [scopes, setScopes] = useState(
		() => new Set(consent.scopes.filter((scope) => scope !== SANDBOX)),
	);
	const [pending, setPending] = useState<"approve" | "deny" | null>(null);
	const [error, setError] = useState("");

	const toggle = (scope: string, checked: boolean) => {
		setScopes((current) => {
			if (checked) return withImplied(new Set([...current, scope]));
			const next = new Set(current);
			next.delete(scope);
			if (scope === READ) next.clear();
			if (scope === WRITE) next.delete(SANDBOX);
			return next;
		});
	};

	async function respond(allow: boolean) {
		setPending(allow ? "approve" : "deny");
		setError("");
		try {
			const { url } = allow
				? await approve({
						requestId: consent.requestId,
						organizationId,
						scopes: [...scopes],
					})
				: await deny({ requestId: consent.requestId });
			window.location.assign(url);
		} catch (error) {
			setError(errorMessage(error));
			setPending(null);
		}
	}

	const signedIn = session.data?.user.name ?? session.data?.user.email ?? "";
	const offered = consent.scopes;

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-col gap-2">
				<p className="flex items-center gap-2 text-muted-foreground text-sm">
					<ConnectIcon className="size-4" />
					An app wants to use Panara Cloud as you
				</p>
				<h1 className="wrap-anywhere font-semibold text-2xl">
					Connect {client.name}?
				</h1>
				<p className="text-muted-foreground text-sm">
					The name is what the app says about itself; Panara Cloud has not
					checked it. Only continue if you started this from an app you use.
				</p>
			</div>
			<dl className="grid grid-cols-[7.5rem_1fr] border-t text-sm">
				<Detail label="Returns to">
					<span className="break-all font-mono text-[13px]">
						{client.redirectHost}
					</span>
				</Detail>
				{client.source === "document" ? (
					<Detail label="Published at">
						<span className="break-all font-mono text-[13px]">
							{client.clientId}
						</span>
					</Detail>
				) : null}
				{client.clientUri ? (
					<Detail label="Website">
						<span className="break-all font-mono text-[13px]">
							{client.clientUri}
						</span>
					</Detail>
				) : null}
			</dl>
			{client.loopbackOnly ? (
				<p className="text-muted-foreground text-sm">
					This app runs on a computer: it returns to {client.redirectHost}.
					Approve only if you just started it yourself.
				</p>
			) : null}

			{organizations.length === 0 ? (
				<FormError>
					None of your organizations lets you use the API. Ask an admin for
					“Access to API”, then try again.
				</FormError>
			) : (
				<fieldset className="flex flex-col gap-3">
					<legend className="mb-3 font-medium text-sm">Organization</legend>
					<RadioGroup
						value={organizationId}
						onValueChange={(value) => setOrganizationId(String(value))}
					>
						{organizations.map((org) => (
							<Label
								key={org.id}
								className="flex items-center gap-3 font-normal"
							>
								<RadioGroupItem value={org.id} />
								<span className="min-w-0 flex-1 truncate">{org.name}</span>
								<span className="text-muted-foreground text-xs capitalize">
									{org.role}
								</span>
							</Label>
						))}
					</RadioGroup>
				</fieldset>
			)}

			<fieldset className="flex flex-col gap-3">
				<legend className="mb-3 font-medium text-sm">It may</legend>
				{offered.map((scope) => (
					<Label key={scope} className="flex items-start gap-3 font-normal">
						<Checkbox
							className="mt-0.5"
							checked={scopes.has(scope)}
							onCheckedChange={(checked) => toggle(scope, checked === true)}
						/>
						<span className="flex flex-col gap-0.5">
							<span className="font-medium">
								{SCOPES[scope]?.label ?? scope}
							</span>
							<span className="text-muted-foreground text-sm">
								{SCOPES[scope]?.description}
							</span>
						</span>
					</Label>
				))}
				{scopes.has(SANDBOX) ? (
					<p className="flex items-start gap-2 text-sm text-warning">
						<WarningIcon className="mt-0.5 size-4 shrink-0" />
						The app will be able to run commands in sandboxes.
					</p>
				) : null}
			</fieldset>

			<FormError>{error}</FormError>
			<div className="flex gap-2">
				<Button
					variant="outline"
					size="lg"
					disabled={pending !== null}
					onClick={() => respond(false)}
				>
					{pending === "deny" ? "Cancelling…" : "Cancel"}
				</Button>
				<Button
					size="lg"
					className="flex-1"
					disabled={pending !== null || !organizationId || scopes.size === 0}
					onClick={() => respond(true)}
				>
					{pending === "approve" ? "Connecting…" : "Connect"}
				</Button>
			</div>
			<p className="text-muted-foreground text-xs">
				You'll confirm it's you before the app connects. Disconnect it any time
				under Settings, API keys.
			</p>
			<div className="flex items-center gap-3 border-t pt-5 text-sm">
				<span className="min-w-0 flex-1 truncate text-muted-foreground">
					Signed in as {signedIn}
				</span>
				<SignOutButton
					variant="ghost"
					size="sm"
					redirectTo={withNext("/login", here)}
				>
					Not you? Sign out
				</SignOutButton>
			</div>
		</div>
	);
}

function Detail({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className="col-span-2 grid grid-cols-subgrid border-b py-2.5">
			<dt className="text-muted-foreground">{label}</dt>
			<dd>{children}</dd>
		</div>
	);
}

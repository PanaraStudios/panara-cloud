import "@/lib/patch-dom-for-translation";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import GlobalError from "@/app/global-error";
import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { GlobalErrorBoundary } from "@/lib/router/global-error";

function Boundary({ children }: { children: React.ReactNode }) {
	return (
		<GlobalErrorBoundary fallback={GlobalError}>{children}</GlobalErrorBoundary>
	);
}

function DeployButton() {
	const [loading, setLoading] = useState(false);
	return (
		<Button isLoading={loading} onClick={() => setLoading(true)}>
			Deploy
		</Button>
	);
}

function ProtocolSelect() {
	const [protocol, setProtocol] = useState("tcp");
	return (
		<Select value={protocol} onValueChange={(value) => setProtocol(value)}>
			<SelectTrigger aria-label="Protocol">
				<SelectValue>
					{protocol === "tcp" ? "TCP" : "Project alpha"}
				</SelectValue>
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="tcp">TCP</SelectItem>
				<SelectItem value="named" autoIcon={false}>
					Project alpha
				</SelectItem>
			</SelectContent>
		</Select>
	);
}

function Harness() {
	return (
		<main className="flex flex-col gap-6 p-8">
			<section aria-label="Deploy action">
				<Boundary>
					<DeployButton />
				</Boundary>
			</section>
			<section aria-label="Protocol">
				<Boundary>
					<ProtocolSelect />
				</Boundary>
			</section>
		</main>
	);
}

const container = document.getElementById("root");
if (!container) throw new Error("translate harness has no #root element");
createRoot(container).render(
	<StrictMode>
		<Harness />
	</StrictMode>,
);

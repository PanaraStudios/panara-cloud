"use client";

import { notFound } from "@/lib/router";
import { ImportPage } from "./new-service/import";
import { NewApplicationPage } from "./new-service/new-application";
import { NewComposePage } from "./new-service/new-compose";
import { NewDatabasePage } from "./new-service/new-database";
import { TemplatesPage } from "./new-service/templates";

const FLOWS: Record<string, () => React.ReactNode> = {
	application: NewApplicationPage,
	compose: NewComposePage,
	database: NewDatabasePage,
	template: TemplatesPage,
	import: ImportPage,
};

/** The create flows, each a page: `/projects/[p]/environment/[e]/new/[flow]`. */
export function NewServicePage({ flow }: { flow: string }) {
	const Flow = FLOWS[flow];
	if (!Flow) notFound();
	return <Flow />;
}

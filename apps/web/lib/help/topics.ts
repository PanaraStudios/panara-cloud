import { DATABASE_KINDS } from "../navigation.ts";
import figures from "./figures.json" with { type: "json" };

export type HelpFigure = {
	slug: string;
	title: string;
	steps: string[];
	/** Whether `?shot` only hides the figure's own "Theme" button. */
	hidesButtonWithShot: boolean;
	/** [frame width, page height] pairs, by width, from the sync script. */
	heights: [number, number][];
};

export type HelpTopic = HelpFigure & {
	caption: string;
	/**
	 * Page paths this topic explains. `*` is one segment, `**` any number
	 * (none included), and `a|b` either word. The most specific pattern that
	 * matches a path wins (see `topicForPath`).
	 */
	routes: string[];
};

const DB = DATABASE_KINDS.join("|");
const ENV = "/projects/*/environment/*";
const SERVICE = `${ENV}/services/*/*`;

const TOPICS: Record<string, Pick<HelpTopic, "caption" | "routes">> = {
	"03-projects": {
		caption:
			"A project holds one app’s environments, such as production and staging. Each environment has its own services.",
		routes: ["/", "/projects", "/projects/*", "/projects/*/settings/**", ENV],
	},
	"04-applications": {
		caption:
			"Panara Cloud builds an image from your Git repository, or uses an image you give it, and runs it at your domain. A redeploy starts the new copy before it stops the old one.",
		routes: [`${ENV}/services/application/*/**`, `${ENV}/new/application`],
	},
	"05-compose": {
		caption:
			"One Compose file starts several services together. They talk to each other on their own private network.",
		routes: [`${ENV}/services/compose/*/**`, `${ENV}/new/compose`],
	},
	"06-databases": {
		caption:
			"Panara Cloud can back up a database on a schedule to separate storage, and restore a saved copy into a new database.",
		routes: [
			`${ENV}/services/${DB}/*/**`,
			`${ENV}/new/database`,
			`${SERVICE}/settings/volume-backups/database/**`,
		],
	},
	"08-servers": {
		caption:
			"Run one command on a new server to connect it. Panara Cloud then sets it up and manages it over SSH.",
		routes: ["/servers", "/servers/**"],
	},
	"10-env-vars": {
		caption:
			"Save a value once for the whole project or for one environment, then point your apps at it. Apps pick up a change when they are redeployed.",
		routes: [`${ENV}/variables`, `${SERVICE}/settings/environment`],
	},
	"11-volumes": {
		caption:
			"A volume keeps files safe when your app is redeployed. A volume backup lets you restore them.",
		routes: [
			`${SERVICE}/settings/volumes/**`,
			`${SERVICE}/settings/volume-backups/**`,
			`${SERVICE}/backups/volumes/**`,
			"/servers/*/volumes/**",
		],
	},
	"12-logs": {
		caption:
			"Follow a service’s logs as they arrive, search them, read each deployment’s build log, and watch CPU and memory use.",
		routes: [
			`${SERVICE}/logs`,
			`${SERVICE}/metrics`,
			`${SERVICE}/deployments/*`,
			"/servers/*/logs",
			"/servers/*/monitoring/**",
		],
	},
	"13-previews": {
		caption:
			"With previews on, each pull request gets its own temporary copy of the app with its own link. It goes away when the pull request is closed or merged.",
		routes: [`${SERVICE}/settings/previews/**`],
	},
	"14-schedules": {
		caption:
			"A schedule runs a command in your service at the times you choose, and keeps a log of each run.",
		routes: [`${SERVICE}/settings/schedules/**`, "/activity/schedules/**"],
	},
	"15-notifications": {
		caption:
			"Choose which events each channel hears about, such as a deploy, a failed build or a backup. Panara Cloud sends a message to every channel with that event turned on.",
		routes: ["/settings/notifications/**"],
	},
	"16-members": {
		caption:
			"Invite people by email, then choose which projects and services each member can open and what else they may do.",
		routes: ["/settings/members/**"],
	},
	"18-templates": {
		caption:
			"A template creates a service with ready-made settings. You can change it, then deploy when you are ready.",
		routes: [`${ENV}/new/template`],
	},
	"19-registries": {
		caption:
			"A registry stores app images. Save its login in Panara Cloud so your servers can push and pull private images.",
		routes: ["/settings/registries/**"],
	},
	"21-panel-backups": {
		caption:
			"Panara Cloud backs up its own files to your storage bucket on a schedule and keeps as many copies as you choose. You can restore from any saved backup.",
		routes: ["/settings/backups/**"],
	},
};

export const HELP_TOPICS: readonly HelpTopic[] = (
	figures as HelpFigure[]
).flatMap((figure) => {
	const topic = TOPICS[figure.slug];
	return topic ? [{ ...figure, ...topic }] : [];
});

export const helpTopic = (slug: string) =>
	HELP_TOPICS.find((topic) => topic.slug === slug);

/** How well a pattern matches a path: [literal segments, fixed segments],
    or null when it does not match. */
function score(pattern: string, path: string[]): [number, number] | null {
	const parts = pattern.split("/").filter(Boolean);
	let literal = 0;
	let fixed = 0;
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (part === "**") {
			return i === parts.length - 1 && path.length >= i
				? [literal, fixed]
				: null;
		}
		const segment = path[i];
		if (segment === undefined) return null;
		if (part !== "*") {
			if (!part.split("|").includes(segment)) return null;
			literal++;
		}
		fixed++;
	}
	return parts.length === path.length ? [literal, fixed] : null;
}

/** The topic for a page path, or undefined when no topic covers it. */
export function topicForPath(pathname: string): HelpTopic | undefined {
	const path = pathname.split(/[?#]/)[0].split("/").filter(Boolean);
	let best: { topic: HelpTopic; rank: [number, number] } | undefined;
	for (const topic of HELP_TOPICS) {
		for (const pattern of topic.routes) {
			const rank = score(pattern, path);
			if (!rank) continue;
			if (
				!best ||
				rank[0] > best.rank[0] ||
				(rank[0] === best.rank[0] && rank[1] > best.rank[1])
			) {
				best = { topic, rank };
			}
		}
	}
	return best?.topic;
}

/** The frame height for a figure at this width: the taller of the two
    measured widths around it, so the figure never needs to scroll. */
export function figureHeight(figure: HelpFigure, width: number): number {
	const { heights } = figure;
	const above = heights.find(([w]) => w >= width) ?? heights.at(-1);
	const below = heights.findLast(([w]) => w <= width) ?? heights[0];
	return Math.max(above?.[1] ?? 0, below?.[1] ?? 0);
}

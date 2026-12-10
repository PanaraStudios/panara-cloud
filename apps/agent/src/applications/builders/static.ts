import { dockerfileBuild } from "./dockerfile";
import { appDirectory, type BuildInput, createFileCommand } from "./utils";

// A string is a directive (its `;` is added), "" an empty line and a pair a
// block with its body.
type NginxEntry = string | readonly [name: string, body: readonly NginxEntry[]];

const nginxLines = (entries: readonly NginxEntry[]): string[] =>
	entries.flatMap((entry) => {
		if (typeof entry === "string") return [entry && `${entry};`];
		const [name, body] = entry;
		const inner = nginxLines(body).map((line) => line && `  ${line}`);
		return [`${name} {`, ...inner, "}"];
	});

// Every path the site doesn't have falls back to index.html, where the
// single-page app's router takes over.
const SPA_SERVER: NginxEntry[] = [
	"worker_processes 1",
	"",
	["events", ["worker_connections 1024"]],
	"",
	[
		"http",
		[
			"include mime.types",
			"default_type  application/octet-stream",
			"",
			"access_log /dev/stdout",
			"error_log /dev/stderr",
			"",
			[
				"server",
				[
					"listen 80",
					[
						"location /",
						[
							"root   /usr/share/nginx/html",
							"index  index.html index.htm",
							"try_files $uri $uri/ /index.html",
						],
					],
				],
			],
		],
	],
];

const SPA_CONFIG = `\n${nginxLines(SPA_SERVER).join("\n")}\n`;

const DOCKERFILE = "Dockerfile";
const NOT_IN_CONTEXT = [".git", ".env", DOCKERFILE, ".dockerignore"];

const nginxImage = (input: BuildInput) =>
	[
		"FROM nginx:alpine",
		"WORKDIR /usr/share/nginx/html/",
		input.isStaticSpa ? "COPY nginx.conf /etc/nginx/nginx.conf" : "",
		`COPY ${input.publishDirectory || "."} .`,
		'CMD ["nginx", "-g", "daemon off;"]',
	].join("\n");

// Static build: serve the directory (or its publish
// directory) with nginx.
export const staticBuild = (input: BuildInput): string => {
	const directory = appDirectory(input);
	const files: [name: string, content: string][] = [
		...(input.isStaticSpa
			? [["nginx.conf", SPA_CONFIG] as [string, string]]
			: []),
		[".dockerignore", NOT_IN_CONTEXT.join("\n")],
		[DOCKERFILE, nginxImage(input)],
	];
	const writes = files.map(([name, content]) =>
		createFileCommand(directory, name, content),
	);
	return (
		writes.join("") +
		dockerfileBuild({
			...input,
			buildType: "dockerfile",
			dockerfile: DOCKERFILE,
			dockerContextPath: undefined,
			dockerBuildStage: undefined,
		})
	);
};

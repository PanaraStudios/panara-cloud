#!/usr/bin/env node
/*
Replaces imports of `lucide-react` in the web app with the panel's own icon
module (apps/web/components/glyphs), so a branch written against the old
package can be brought over after it was removed:

    node scripts/replace-lucide-icons.mjs          # rewrite, then run Biome
    node scripts/replace-lucide-icons.mjs --check  # list what would change
    node scripts/replace-lucide-icons.mjs --no-biome

It renames every use of an imported icon in the file (JSX tags, values,
shorthand properties), keeps local aliases, turns `LucideIcon` and
`LucideProps` into `IconType` and `IconProps`, and merges into an existing
glyphs import. Files under apps/web/lib import the module by relative path so
`node --test` can load them. Running it again changes nothing.

It writes nothing and exits 1 when a file imports an icon that has no entry in
MAP below, when a new name would clash with a name the file already uses, or
when a package other than the web app imports the old package. Add the icon to
apps/web/components/glyphs first (see its README), then add it here.
When no file imports the old package any more, the dependency is dropped from
apps/web/package.json; run `pnpm install` afterwards to update the lockfile.
*/
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "apps/web");
const GLYPHS = path.join(WEB, "components/glyphs/index.ts");
const PACKAGE = "lucide-react";
const ts = createRequire(path.join(WEB, "package.json"))("typescript");

const TYPES = { LucideIcon: "IconType", LucideProps: "IconProps" };
const MAP = {
	ActivityIcon: "ActivityIcon",
	AlertCircle: "ErrorIcon",
	AlertTriangle: "WarningIcon",
	AlertTriangleIcon: "WarningIcon",
	AlignLeftIcon: "FormatIcon",
	ArchiveIcon: "ArchiveIcon",
	ArchiveRestoreIcon: "UnarchiveIcon",
	ArrowDown01Icon: "SortAscendingIcon",
	ArrowDown10Icon: "SortDescendingIcon",
	ArrowDownAZIcon: "SortAscendingIcon",
	ArrowDownIcon: "ArrowDownIcon",
	ArrowDownToLineIcon: "FollowIcon",
	ArrowDownZAIcon: "SortDescendingIcon",
	ArrowLeft: "ArrowLeftIcon",
	ArrowLeftIcon: "ArrowLeftIcon",
	ArrowLeftRightIcon: "TransferIcon",
	ArrowRightFromLineIcon: "DestinationsIcon",
	ArrowRightIcon: "ArrowRightIcon",
	ArrowRightLeft: "TransferIcon",
	ArrowRightLeftIcon: "TransferIcon",
	ArrowUpDown: "SortIcon",
	ArrowUpDownIcon: "SortIcon",
	ArrowUpIcon: "ArrowUpIcon",
	ArrowUpRightIcon: "GoToIcon",
	AsteriskIcon: "AllIcon",
	AtSignIcon: "EmailAddressIcon",
	Ban: "BlockedIcon",
	BanIcon: "BlockedIcon",
	Bell: "NotificationsIcon",
	BellIcon: "NotificationsIcon",
	BlocksIcon: "ClusterIcon",
	BookOpenIcon: "DocsIcon",
	BookmarkIcon: "BookmarkIcon",
	Bot: "AiIcon",
	BoxIcon: "ContainerIcon",
	BracesIcon: "JsonIcon",
	BrickWallIcon: "FirewallIcon",
	Building2Icon: "OrganizationIcon",
	CableIcon: "ConnectIcon",
	CalendarArrowDownIcon: "NewestFirstIcon",
	CalendarArrowUpIcon: "OldestFirstIcon",
	CalendarDaysIcon: "CalendarIcon",
	CalendarRangeIcon: "CalendarIcon",
	ChartColumnIcon: "MonitoringIcon",
	Check: "CheckIcon",
	CheckCheckIcon: "SelectAllIcon",
	CheckCircle2: "SuccessIcon",
	CheckIcon: "CheckIcon",
	ChevronDown: "ChevronDownIcon",
	ChevronDownIcon: "ChevronDownIcon",
	ChevronLeft: "ChevronLeftIcon",
	ChevronRight: "ChevronRightIcon",
	ChevronRightIcon: "ChevronRightIcon",
	ChevronUp: "ChevronUpIcon",
	ChevronUpIcon: "ChevronUpIcon",
	ChevronsUpDown: "SelectorIcon",
	ChevronsUpDownIcon: "SelectorIcon",
	CircleAlertIcon: "ErrorIcon",
	CircleArrowUpIcon: "UpdateIcon",
	CircleCheckIcon: "SuccessIcon",
	CircleHelpIcon: "HelpIcon",
	CircuitBoard: "ComposeIcon",
	CircuitBoardIcon: "ComposeIcon",
	Clipboard: "CopyIcon",
	ClipboardIcon: "CopyIcon",
	ClipboardList: "HistoryIcon",
	ClipboardPasteIcon: "PasteIcon",
	ClockArrowDownIcon: "NewestFirstIcon",
	ClockArrowUpIcon: "OldestFirstIcon",
	ClockIcon: "ClockIcon",
	Cloud: "CloudIcon",
	CloudOff: "OfflineIcon",
	CloudOffIcon: "OfflineIcon",
	Code2: "CodeIcon",
	CodeIcon: "CodeIcon",
	ContainerIcon: "ContainerIcon",
	ContrastIcon: "ThemeIcon",
	Copy: "CopyIcon",
	CopyIcon: "CopyIcon",
	CopyPlusIcon: "DuplicateIcon",
	CornerDownLeftIcon: "EnterKeyIcon",
	CpuIcon: "CpuIcon",
	CrownIcon: "ManagerIcon",
	DatabaseBackup: "BackupIcon",
	DatabaseBackupIcon: "BackupIcon",
	DatabaseIcon: "DatabaseIcon",
	DatabaseZap: "CacheIcon",
	Dices: "RandomIcon",
	Download: "DownloadIcon",
	DownloadIcon: "DownloadIcon",
	EllipsisIcon: "MoreIcon",
	EthernetPortIcon: "PortIcon",
	ExternalLink: "ExternalLinkIcon",
	ExternalLinkIcon: "ExternalLinkIcon",
	EyeIcon: "ShowIcon",
	EyeOffIcon: "HideIcon",
	File: "FileIcon",
	FileArchiveIcon: "ArchiveIcon",
	FileCodeIcon: "CodeFileIcon",
	FileDiffIcon: "PatchIcon",
	FileInput: "ImportIcon",
	FileInputIcon: "ImportIcon",
	FileJsonIcon: "CodeFileIcon",
	FileLockIcon: "LockedFileIcon",
	FileOutputIcon: "ExportIcon",
	FilePlus: "NewFileIcon",
	FileTextIcon: "FileIcon",
	FilesIcon: "FilesIcon",
	FingerprintIcon: "PasskeyIcon",
	FlaskConicalIcon: "TestIcon",
	Folder: "FolderIcon",
	FolderGit2Icon: "RepositoryIcon",
	FolderIcon: "FolderIcon",
	FolderInputIcon: "MoveIcon",
	FolderOpen: "FolderOpenIcon",
	FolderOpenIcon: "FolderOpenIcon",
	FolderPlusIcon: "NewProjectIcon",
	FolderSymlinkIcon: "BindMountIcon",
	FolderTreeIcon: "FolderOpenIcon",
	ForwardIcon: "RequestsIcon",
	GaugeIcon: "MetricsIcon",
	GitBranch: "BranchIcon",
	GitBranchIcon: "BranchIcon",
	GitCommitHorizontalIcon: "CommitIcon",
	GitPullRequestIcon: "PullRequestIcon",
	Globe: "InternetIcon",
	Globe2: "InternetIcon",
	GlobeIcon: "InternetIcon",
	HammerIcon: "BuildIcon",
	HardDrive: "DiskIcon",
	HardDriveDownload: "InstallIcon",
	HardDriveIcon: "DiskIcon",
	HardHatIcon: "WorkerIcon",
	HashIcon: "IdIcon",
	HelpCircle: "HelpIcon",
	HistoryIcon: "HistoryIcon",
	HouseIcon: "HomeIcon",
	InfinityIcon: "ForeverIcon",
	Info: "InfoIcon",
	InfoIcon: "InfoIcon",
	KeyRoundIcon: "KeyIcon",
	KeyboardIcon: "ShortcutsIcon",
	LayersIcon: "LayersIcon",
	LayoutDashboardIcon: "OverviewIcon",
	LayoutTemplateIcon: "TemplateIcon",
	Link2Icon: "LinkIcon",
	ListChecksIcon: "ChecklistIcon",
	ListFilterIcon: "FilterIcon",
	ListIcon: "ListIcon",
	ListTree: "RecordsIcon",
	ListXIcon: "ClearIcon",
	Loader2: "SpinnerIcon",
	Loader2Icon: "SpinnerIcon",
	LockIcon: "LockIcon",
	LockOpenIcon: "UnlockIcon",
	LogInIcon: "SignInIcon",
	LogOutIcon: "SignOutIcon",
	Mail: "MailIcon",
	MailCheckIcon: "SendMailIcon",
	MailIcon: "MailIcon",
	MailOpenIcon: "MailIcon",
	MenuIcon: "MenuIcon",
	MapPinIcon: "RegionIcon",
	MemoryStickIcon: "MemoryIcon",
	MicrochipIcon: "GpuIcon",
	MinusIcon: "MinusIcon",
	MonitorIcon: "DeviceIcon",
	MoonIcon: "DarkIcon",
	MoreHorizontal: "MoreIcon",
	MoreHorizontalIcon: "MoreIcon",
	MousePointerClickIcon: "ClickIcon",
	NetworkIcon: "NetworkIcon",
	OctagonXIcon: "KillIcon",
	PackageIcon: "PackageIcon",
	PackagePlusIcon: "ImagePushIcon",
	PaintbrushIcon: "ClearIcon",
	Palette: "ColourIcon",
	PanelLeftCloseIcon: "SidebarIcon",
	PanelLeftIcon: "SidebarIcon",
	PanelLeftOpenIcon: "SidebarOpenIcon",
	PanelsTopLeftIcon: "StaticSiteIcon",
	PaperclipIcon: "AttachIcon",
	PauseIcon: "PauseIcon",
	PenBox: "EditIcon",
	PenBoxIcon: "EditIcon",
	Pencil: "EditIcon",
	PencilIcon: "EditIcon",
	PencilLineIcon: "WriteIcon",
	Play: "StartIcon",
	PlayIcon: "StartIcon",
	PlugIcon: "ConnectIcon",
	Plus: "AddIcon",
	PlusCircle: "AddIcon",
	PlusIcon: "AddIcon",
	PowerIcon: "TurnOnIcon",
	PowerOffIcon: "TurnOffIcon",
	QuoteIcon: "QuoteIcon",
	RadioIcon: "BroadcastIcon",
	RefreshCcw: "RefreshIcon",
	RefreshCcwIcon: "RefreshIcon",
	RefreshCw: "RefreshIcon",
	RefreshCwIcon: "RefreshIcon",
	RocketIcon: "DeployIcon",
	RotateCcw: "RestartIcon",
	RotateCcwIcon: "RestartIcon",
	RotateCcwKeyIcon: "SignInIcon",
	RotateCwIcon: "RetryIcon",
	RouteIcon: "PathIcon",
	RouterIcon: "IpAddressIcon",
	SaveIcon: "SaveIcon",
	ScissorsIcon: "KillIcon",
	ScrollTextIcon: "LogsIcon",
	Search: "SearchIcon",
	SearchCheckIcon: "VerifyIcon",
	SearchCodeIcon: "InspectIcon",
	SearchIcon: "SearchIcon",
	SearchXIcon: "NoResultsIcon",
	SendIcon: "SendIcon",
	ServerCrash: "ServerErrorIcon",
	ServerIcon: "ServerIcon",
	ServerOffIcon: "ServerOfflineIcon",
	Settings: "SettingsIcon",
	SettingsIcon: "SettingsIcon",
	ShieldCheckIcon: "ProtectedIcon",
	ShieldIcon: "SecurityIcon",
	ShieldOffIcon: "UnprotectedIcon",
	ShieldUserIcon: "AdminIcon",
	SignpostIcon: "RedirectIcon",
	SlidersHorizontalIcon: "ConfigIcon",
	SnowflakeIcon: "SnowflakeIcon",
	SparkleIcon: "AiIcon",
	SquareDashedIcon: "SandboxIcon",
	SquareIcon: "StopIcon",
	SquarePen: "EditIcon",
	SquareTerminalIcon: "TerminalIcon",
	SparklesIcon: "WhatsNewIcon",
	Star: "FavouriteIcon",
	StarIcon: "FavouriteIcon",
	StepForwardIcon: "ContinueIcon",
	StethoscopeIcon: "HealthIcon",
	SunIcon: "LightIcon",
	TableIcon: "TableIcon",
	TagIcon: "TagIcon",
	Tags: "TagIcon",
	TerminalIcon: "ShellIcon",
	TextAlignStartIcon: "LinesIcon",
	TimerIcon: "TimerIcon",
	TimerResetIcon: "ExtendTimeIcon",
	TrainFrontIcon: "TrainIcon",
	Trash2: "DeleteIcon",
	Trash2Icon: "DeleteIcon",
	TriangleAlertIcon: "WarningIcon",
	Undo2Icon: "UndoIcon",
	Unlink: "UnlinkIcon",
	UnplugIcon: "DisconnectIcon",
	Upload: "UploadIcon",
	UploadIcon: "UploadIcon",
	UserCogIcon: "PermissionsIcon",
	UserIcon: "UserIcon",
	UserPlusIcon: "InviteIcon",
	Users: "UsersIcon",
	UsersIcon: "UsersIcon",
	VariableIcon: "VariablesIcon",
	Wand2: "GenerateIcon",
	WandSparklesIcon: "GenerateIcon",
	WaypointsIcon: "MeshIcon",
	WebhookIcon: "WebhookIcon",
	WrapTextIcon: "WrapIcon",
	WrenchIcon: "SetupIcon",
	X: "CloseIcon",
	XCircle: "FailedIcon",
	XIcon: "CloseIcon",
};

const args = new Set(process.argv.slice(2));
const SKIP = new Set([
	"node_modules",
	"dist",
	"build",
	".turbo",
	"target",
	"test-results",
	"playwright-report",
	".git",
]);

function* walk(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (SKIP.has(entry.name)) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(full);
		else if (/\.(c|m)?(t|j)sx?$/.test(entry.name)) yield full;
	}
}

function specifierFor(file) {
	if (!file.startsWith(path.join(WEB, "lib") + path.sep))
		return "@/components/glyphs";
	const rel = path
		.relative(path.dirname(file), GLYPHS)
		.split(path.sep)
		.join("/");
	return rel.startsWith(".") ? rel : `./${rel}`;
}

const isGlyphImport = (spec) =>
	spec === "@/components/glyphs" ||
	/(^|\/)components\/glyphs(\/index(\.ts)?)?$/.test(spec);

// Identifiers that are not references to the import: property names, JSX
// attribute names, the right side of a qualified name.
function isReference(node) {
	const p = node.parent;
	if (!p) return false;
	if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) return false;
	if (ts.isPropertyAccessExpression(p) && p.name === node) return false;
	if (ts.isQualifiedName(p) && p.right === node) return false;
	if (ts.isJsxAttribute(p) && p.name === node) return false;
	if (
		(ts.isPropertyAssignment(p) ||
			ts.isPropertySignature(p) ||
			ts.isPropertyDeclaration(p) ||
			ts.isMethodDeclaration(p) ||
			ts.isMethodSignature(p) ||
			ts.isEnumMember(p) ||
			ts.isGetAccessor(p) ||
			ts.isSetAccessor(p) ||
			ts.isBindingElement(p)) &&
		p.name === node
	)
		return ts.isBindingElement(p) && !p.propertyName;
	return true;
}

function plan(file) {
	const text = fs.readFileSync(file, "utf8");
	if (!text.includes(PACKAGE)) return null;
	const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
	const sf = ts.createSourceFile(
		file,
		text,
		ts.ScriptTarget.Latest,
		true,
		kind,
	);
	const errors = [];
	const old = [];
	let existing = null;
	for (const st of sf.statements) {
		const spec =
			(ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) &&
			st.moduleSpecifier &&
			ts.isStringLiteral(st.moduleSpecifier)
				? st.moduleSpecifier.text
				: null;
		if (spec === PACKAGE) {
			if (ts.isExportDeclaration(st)) errors.push("re-exports the old package");
			else if (
				!st.importClause ||
				st.importClause.name ||
				!st.importClause.namedBindings ||
				!ts.isNamedImports(st.importClause.namedBindings)
			)
				errors.push("imports the old package without named imports");
			else old.push(st);
		} else if (
			spec &&
			isGlyphImport(spec) &&
			ts.isImportDeclaration(st) &&
			st.importClause?.namedBindings &&
			ts.isNamedImports(st.importClause.namedBindings)
		)
			existing = st;
	}
	if (!old.length && !errors.length) return null;
	if (!file.startsWith(WEB + path.sep))
		errors.push("only the web app can use the glyphs module");

	const wanted = new Map(); // local name -> { name, type }
	const renames = new Map(); // old local -> new local
	for (const decl of old) {
		for (const el of decl.importClause.namedBindings.elements) {
			const imported = (el.propertyName ?? el.name).text;
			const local = el.name.text;
			const type = decl.importClause.isTypeOnly || el.isTypeOnly;
			const name = TYPES[imported] ?? MAP[imported];
			if (!name) {
				errors.push(`no mapping for ${imported}`);
				continue;
			}
			const aliased = el.propertyName && el.propertyName.text !== local;
			const newLocal = aliased ? local : name;
			if (!aliased && local !== name) renames.set(local, name);
			const prev = wanted.get(newLocal);
			wanted.set(newLocal, { name, type: prev ? prev.type && type : type });
		}
	}
	if (existing) {
		for (const el of existing.importClause.namedBindings.elements) {
			const local = el.name.text;
			const type = existing.importClause.isTypeOnly || el.isTypeOnly;
			const name = (el.propertyName ?? el.name).text;
			const prev = wanted.get(local);
			wanted.set(local, { name, type: prev ? prev.type && type : type });
		}
	}

	const edits = [];
	const taken = new Set();
	const visit = (node) => {
		if (ts.isIdentifier(node)) {
			const inOldImport = old.some(
				(d) => node.pos >= d.pos && node.end <= d.end,
			);
			const inExisting =
				existing && node.pos >= existing.pos && node.end <= existing.end;
			if (!inOldImport && !inExisting) {
				const to = renames.get(node.text);
				if (to && isReference(node)) {
					const p = node.parent;
					if (ts.isShorthandPropertyAssignment(p) && p.name === node)
						edits.push([node.getStart(sf), node.end, `${node.text}: ${to}`]);
					else if (ts.isBindingElement(p) && p.name === node)
						errors.push(`${node.text} is destructured; rename it by hand`);
					else edits.push([node.getStart(sf), node.end, to]);
				} else if (!to && !wanted.has(node.text)) taken.add(node.text);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	for (const [from, to] of renames)
		if (taken.has(to) && !wanted.has(from))
			errors.push(`${to} is already used in the file`);
	for (const to of new Set(renames.values()))
		if (taken.has(to)) errors.push(`${to} is already used in the file`);
	if (errors.length) return { file, errors: [...new Set(errors)] };

	const specs = [...wanted]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([local, { name, type }]) => ({ local, name, type }));
	const allTypes = specs.every((s) => s.type);
	const body = specs
		.map(
			(s) =>
				`${s.type && !allTypes ? "type " : ""}${s.name === s.local ? s.name : `${s.name} as ${s.local}`}`,
		)
		.join(", ");
	const from = existing ? existing.moduleSpecifier.text : specifierFor(file);
	const statement = `import ${allTypes ? "type " : ""}{ ${body} } from "${from}";`;
	const lineEnd = (end) => (text[end] === "\n" ? end + 1 : end);
	const [first, ...rest] = old;
	if (existing) {
		edits.push([existing.getStart(sf), existing.end, statement]);
		edits.push([first.getStart(sf), lineEnd(first.end), ""]);
	} else edits.push([first.getStart(sf), first.end, statement]);
	for (const d of rest) edits.push([d.getStart(sf), lineEnd(d.end), ""]);
	edits.sort((a, b) => b[0] - a[0]);
	let out = text;
	for (const [s, e, t] of edits) out = out.slice(0, s) + t + out.slice(e);
	return { file, out };
}

const roots = ["apps", "packages"]
	.map((d) => path.join(ROOT, d))
	.filter((d) => fs.existsSync(d));
const plans = [];
for (const root of roots)
	for (const file of walk(root)) {
		const p = plan(file);
		if (p) plans.push(p);
	}
const failed = plans.filter((p) => p.errors);
if (failed.length) {
	console.error("Nothing was written. Fix these first:\n");
	for (const p of failed)
		console.error(`  ${path.relative(ROOT, p.file)}: ${p.errors.join("; ")}`);
	process.exit(1);
}
const rel = (f) => path.relative(ROOT, f);
if (args.has("--check")) {
	for (const p of plans) console.log(rel(p.file));
	console.log(`${plans.length} file(s) would change.`);
	process.exit(0);
}
for (const p of plans) fs.writeFileSync(p.file, p.out);
console.log(`Rewrote ${plans.length} file(s).`);

const pkgFile = path.join(WEB, "package.json");
const pkg = fs.readFileSync(pkgFile, "utf8");
const stillUsed = [...walk(WEB)].some(
	(f) =>
		f !== fileURLToPath(import.meta.url) &&
		fs.readFileSync(f, "utf8").includes(`"${PACKAGE}"`),
);
if (!stillUsed && pkg.includes(`"${PACKAGE}"`)) {
	const json = JSON.parse(pkg);
	delete json.dependencies?.[PACKAGE];
	delete json.devDependencies?.[PACKAGE];
	fs.writeFileSync(pkgFile, `${JSON.stringify(json, null, "\t")}\n`);
	console.log(
		`Removed ${PACKAGE} from apps/web/package.json; run pnpm install.`,
	);
}

if (plans.length && !args.has("--no-biome")) {
	execFileSync(
		"pnpm",
		["exec", "biome", "check", "--write", ...plans.map((p) => rel(p.file))],
		{ cwd: ROOT, stdio: "inherit" },
	);
}

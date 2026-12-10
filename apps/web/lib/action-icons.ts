import { Children, type ReactNode } from "react";
import {
	AddIcon,
	ArrowLeftIcon,
	AttachIcon,
	BackupIcon,
	BlockedIcon,
	BuildIcon,
	CheckIcon,
	ChevronDownIcon,
	ClearIcon,
	CloseIcon,
	ConfigIcon,
	ConnectIcon,
	CopyIcon,
	DeleteIcon,
	DeployIcon,
	DisconnectIcon,
	DownloadIcon,
	DuplicateIcon,
	EditIcon,
	ExportIcon,
	FilterIcon,
	FollowIcon,
	GenerateIcon,
	GoToIcon,
	HideIcon,
	type IconType,
	ImportIcon,
	InternetIcon,
	InviteIcon,
	KillIcon,
	ListIcon,
	LockIcon,
	LogsIcon,
	MoveIcon,
	NotificationsIcon,
	PasteIcon,
	PauseIcon,
	RefreshIcon,
	RestartIcon,
	RetryIcon,
	SaveIcon,
	SearchIcon,
	SelectAllIcon,
	SendIcon,
	SettingsIcon,
	SetupIcon,
	ShowIcon,
	SignInIcon,
	SignOutIcon,
	StartIcon,
	StopIcon,
	TerminalIcon,
	TestIcon,
	TransferIcon,
	TurnOffIcon,
	TurnOnIcon,
	UnarchiveIcon,
	UndoIcon,
	UnlockIcon,
	UpdateIcon,
	UploadIcon,
} from "../components/glyphs/index.ts";

// Whole-label rules, tried in order before the verb table: a later word
// decides the icon ("Open terminal", "View logs", "Back up now").
const PHRASES: readonly (readonly [RegExp, IconType | null])[] = [
	// Leaving a dialog or a step is not an action.
	[/^(cancel|close|done|dismiss|next|previous|continue|skip\b.*|keep)$/, null],
	[/\bterminal\b/, TerminalIcon],
	[/\blogs?\b(?! in)/, LogsIcon],
	[/^(sign|log) out\b/, SignOutIcon],
	[/^(sign|log)(ing)? in\b/, SignInIcon],
	[/^(back up|set up backup)\b/, BackupIcon],
	[/^back\b/, ArrowLeftIcon],
	[/^(rollback|roll back\b.*)$/, UndoIcon],
	[/^turn on\b/, TurnOnIcon],
	[/^turn off\b/, TurnOffIcon],
	[/^(set up|run setup|gpu setup)\b/, SetupIcon],
	[/^(try again|start over)\b/, RestartIcon],
	[/^(show|load) (more|older)\b/, ChevronDownIcon],
	[/^update to v/, UpdateIcon],
	[/^(mark for deletion|wipe)\b/, DeleteIcon],
	[/^unmark\b/, UndoIcon],
	[/^cancel\b/, KillIcon],
	[/^i.ve saved\b/, CheckIcon],
	[/^select all\b/, SelectAllIcon],
	[/^force (remove|delete)\b/, DeleteIcon],
];

// Tried when the first word is no verb ("Rollback settings").
const NOUNS: readonly (readonly [RegExp, IconType])[] = [
	[/\bsettings$/, SettingsIcon],
	[/^notification/, NotificationsIcon],
	[/^domains?$/, InternetIcon],
	[/ command$/, TerminalIcon],
	// A toggle that narrows a list ("Errors only").
	[/ only$/, FilterIcon],
];

const VERBS: Record<string, IconType> = {
	add: AddIcon,
	new: AddIcon,
	create: AddIcon,
	use: AddIcon,
	save: SaveIcon,
	update: SaveIcon,
	apply: CheckIcon,
	confirm: CheckIcon,
	accept: CheckIcon,
	join: CheckIcon,
	authorize: CheckIcon,
	verify: CheckIcon,
	validate: CheckIcon,
	finish: CheckIcon,
	delete: DeleteIcon,
	remove: DeleteIcon,
	deploy: DeployIcon,
	redeploy: DeployIcon,
	start: StartIcon,
	run: StartIcon,
	resume: StartIcon,
	stop: StopIcon,
	pause: PauseIcon,
	kill: KillIcon,
	restart: RetryIcon,
	reload: RetryIcon,
	rebuild: BuildIcon,
	move: MoveIcon,
	transfer: TransferIcon,
	switch: TransferIcon,
	duplicate: DuplicateIcon,
	copy: CopyIcon,
	paste: PasteIcon,
	pick: ListIcon,
	select: ListIcon,
	choose: ListIcon,
	edit: EditIcon,
	rename: EditIcon,
	change: EditIcon,
	import: ImportIcon,
	export: ExportIcon,
	download: DownloadIcon,
	load: DownloadIcon,
	upload: UploadIcon,
	refresh: RefreshIcon,
	check: RefreshIcon,
	"re-check": RefreshIcon,
	retry: RestartIcon,
	reset: RestartIcon,
	undo: UndoIcon,
	discard: UndoIcon,
	restore: UnarchiveIcon,
	generate: GenerateIcon,
	regenerate: GenerateIcon,
	random: GenerateIcon,
	test: TestIcon,
	connect: ConnectIcon,
	disconnect: DisconnectIcon,
	attach: AttachIcon,
	invite: InviteIcon,
	send: SendIcon,
	resend: SendIcon,
	request: SendIcon,
	open: GoToIcon,
	view: ShowIcon,
	preview: ShowIcon,
	inspect: SearchIcon,
	review: ShowIcon,
	show: ShowIcon,
	reveal: ShowIcon,
	hide: HideIcon,
	clear: CloseIcon,
	decline: CloseIcon,
	clean: ClearIcon,
	prune: ClearIcon,
	enable: TurnOnIcon,
	activate: TurnOnIcon,
	reactivate: TurnOnIcon,
	disable: TurnOffIcon,
	deactivate: TurnOffIcon,
	lock: LockIcon,
	unlock: UnlockIcon,
	unban: UnlockIcon,
	revoke: BlockedIcon,
	leave: SignOutIcon,
	follow: FollowIcon,
	configure: ConfigIcon,
	reconfigure: ConfigIcon,
	set: ConfigIcon,
	raise: ConfigIcon,
	install: DownloadIcon,
};

// "Saving…" keeps the icon of "Save".
const stem = (word: string) => {
	if (VERBS[word] || !word.endsWith("ing")) return word;
	const base = word.slice(0, -3);
	return VERBS[base] ? base : VERBS[`${base}e`] ? `${base}e` : word;
};

/** A label that is only text, or null when the children carry anything else
    (an icon of their own, a badge). */
export function plainLabel(children: ReactNode): string | null {
	let text = "";
	for (const child of Children.toArray(children)) {
		if (typeof child !== "string" && typeof child !== "number") return null;
		text += child;
	}
	return text.trim() ? text : null;
}

/** The icon for an action from its label ("Deploy", "Save ports", "Delete…"),
    so the same action carries the same icon on every button and menu item.
    Null when the label isn't an action the table knows. */
export function actionIcon(label: string): IconType | null {
	const text = label
		.toLowerCase()
		.replace(/(…|\.{3})/g, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return null;
	for (const [pattern, icon] of PHRASES) {
		if (pattern.test(text)) return icon;
	}
	const verb = VERBS[stem(text.split(" ")[0] ?? "")];
	if (verb) return verb;
	return NOUNS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

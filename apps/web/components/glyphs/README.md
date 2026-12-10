# Glyphs

`index.ts` holds every icon the panel draws, named for what it means in the
panel (`AddIcon`, `DeleteIcon`, `ServerIcon`), plus the `IconType` and
`IconProps` types for props that take an icon. Components import icons only
from `@/components/glyphs` (files under `lib/` use the relative
`../components/glyphs/index.ts` so `node --test` can load them). Nothing else
imports an icon package, so changing the set means changing this folder.

Brand logos are not glyphs: they live in `components/icons/`.

## Shapes

- Most shapes come from [Iconoir](https://iconoir.com) 7.12.2 (`icons/regular`
  in the `iconoir` npm package), MIT licensed; the notice is in `NOTICE` at the
  repository root. The paths are copied into `index.ts` with numbers rounded to
  two decimals; there is no runtime dependency.
- Icons marked **ours** in the table were drawn for the panel on the same
  24px grid: round caps and joins, 0.6 corner radius, no fills:
  `BindMountIcon`, `CodeFileIcon`, `EnterKeyIcon`, `FolderOpenIcon`,
  `KillIcon`, `LayersIcon`, `MemoryIcon`, `MoveIcon`, `NoResultsIcon`,
  `PinIcon`, `PinnedIcon`, `PortIcon`, `RestartIcon`, `ServerOfflineIcon`, `SpinnerIcon`, `TableIcon`,
  `ThemeIcon`, `TransferIcon`, `UnarchiveIcon`, `UnlockIcon` and `VariablesIcon`. Several
  start from an Iconoir outline and add our own marks (the folder in
  `BindMountIcon` and `FolderOpenIcon`, the page in `CodeFileIcon`, the
  magnifier in `NoResultsIcon`, the server in `ServerOfflineIcon`, the archive
  in `UnarchiveIcon`, the lock body in `UnlockIcon`, the braces in
  `VariablesIcon`); `RestartIcon` is Iconoir's `refresh` mirrored.

## Behaviour

An icon renders a 24px `<svg>` with `currentColor` stroke, stroke width 2,
round caps and joins, and `aria-hidden` unless it gets an `aria-label`. A
size class (`size-4`) or a parent rule (`[&_svg]:size-4`) sizes it; `size`,
`strokeWidth`, `fill`, `className`, `ref` and any SVG attribute pass through.
The arrows that move on hover inside a `Button` carry `data-nudge`.

Iconoir draws at 1.5 by default; the panel uses 2 so a 16px icon keeps its
weight beside 13px medium text.

## Adding an icon

1. Find the concept in Iconoir's `regular` set (same version), or draw it on
   the grid above.
2. Add `export const <Meaning>Icon = /* @__PURE__ */ glyph([...]);` in
   alphabetical order: a path is a string, any other shape is
   `["circle", { cx, cy, r }]`. Leave out `stroke`, `stroke-width` and
   round caps (the root sets them); keep `fill="currentColor"` for dots.
3. Add a row to the table below.
4. Export only what something imports: `pnpm dead-code` flags the rest.

## Replacing old imports

`node scripts/replace-lucide-icons.mjs` (from the repository root) rewrites
every import of the old icon package in `apps/web` to these names, using the
right-hand column below. It is safe to run again and stops with a list of
names it has no mapping for. See the script's header for details.

## Icons

| Name | Meaning | Source | Replaces (Lucide) |
| --- | --- | --- | --- |
| `ActivityIcon` | Activity, live events | Iconoir `activity` | `ActivityIcon` |
| `AddIcon` | Add, create, new | Iconoir `plus` | `Plus`, `PlusIcon`, `PlusCircle` |
| `AdminIcon` | Administrator role | Iconoir `user-crown` | `ShieldUserIcon` |
| `AllIcon` | "All" in a filter | Ours: a small asterisk | `AsteriskIcon` |
| `ArchiveIcon` | Archive, archived, zip upload | Iconoir `archive` | `ArchiveIcon`, `FileArchiveIcon` |
| `ArrowDownIcon` | Move down, lower | Iconoir `arrow-down` | `ArrowDownIcon` |
| `ArrowLeftIcon` | Back, previous | Iconoir `arrow-left` | `ArrowLeft`, `ArrowLeftIcon` |
| `ArrowRightIcon` | Continue, next, go to | Iconoir `arrow-right` | `ArrowRightIcon` |
| `ArrowUpIcon` | Move up, higher | Iconoir `arrow-up` | `ArrowUpIcon` |
| `AttachIcon` | Attach | Iconoir `attachment` | `PaperclipIcon` |
| `BackupIcon` | Backups | Iconoir `database-backup` | `DatabaseBackup`, `DatabaseBackupIcon` |
| `BindMountIcon` | Bind mount (host folder) | **ours** | `FolderSymlinkIcon` |
| `BlockedIcon` | Banned, blocked, cancelled | Iconoir `prohibition` | `Ban`, `BanIcon` |
| `BookmarkIcon` | Bookmark | Iconoir `bookmark` | `BookmarkIcon` |
| `BranchIcon` | Git branch | Iconoir `git-branch` | `GitBranch`, `GitBranchIcon` |
| `BroadcastIcon` | UDP, broadcast | Iconoir `antenna-signal` | `RadioIcon` |
| `BuildIcon` | Build, builders | Iconoir `hammer` | `HammerIcon` |
| `CacheIcon` | Load the list again from the server | Iconoir `database-restore` | `DatabaseZap` |
| `CalendarIcon` | Days, weeks, months, a date | Iconoir `calendar` | `CalendarDaysIcon`, `CalendarRangeIcon` |
| `ChatIcon` | Chat service without a logo of its own here | Iconoir `chat-lines` | (none) |
| `CheckIcon` | Done, selected | Iconoir `check` | `Check`, `CheckIcon` |
| `ChecklistIcon` | Checklist, steps | Iconoir `task-list` | `ListChecksIcon` |
| `ChevronDownIcon` | Opens below, expand | Iconoir `nav-arrow-down` | `ChevronDown`, `ChevronDownIcon` |
| `ChevronLeftIcon` | Previous | Iconoir `nav-arrow-left` | `ChevronLeft` |
| `ChevronRightIcon` | Next, opens a submenu | Iconoir `nav-arrow-right` | `ChevronRight`, `ChevronRightIcon` |
| `ChevronUpIcon` | Collapse, scroll up | Iconoir `nav-arrow-up` | `ChevronUp`, `ChevronUpIcon` |
| `ClearIcon` | Clear, clean up | Iconoir `erase` | `ListXIcon`, `PaintbrushIcon` |
| `ClickIcon` | Started by hand | Iconoir `cursor-pointer` | `MousePointerClickIcon` |
| `ClockIcon` | Time, hours, schedule | Iconoir `clock` | `ClockIcon` |
| `CloseIcon` | Close, remove from a list | Iconoir `xmark` | `X`, `XIcon` |
| `CloudIcon` | Proxied through the DNS provider | Iconoir `cloud` | `Cloud` |
| `ClusterIcon` | Cluster, swarm | Iconoir `component` | `BlocksIcon` |
| `CodeFileIcon` | Config file, JSON file | **ours** | `FileCodeIcon`, `FileJsonIcon` |
| `CodeIcon` | Code, API | Iconoir `code` | `CodeIcon`, `Code2` |
| `ColourIcon` | Colour | Iconoir `palette` | `Palette` |
| `CommitIcon` | Git commit | Iconoir `git-commit` | `GitCommitHorizontalIcon` |
| `ComposeIcon` | Compose service, several containers | Iconoir `packages` | `CircuitBoard`, `CircuitBoardIcon` |
| `ConfigIcon` | Configuration, limits | Iconoir `control-slider` | `SlidersHorizontalIcon` |
| `ConnectIcon` | Connect, connection details | Iconoir `ev-plug` | `PlugIcon`, `CableIcon` |
| `ContainerIcon` | Container, Docker | Iconoir `cube` | `BoxIcon`, `ContainerIcon` |
| `ContinueIcon` | Continue | Iconoir `skip-next` | `StepForwardIcon` |
| `CopyIcon` | Copy | Iconoir `copy` | `Copy`, `CopyIcon`, `Clipboard`, `ClipboardIcon` |
| `CpuIcon` | CPU | Iconoir `cpu` | `CpuIcon` |
| `DarkIcon` | Dark theme | Iconoir `half-moon` | `MoonIcon` |
| `DatabaseIcon` | Database | Iconoir `database` | `DatabaseIcon` |
| `DeleteIcon` | Delete | Iconoir `trash` | `Trash2`, `Trash2Icon` |
| `DeployIcon` | Deploy | Iconoir `rocket` | `RocketIcon` |
| `DestinationsIcon` | Where data is sent | Iconoir `send-diagonal` | `ArrowRightFromLineIcon` |
| `DeviceIcon` | Device, system theme | Iconoir `computer` | `MonitorIcon` |
| `DisconnectIcon` | Disconnect | Iconoir `ev-plug-xmark` | `UnplugIcon` |
| `DiskIcon` | Disk, storage | Iconoir `hard-drive` | `HardDrive`, `HardDriveIcon` |
| `DocsIcon` | Documentation | Iconoir `open-book` | `BookOpenIcon` |
| `DownloadIcon` | Download | Iconoir `download` | `Download`, `DownloadIcon` |
| `DuplicateIcon` | Duplicate | Iconoir `multiple-pages-plus` | `CopyPlusIcon` |
| `EditIcon` | Edit, rename | Iconoir `edit-pencil` | `Pencil`, `PencilIcon`, `PenBox`, `PenBoxIcon`, `SquarePen` |
| `EmailAddressIcon` | Email address | Iconoir `at-sign` | `AtSignIcon` |
| `EnterKeyIcon` | The Enter key | **ours** | `CornerDownLeftIcon` |
| `ErrorIcon` | Error | Iconoir `warning-circle` | `AlertCircle`, `CircleAlertIcon` |
| `ExportIcon` | Export | Iconoir `upload-square` | `FileOutputIcon` |
| `ExtendTimeIcon` | Extend the time left | Iconoir `hourglass` | `TimerResetIcon` |
| `ExternalLinkIcon` | Opens another site | Iconoir `open-new-window` | `ExternalLink`, `ExternalLinkIcon` |
| `FailedIcon` | Failed | Iconoir `xmark-circle` | `XCircle` |
| `FavouriteIcon` | Favourite | Iconoir `star` | `Star`, `StarIcon` |
| `FileIcon` | File | Iconoir `page` | `File`, `FileTextIcon` |
| `FilesIcon` | Files | Iconoir `multiple-pages` | `FilesIcon` |
| `FilterIcon` | Filter | Iconoir `filter-list` | `ListFilterIcon` |
| `FirewallIcon` | Firewall, exposed ports | Iconoir `pc-firewall` | `BrickWallIcon` |
| `FolderIcon` | Folder, project | Iconoir `folder` | `Folder`, `FolderIcon` |
| `FolderOpenIcon` | Open folder, browse files | **ours** | `FolderOpen`, `FolderOpenIcon`, `FolderTreeIcon` |
| `FollowIcon` | Follow new lines | Iconoir `fast-arrow-down` | `ArrowDownToLineIcon` |
| `ForeverIcon` | Never expires | Iconoir `infinite` | `InfinityIcon` |
| `FormatIcon` | Format text | Iconoir `align-left` | `AlignLeftIcon` |
| `GenerateIcon` | Generate | Iconoir `magic-wand` | `Wand2`, `WandSparklesIcon` |
| `GoToIcon` | Opens a page elsewhere | Iconoir `arrow-up-right` | `ArrowUpRightIcon` |
| `GpuIcon` | GPU | Iconoir `electronics-chip` | `MicrochipIcon` |
| `HealthIcon` | Health check | Iconoir `heart` | `StethoscopeIcon` |
| `HelpIcon` | Help, unknown | Iconoir `help-circle` | `CircleHelpIcon`, `HelpCircle` |
| `HideIcon` | Hide a value | Iconoir `eye-closed` | `EyeOffIcon` |
| `HistoryIcon` | History, past runs | Iconoir `clock-rotate-right` | `HistoryIcon`, `ClipboardList` |
| `HomeIcon` | Home | Iconoir `home-simple-door` | `HouseIcon` |
| `IdIcon` | Identifier | Iconoir `hashtag` | `HashIcon` |
| `ImagePushIcon` | An image was pushed | Iconoir `cloud-upload` | `PackagePlusIcon` |
| `ImportIcon` | Import | Iconoir `import` | `FileInput`, `FileInputIcon` |
| `InfoIcon` | Information | Iconoir `info-circle` | `Info`, `InfoIcon` |
| `InspectIcon` | Inspect | Iconoir `doc-magnifying-glass` | `SearchCodeIcon` |
| `InstallIcon` | Install an update | Iconoir `download-square` | `HardDriveDownload` |
| `InternetIcon` | Domain, public internet | Iconoir `globe` | `Globe`, `Globe2`, `GlobeIcon` |
| `InviteIcon` | Invite a member | Iconoir `user-plus` | `UserPlusIcon` |
| `IpAddressIcon` | Address-level network (macvlan, ipvlan, VIP) | Iconoir `ip-address-tag` | `RouterIcon` |
| `JsonIcon` | Raw JSON | Iconoir `code-brackets` | `BracesIcon` |
| `KeyIcon` | Key, secret, SSH key | Iconoir `key` | `KeyRoundIcon` |
| `KillIcon` | Kill, force stop | **ours** | `OctagonXIcon`, `ScissorsIcon` |
| `LayersIcon` | Layers: images, environments | **ours** | `LayersIcon` |
| `LightIcon` | Light theme | Iconoir `sun-light` | `SunIcon` |
| `LinesIcon` | Lines of text | Iconoir `align-left` | `TextAlignStartIcon` |
| `LinkIcon` | Link | Iconoir `link` | `Link2Icon` |
| `ListIcon` | List, pick from a list | Iconoir `list` | `ListIcon` |
| `LockedFileIcon` | Certificate or key file | Iconoir `privacy-policy` | `FileLockIcon` |
| `LockIcon` | Locked | Iconoir `lock` | `LockIcon` |
| `LogsIcon` | Logs | Iconoir `notes` | `ScrollTextIcon` |
| `MailIcon` | Email | Iconoir `mail` | `Mail`, `MailIcon`, `MailOpenIcon` |
| `ManagerIcon` | Swarm manager | Iconoir `crown` | `CrownIcon` |
| `MemoryIcon` | Memory (RAM) | **ours** | `MemoryStickIcon` |
| `MenuIcon` | Open the navigation on a phone | Iconoir `menu` | `MenuIcon` |
| `MeshIcon` | Overlay network, ingress, round robin | Iconoir `share-android` | `WaypointsIcon` |
| `MetricsIcon` | Metrics | Iconoir `dashboard-speed` | `GaugeIcon` |
| `MinusIcon` | Minus, remove one | Iconoir `minus` | `MinusIcon` |
| `MonitoringIcon` | Monitoring charts | Iconoir `reports` | `ChartColumnIcon` |
| `MoreIcon` | More actions | Iconoir `more-horiz` | `EllipsisIcon`, `MoreHorizontal`, `MoreHorizontalIcon` |
| `MoveIcon` | Move to another project | **ours** | `FolderInputIcon` |
| `NetworkIcon` | Network | Iconoir `network` | `NetworkIcon` |
| `NewProjectIcon` | Create the first project | Iconoir `folder-plus` | `FolderPlusIcon` |
| `NewestFirstIcon` | Newest first | Iconoir `calendar-arrow-down` | `CalendarArrowDownIcon`, `ClockArrowDownIcon` |
| `NewFileIcon` | New file | Iconoir `page-plus` | `FilePlus` |
| `NoResultsIcon` | Nothing found | **ours** | `SearchXIcon` |
| `NotificationsIcon` | Notifications | Iconoir `bell` | `Bell`, `BellIcon` |
| `OfflineIcon` | Offline, not proxied | Iconoir `cloud-xmark` | `CloudOff`, `CloudOffIcon` |
| `OldestFirstIcon` | Oldest first | Iconoir `calendar-arrow-up` | `CalendarArrowUpIcon`, `ClockArrowUpIcon` |
| `OrganizationIcon` | Organization | Iconoir `building` | `Building2Icon` |
| `OverviewIcon` | Overview | Iconoir `view-grid` | `LayoutDashboardIcon` |
| `PackageIcon` | Package, buildpack, registry | Iconoir `box-iso` | `PackageIcon` |
| `PasskeyIcon` | Passkey | Iconoir `fingerprint` | `FingerprintIcon` |
| `PasteIcon` | Paste | Iconoir `paste-clipboard` | `ClipboardPasteIcon` |
| `PatchIcon` | Patches, diffs | Iconoir `git-compare` | `FileDiffIcon` |
| `PathIcon` | Route, path | Iconoir `path-arrow` | `RouteIcon` |
| `PauseIcon` | Pause | Iconoir `pause` | `PauseIcon` |
| `PermissionsIcon` | What a member may do | Iconoir `user-badge-check` | `UserCogIcon` |
| `PinIcon` | Pin to favorites | **ours** | `PinIcon` |
| `PinnedIcon` | Pinned (filled) | **ours** | `PinIcon` |
| `PortIcon` | Port | **ours** | `EthernetPortIcon` |
| `ProtectedIcon` | Protected, verified safe | Iconoir `shield-check` | `ShieldCheckIcon` |
| `PullRequestIcon` | Pull request | Iconoir `git-pull-request` | `GitPullRequestIcon` |
| `QuoteIcon` | Quotation | Iconoir `quote` | `QuoteIcon` |
| `RandomIcon` | Random value | Iconoir `dice-five` | `Dices` |
| `RecordsIcon` | DNS records | Iconoir `list` | `ListTree` |
| `RedirectIcon` | Redirect | Iconoir `maps-turn-right` | `SignpostIcon` |
| `RefreshIcon` | Refresh | Iconoir `refresh-double` | `RefreshCcw`, `RefreshCcwIcon`, `RefreshCw`, `RefreshCwIcon` |
| `RegionIcon` | Region | Iconoir `map-pin` | `MapPinIcon` |
| `RepositoryIcon` | Git repository | Iconoir `repository` | `FolderGit2Icon` |
| `RequestsIcon` | Requests | Iconoir `arrow-email-forward` | `ForwardIcon` |
| `RestartIcon` | Restart, restore | **ours** | `RotateCcw`, `RotateCcwIcon` |
| `RetryIcon` | Try again, reconnect | Iconoir `refresh` | `RotateCwIcon` |
| `SandboxIcon` | Sandbox | Iconoir `square-dashed` | `SquareDashedIcon` |
| `SaveIcon` | Save | Iconoir `floppy-disk` | `SaveIcon` |
| `SearchIcon` | Search | Iconoir `search` | `Search`, `SearchIcon` |
| `SecurityIcon` | Security, roles | Iconoir `shield` | `ShieldIcon` |
| `SelectAllIcon` | Select all | Iconoir `double-check` | `CheckCheckIcon` |
| `SelectorIcon` | Opens a list of choices | Iconoir `arrow-separate-vertical` | `ChevronsUpDown`, `ChevronsUpDownIcon` |
| `SendIcon` | Send | Iconoir `send` | `SendIcon` |
| `SendMailIcon` | Send an email again | Iconoir `send-mail` | `MailCheckIcon` |
| `ServerErrorIcon` | Server error | Iconoir `pc-warning` | `ServerCrash` |
| `ServerIcon` | Server | Iconoir `server` | `ServerIcon` |
| `ServerOfflineIcon` | Server unreachable | **ours** | `ServerOffIcon` |
| `SettingsIcon` | Settings | Iconoir `settings` | `Settings`, `SettingsIcon` |
| `SetupIcon` | Set up, advanced | Iconoir `wrench` | `WrenchIcon` |
| `ShellIcon` | Shell | Iconoir `terminal` | `TerminalIcon` |
| `ShortcutsIcon` | Keyboard shortcuts | Iconoir `key-command` | `KeyboardIcon` |
| `ShowIcon` | Show a value | Iconoir `eye` | `EyeIcon` |
| `SignInIcon` | Sign in | Iconoir `log-in` | `LogInIcon`, `RotateCcwKeyIcon` |
| `SignOutIcon` | Sign out | Iconoir `log-out` | `LogOutIcon` |
| `SnowflakeIcon` | Nixpacks build | Iconoir `snow-flake` | `SnowflakeIcon` |
| `SortAscendingIcon` | Ascending order | Iconoir `sort-up` | `ArrowDown01Icon`, `ArrowDownAZIcon` |
| `SortDescendingIcon` | Descending order | Iconoir `sort-down` | `ArrowDown10Icon`, `ArrowDownZAIcon` |
| `SortIcon` | Sortable column | Iconoir `sort` | `ArrowUpDown`, `ArrowUpDownIcon` |
| `SpinnerIcon` | Working | **ours** | `Loader2`, `Loader2Icon` |
| `StartIcon` | Start, run | Iconoir `play` | `Play`, `PlayIcon` |
| `StaticSiteIcon` | Static site | Iconoir `web-window` | `PanelsTopLeftIcon` |
| `StopIcon` | Stop | Iconoir `square` | `SquareIcon` |
| `SuccessIcon` | Success | Iconoir `check-circle` | `CheckCircle2`, `CircleCheckIcon` |
| `TableIcon` | Table, rows | **ours** | `TableIcon` |
| `TagIcon` | Tag | Iconoir `label` | `TagIcon`, `Tags` |
| `TemplateIcon` | Template | Iconoir `layout-left` | `LayoutTemplateIcon` |
| `TerminalIcon` | Terminal | Iconoir `terminal-tag` | `SquareTerminalIcon` |
| `TestIcon` | Test | Iconoir `flask` | `FlaskConicalIcon` |
| `ThemeIcon` | Theme (light, dark, system) | **ours** | `ContrastIcon` |
| `TimerIcon` | Minutes, collection interval | Iconoir `timer` | `TimerIcon` |
| `TrainIcon` | Railpack build | Iconoir `train` | `TrainFrontIcon` |
| `TransferIcon` | Transfer, switch, TCP | **ours** | `ArrowLeftRightIcon`, `ArrowRightLeft`, `ArrowRightLeftIcon` |
| `TurnOffIcon` | Turn off | Iconoir `switch-off` | `PowerOffIcon` |
| `TurnOnIcon` | Turn on | Iconoir `switch-on` | `PowerIcon` |
| `UnarchiveIcon` | Restore from the archive | **ours** | `ArchiveRestoreIcon` |
| `UndoIcon` | Undo, roll back | Iconoir `undo` | `Undo2Icon` |
| `UnlinkIcon` | Unlink | Iconoir `link-slash` | `Unlink` |
| `UnlockIcon` | Unlock, unban | **ours** | `LockOpenIcon` |
| `UnprotectedIcon` | Turn protection off | Iconoir `shield-xmark` | `ShieldOffIcon` |
| `UpdateIcon` | Update available | Iconoir `arrow-up-circle` | `CircleArrowUpIcon` |
| `UploadIcon` | Upload | Iconoir `upload` | `Upload`, `UploadIcon` |
| `UserIcon` | Account, member | Iconoir `user` | `UserIcon` |
| `UsersIcon` | Members, users | Iconoir `group` | `Users`, `UsersIcon` |
| `VariablesIcon` | Environment variables | **ours** | `VariableIcon` |
| `VerifyIcon` | Check, verify | Iconoir `badge-check` | `SearchCheckIcon` |
| `WarningIcon` | Warning | Iconoir `warning-triangle` | `AlertTriangle`, `AlertTriangleIcon`, `TriangleAlertIcon` |
| `WebhookIcon` | Webhook, event trigger | Iconoir `flash` | `WebhookIcon` |
| `WhatsNewIcon` | A release was installed | Iconoir `sparks` | `SparklesIcon` |
| `WorkerIcon` | Swarm worker | Iconoir `tools` | `HardHatIcon` |
| `WrapIcon` | Wrap long lines | Iconoir `wrap-text` | `WrapTextIcon` |
| `WriteIcon` | Write by hand, raw | Iconoir `edit` | `PencilLineIcon` |

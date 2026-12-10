# UI design principles

How the web app (`apps/web`) is laid out, so new screens fit in. The component kit and
tokens are described in `apps/web/README.md` ("UI kit").

## Structure

- **A header band across the top, the same on every page** (`components/shell/app-header.tsx`).
  One row, 56px (`--header-height`), fixed over the top of the window: on a phone the menu
  button, then the Panara Cloud mark alone (home; the name is not written beside it, owner), and the
  organization switcher when there is more than one; search (⌘K) in the middle; at its end "Update available · x.y.z" while an
  instance administrator has one to install (it opens What's new), the notifications bell,
  keyboard shortcuts and the account menu. Nothing else goes on it: no breadcrumb, no page
  actions, no second bar inside the page. It is a `header` landmark, comes first in the tab
  order after "Skip to content", and its focus rings are lilac. Below it the sidebars and the
  page are one panel whose top corners are rounded (`--radius-frame`), so the band shows
  around them however far the page scrolls. A page sized to the window takes its height
  from `--app-vh` (the window less the band), and anything sticky to the top sits below the
  band. On a phone the band keeps the menu (the sheet), the mark, search and the
  account; the update, invitations and shortcuts move into the account menu. The loading
  screen draws the band empty, so the page doesn't jump.
- **The band's two panels are rounder than a list menu** (24px, rows 40px tall with 14px
  corners and an 18px icon set apart from its label). **Notifications**
  (`components/shell/notifications.tsx`) is a panel in the page grey holding one card: a
  row per thing to act on (a release to install, an invitation), each with a coloured icon
  tile, a bold line, a line of detail and its action as an outline button; empty, it says
  "You're all caught up". The bell counts the rows in a red badge (`--header-badge`),
  the one red on the band, so a new one is seen. **The account menu** is an ordinary
  dropdown, the size of every other menu (owner). It starts with the
  name and email, then Profile, Security and Sessions, then Theme as one row with the three
  themes in a segmented control at its end, then the changelog with the running version,
  then Log out (confirmed, not red: it destroys nothing).
- **Home is where the panel opens** (`/`, `components/dashboard/home`). It greets the
  account by name and time of day, then lists what needs attention as alert cards (the
  release just installed, a newer one for the instance administrator, pending
  invitations), then the setup steps while they are open, then the organization at a
  glance: one strip of counts (projects, services, live, failed, servers), the five
  projects deployed to last and the last five deployments, each in one round card with a
  link to its full page. With no project yet, the strip and the lists give way to one
  alert card that offers the first project. Alerts and the setup steps live here and
  nowhere else (owner): Projects (`/projects`) is only the list.
- **Two sidebars: the main menu, and the menu of the thing that is open**
  (`components/shell/shell-nav.tsx`). Pages that belong to nothing in particular (Home, the
  Projects and Servers lists, What's new, setup) show the main menu at full width (256px)
  and nothing else. Inside a project, a service, a database, a server, Settings, Activity or
  the account, the main menu shrinks to a rail of icons (64px) and a second sidebar (224px, kept narrow so the page gets the room: owner)
  lists that area's sections (`SectionMenu`, `components/shell/section-menu.tsx`). Only
  navigation lives in either. Whether a page has a second sidebar follows from its address
  (`hasSectionMenu`, `lib/section-nav.ts`), so the room is kept from the first paint.
- **The main menu.** Home · Projects · Activity · Servers; then Favorites, only while
  something is pinned; Settings and What's new at its foot. **Projects and Servers are said
  once** (owner): each of those rows holds its own list in a tray right under it, with a
  chevron at the row's end that folds the list (`aria-expanded`; what is folded is
  remembered in the browser) and, on Projects, a + for a new project. There is no second
  "Projects" or "Servers" heading. Favorites keeps a group heading: small faint text
  followed by a hairline. Rows are 40px tall with 14px corners, the page's own row filled;
  Projects and Servers are only marked while a row under them is open. All navigation is
  defined in `apps/web/lib/navigation.ts`, and the menus and the breadcrumb read one slim
  subscription (`projects.navigationTree`, `useNavigationTree`).
- **The rail opens over the second sidebar, it never pushes the page, and it never covers
  the second sidebar whole** (owner). On hover (after about 120ms; it waits about 200ms
  before closing) or when a key moves focus into it, the rail widens to the full main menu
  (here 224px wide) with a soft shadow on its edge (180ms, none with reduced motion). The last 64px
  of the second sidebar stay in view under a dim that fades out a little way into the page
  (`.rail-scrim`), so it reads as open only for now. Escape or leaving it closes it.
  Closed, it shows the main icons, a hairline, each favourite as an icon, and Settings at
  the foot; the open area's icon sits on a tile, and the Activity count becomes a dot.
- **Going into or out of an area is one movement** (300ms, none with reduced motion): the
  main menu closes to the rail while the second sidebar slides out from under it and the
  page moves over, and the reverse on the way out. Entering, the rail starts closed even
  with the pointer on it, so the area's own menu is what shows.
- **The open row's highlight slides to the next row** (owner), in the main menu and in the
  second sidebar, sub-rows included: about 220ms, one highlight on screen at a time, under
  the labels so it never covers one (`RowSlide`, `components/shell/row-slide.tsx`; it
  watches which row is marked open, so a new menu needs only to hold it). It does not slide
  between two different menus, and not at all with reduced motion. An open row keeps its
  fill under the pointer.
- **A sidebar's edge is its own quiet line** (`--sidebar-border`): the page's hairline is
  the sidebar's own grey in light and too bright on its black in dark (owner), so the edge
  between the rail, the second sidebar and the page is a shade darker than the sidebar in
  light and a faint grey in dark.
- **Favorites are pinned by each person.** Project, service and server rows have a pin
  button at their end (on hover or focus; always on touch screens), named "Pin X to
  favorites" or "Unpin X from favorites", with the same words in a tooltip. Pins belong to
  one person in one organization (`favorites` table), at most 20, and a pin to something
  the person can no longer open is not shown.
- **The second sidebar starts with the thing itself**: its icon or logo on a tile, its name
  and its state (a service's status, a server's health, the number of services). Above it
  a quiet "‹ project" row goes back where that leads somewhere (from a service to its
  project). Then the sections, one row each, with their own URL; a row with pages under it
  (a service's Settings, a server's Traefik, Monitoring and Settings) is a button
  (`aria-expanded`) that opens them indented along a hairline, and opens by itself while
  one of them is shown. A project lists its services under a "Services" heading, each with
  its logo and state dot. Organization settings lists all its pages under their group
  headings. Keys 1 to 9 open the rows in order. The open row has the neutral fill; the
  `nav` is named after the thing ("Main" is the other one), and the open row carries
  `aria-current="page"`.
- **Projects is a tree that keeps itself short.** Under Projects the sidebar lists the
  organization's projects; an open project shows its services with their logo and a state dot,
  and the state word in a tooltip. A project with several environments lists them: the one
  being worked in (else the default) is open, the others are one row with a count. More than
  seven services end in "Show all N". A name opens its page, the chevron beside it opens or
  closes the row, and what was opened or closed is remembered on the device. The project
  worked in last is open; past eight projects the list ends in "All N projects".
- **The rows under a sidebar item sit in a tray, not an indent** (owner). The projects
  under Projects and the servers under Servers are in one soft grey box the width of the
  sidebar (`bg-sidebar-well`, 14px corners), right under their row: their mark is in the
  column of the icons above and their name starts under those labels, so no width is lost
  and the box says what they belong to. Only services step in, once, along a hairline
  dropped from their project's mark.
- **Servers** are listed under their row when there is more than one, each with the status
  dot the Servers page gives it. The panel host carries the panel's mark and no dot: nothing
  reports its health. Activity carries a count while something is deploying or queued.
- **A server and a node are different things, and each page says which it is.** Add server
  (`/servers/new`) connects a separate machine: it gets a row under Servers with its own
  Docker, Traefik, monitoring and terminal, and is chosen per service. A node joins one
  server's cluster, so that an application's replicas run on several machines; it has no
  page of its own. A server's Cluster tab opens with those two sentences and a link to Add
  server, and Add server ends with a pointer to the cluster. The tab says "Docker Swarm"
  once; everywhere else it is a cluster.
- **A cluster of one is an empty state.** Every server is a one-machine cluster, so the
  Cluster tab shows no machinery until there is a second node: what a node is for, what it
  needs (a registry, the Swarm ports), and one Add node button, disabled with its reason
  while no registry is connected. The node table and the counts appear from the second node
  on. Add node is a page (`…/cluster/new`): role, ports, Docker, the join command, and a
  check that the node arrived. "Join manually" is a closed row at the end of the tab: the
  join commands are read from the server only when it is opened, and their tokens stay
  masked until revealed. Where a service's replicas are set, one line says they run on its
  server's cluster and how many nodes that is.
- **On a phone both menus are one sheet**, opened by the band's menu button (no floating
  button). It starts with the brand (or the organization switcher). Inside an area it opens
  on that area's menu, whose first row is "‹ Main menu"; the main menu then starts with a
  "‹ <area>" row back to it. Rows are 40px tall there, and opening a page closes the sheet.
- **Settings is a hub, not a list beside the page.** `/settings` lists every page the member
  can open under Organization, Connections, Security and Panel (instance administrators
  only): icon, name, one plain line. Typing filters, the arrows move through what is left,
  Enter opens it, Esc clears. A page opened from the hub has the second sidebar with every
  settings page under its group heading, and no list of its own: what would be a section is
  its own entry. `[` and `]` step to the neighbouring page.
- **One way back, and none where the sidebar already is one.** A page opened from another
  that has no row of its own (a form, a deployment, a member) starts with one quiet link
  to it (`BackLink`: "← API keys", "← Git"), then its title; Escape takes it too, except
  on a form. A page that is a row of the second sidebar has no back link (owner): the
  sidebar is its way around. Never two back links, never a "Parent /" line.
- **A breadcrumb says where you are.** Pages under a project, a service or a server start
  with one line: `Projects / storefront ▾ / production ▾ / web ▾`. A name links to that level;
  its ▾ switches to a sibling and keeps the open section where the sibling has it. Top-level
  pages have none.
- **Sections live in the second sidebar, never in a row of tabs** (owner). No tab row and no
  sections dropdown under a page header. The header is always the thing itself, on every
  section: the service with its deploy button, the server with its status, the project. A
  page under a section (a deployment, a container, "Add domain") keeps that row open in the
  second sidebar and starts with a way back; its title is an h2. Pill tabs are only for
  filters and views inside a page, with two to four short choices (`FilterPills`); their
  labels never break, and where they don't fit the track takes a second line.
- **A choice out of many is a dropdown, not a row of pills** (owner): where the code comes
  from (seven sources), what builds it (six builders), where a compose file comes from. Each
  option keeps its mark, in the list and in the field (`ChoiceSelect`,
  `components/service/choice-select.tsx`).
- **Narrow pages fit, they don't cut.** From a tablet up the sidebars leave the page less
  room than the window suggests, so a page header switches by its own width
  (`@container/head`), not the window's, so a table drops its least needed columns by its own width
  (`@container/table` on the table, `@max-…/table:hidden` on the column), a section's hint
  gives way before it is cut, a page header keeps the title and its buttons on one row with
  the line under both, and a setting row's buttons drop under its text rather than squeeze it.
- **Pill lists never widen the page.** A pill list that doesn't fit scrolls inside itself and
  fades at the edge that hides more.
- **Few sections per service.** Applications and compose: Overview · Source · Deployments ·
  Logs · Metrics · Settings; databases: Overview · Backups · Logs · Metrics · Settings.
- **Source is a section, not a setting.** Where an application's code or image comes from and
  how and where it is built (Source, then Build type with its build server), or where a compose service's file comes from
  and the file itself (Source, then Compose file), on one full-width page: two sections
  split by a hairline and one save bar for both. A Docker image has nothing to build, so
  Build type is one line saying so. Saving stages the change; the bar then says what is
  not deployed and offers the action that applies it, disabled with its reason while a
  deploy runs. Its row carries the dot for these changes, Settings for all others. A
  database has no Source section. When a source deploys by itself is one select,
  "Automatic deploys" (On push, On tag, Off; On image push for an image), over the
  backend's `autoDeploy` and `triggerType`; the mapping is in `lib/service-source.ts`. The
  forms are `components/service-source` (one
  `GitSourceFields` for GitHub, GitLab, Bitbucket, Gitea and a Git URL); what they hold
  and send is `lib/service-source.ts`.
- **A service's or a server's Settings is nested in the second sidebar**: its row opens the
  list of sections, one shown at a time, each with its icon, title, one line and its own
  Save; a section with changes not yet deployed has a dot. `…/settings/<section>` opens that
  section. Never a row of links or tabs above the content. A project's Settings is the same
  (owner): General, Environments, Move and Danger zone are rows under Settings at
  `…/settings/<section>`, never a third list beside the page; a member who sees only one
  section gets a plain Settings row.
- **Pages over overlays.** Anything you read for a while, stream or would share has its own
  URL: deployment detail with build log, live logs, terminal, metrics. Logs and terminals are
  never in a dialog or drawer.
- **Dialog or page.** A dialog for edits of three fields or fewer, otherwise a focused page.
  No side sheets, no tabs inside tabs.
- **Settings split by scope**: personal (avatar menu), organization (Settings) and instance
  (instance administrators only).
- **Hide what people can't use** (`usePermissions()`); hide the organization switcher when
  there is only one organization. A URL the member's role doesn't include (a server, the
  Servers page, a project or a service they were not given) is one calm page,
  `AccessDeniedState`: "You don't have access to this server", why, and one button back.
  Never the error page, and never a list of what they may not open. The dashboard's error
  boundary shows the same page for a permission refusal it did not expect
  (`lib/access-denied.ts`).

## Actions and state

- **One primary action, state-aware.** A single button in the service header: Deploy,
  Redeploy, "Deploy 3 changes", "Deploying… 1:24", Start, Queued; everything else in its menu.
- **Staged changes.** Edits save without applying; the header button then offers the lightest
  action that ships them (reload, rebuild or deploy), with review and discard.
- **One status vocabulary everywhere** (dot + word): Live, Deploying, Queued, Failed, Stopped,
  Not deployed, Degraded; health as "2/2 healthy" next to it. In the command menu a
  service's status is the dot and its word at the end of the row (owner), never a dot alone
  after the name.
- **An action that can't run is disabled and says why.** Which service actions are possible
  in which state is one table, `serviceActionState` in `apps/web/lib/service-actions.ts`;
  the header, menus, lists, bulk bar, command menu, shortcuts and settings all read it
  (`useService().actions` inside a service, `useServiceActionStates` in a list). Never write
  the condition on a screen. Pass the reason as `disabledReason` to `Button`,
  `DropdownMenuItem` or `CommandItem`: a few plain words ("Deploying…", "Stopped", "Server
  offline"), shown as a tooltip on hover and focus for a button and at the end of the row
  for a menu item. While a job runs the primary button shows it with Cancel.
- **Nothing to restart until a deploy succeeded.** Restart, Start, Stop and everything else
  that acts on what a deploy creates are disabled with "Nothing is deployed yet. Deploy
  first." until one has succeeded, however the first deploy ended (failed or cancelled).
  The backend refuses them with the same words (`assertDeployed`).
- **A deploy its user cancelled did not fail.** The deployment reads "Cancelled" (grey) in
  the list, on its page, on Overview and in Activity; the service goes back to what it was
  before the deploy, so a cancelled first deploy reads "Not deployed" and a cancelled
  redeploy leaves "Live" or "Stopped". No failure notification is sent.
- **A cancel that came too late says so.** Cancel stops work that is still going; once the
  new container is starting, the deploy finishes. It is then listed as what it is (Live),
  its page reads "took 12s · cancel arrived too late", its log ends with a line that says
  the same, and whoever pressed Cancel gets the toast "Too late to cancel" instead of
  "Cancelled". Every Cancel goes through `useCancelJob` (`components/shared`); `CancelOutcomes`
  in the app shell says "Cancelling", then how it ended, also after the button that was
  pressed is gone.
- **One dialog deletes services** (`DeleteServicesDialog`, `components/service`): from a
  project's list and its bulk bar, a service's own danger zone, and the dialog that deletes
  a server (for the services still on it). Deleting
  the services alone is Cancel or Delete: containers and configuration go, volumes stay.
  "Also delete volumes" is off until ticked, and ticking it asks for the service's name (or
  "delete" for several) before Delete enables. It is about the service's own volumes (the
  named volumes an application or database mounts, the ones a compose project created),
  never Panara Cloud's own, and a volume goes only when nothing else uses it. Once ticked,
  the dialog lists each volume the panel knows as "is removed" or "is kept: still used by
  …" (from the definitions in the panel; a compose file in Git is only described). The
  server checks containers when the removal runs, and each volume it kept is a warning
  toast with the reason once the job ends; the job's log has every volume.
  When no selected service has a volume the option is disabled and says so. A deploy that
  is running is stopped first, and queued jobs are cancelled.

## Visual language

- **Neutral greys, one violet accent.** The shell has three greys, each a clear step from
  the next, in the same order in both themes: the sidebar is the darkest, the page sits
  between, and cards, tables, stat tiles, menus and dialogs are the lightest. Light: sidebar
  `#e4e4ea`, page `#f4f4f6`, surfaces white behind a soft hairline. Dark (the default):
  sidebar `#0b0b0d`, page `#1c1c1f`, surfaces `#26262a`, dialogs and sheets `#2c2c31` (a step
  above the cards they open over), fields and wells `#141417`. A dropdown (menu, select list,
  context menu, popover) is the page's own `#1c1c1f` with the strong edge and a shadow, as the
  notifications panel is; cards inside it are `#26262a`, the same grey a table has. A field's edge (`--input`) is
  clear in light and quiet in dark (`#36363c`): there the darker fill sets the field apart, and
  a bright ring around every search field and filter was too much (owner). Inside a dialog
  or a sheet the greys are retuned to its lighter colour (owner): a field is `#232327`, a
  small step below the dialog instead of the page's near-black well, and its edge
  (`#484850`), the divider (`#414148`) and a disabled button's fill (`#3b3b42`) rise with
  it, so none of them is lost and none stands out. Keep
  the steps: neighbours differ by about 1.13:1 or more, so the sidebar never reads as the
  page (owner). Surfaces are flat and neutral, at most a 1px drop; the violet light lives
  only on buttons, dialogs and the header band. Never a border inside a border.
- **The header band is the one violet surface, in both themes.** One gradient of the
  studio's violets runs along it, the deepest (`#1e0b45`) at both ends and the button's
  edge colour in the middle, under a faint sheen from the top (`--header-gradient`). The
  sidebar and the page sit under it as one sheet with four round corners, inside a slim
  frame of the band's deepest violet from a tablet up (`--frame-gap` 8px, `--radius-shell`
  28px; a phone keeps its full width with 20px corners). The band, the frame and the four
  corner pieces are a single masked layer, so the gradient runs through the corners without
  a seam. A bar that sticks to the bottom of the page stops above the frame
  (`bottom-(--frame-gap)`). Text and icons on it are white, quiet ones white at 80%
  (`--header-fg`, `--header-fg-muted`: 15:1 to 7.7:1 and 10:1 to 5.5:1 along the band).
  The search field and the chips are a dark well (`--header-field`) behind a soft lilac
  hairline (`--header-field-border`, never plain white: it reads as a hard outline on the
  violet), so their text keeps 8.7:1 or more; hover is a white wash (`--header-hover`).
  The search field is the roundest control on the band (12px). Inside `.app-header` the kit's ink, muted text, hover fill,
  hairline and ring take these, so ordinary controls read on it. Controls on it keep the
  classic radii (10px, 8px for small ones); only the avatar is round. Toasts open under
  the band, never over it.
- **The band dresses for a theme** (`lib/seasons.ts`, `components/shell/header-scene.tsx`,
  `components/shell/scenes/`). One theme for now (owner, 2026-12-08): Christmas, for the
  whole of December, on the band's own violet with no blue or green in it. Its drawing is
  settled: leave it as it is. A small animated scene plays in the band; a later theme may
  also trade the violet for its own colours (`--header-band`, `--header-deep` and
  `--header-bg` under `html[data-season]`, so the frame and corners follow). Rules the
  owner set, for every theme:
  - **The scene is staged in the band's one empty stretch**, between the organization and
    search, and fades out at both ends. Nothing of it passes behind a control and nothing
    reaches the band's corners or the screen's edges; the floor (the snow hills) ends
    inside the stretch too.
  - **Lively, not busy.** Things move (snow, lights, a sleigh), but a scene that feels
    like "too much" is cut back: few pieces, slow loops.
  - Below 1024px search is a button, so the stretch keeps its room; on a phone the scene
    takes the whole gap between the mark and search.
  - Decoration only: no clicks, hidden from screen readers, white text on every band
    colour at 7:1 or better, and with reduced motion a still scene stays.
  A scene is one file in `scenes/` with a sky (what moves), a floor and standing pieces
  that appear as the stretch widens; everything is drawn in code, no image files. The
  account menu shows a "Christmas header" switch while the theme is on, kept in the
  browser; off, the band is the usual violet. To look at it on any day, open any page
  with `?season=christmas`; it lasts for the tab, and `?season=none` ends it. All the
  drawings are ours.
- **Violet for action; colour otherwise means state.** The violet is the primary button,
  focus, links, badges, charts, the active tab's underline and small marks (deploying).
  Selection is neutral (owner): the open row in the sidebar and the section list is a
  raised surface in the card colour (white in light, `#26262a` in dark); selected table,
  tree and log rows (`#ebebf0` / `#35353b`), a pressed toggle and the checkmarks in menus
  are grey. Badges are a soft
  tinted fill with coloured text (darker in light to pass AA); progress and meter tracks
  are a light violet-grey (`bg-track`). Tinted surfaces are kept for three places (owner):
  an alert card at the top of a page, the open step of the setup list and the icon tiles
  in notifications (`components/ui-kit/callout.tsx`). A tone (`tone-violet` for news and
  optional steps, `tone-warning` for something the panel needs, `tone-danger` for something
  broken, `tone-success` for done) gives a wash that fades in from the plain surface
  towards the far edge (`tone-wash`) and the face of the icon tile (`tone-tile`). An
  alert card (`Callout`) has a bold line, one line of detail, one or two actions, its icon
  tile at the far edge and an optional close button; a note about one field or one section
  stays the plain `AlertBlock`.
- **Violet as text is the link colour** (`text-link`): the deeper violet in light and lilac
  in dark, since the fill violet is only 4.35:1 on the dark surface. Links and the soft badge
  use it; the fill violet is for surfaces and edges.
- **Buttons keep the studio faces.** Primary is the violet gradient (`#8B5CF6` to
  `#6D28D9`) with its inner light and a small violet glow, the same in both themes;
  destructive is the same bevel over red; secondary is a raised grey; outline is the
  surface behind a hairline; ghost is grey text. Text on them is neutral, a split button's
  chevron follows its half. A disabled button is one neutral grey whatever its variant, so
  nothing that can't run reads as violet or red.
- **Floating surfaces** (menus, selects, popovers, the command menu, sheets, dialogs)
  are the surface colour behind one hairline (`border-popover-border`, the strong
  border in dark); in dark they are a step lighter than a card (`--popover`), so a menu
  opened over a card does not merge into it. A toast is brighter than any of them (owner):
  pure white in light, pure black in dark (`--toast`), with 12px of padding around an 18px
  state icon and 14px text. The row under the pointer or the keyboard takes `bg-accent`, a
  translucent lift that shows on the surface in both themes; a selected row (a file in a
  tree, a table row) takes `bg-selected`, a neutral tint, and a table row under the
  pointer takes the lighter `bg-row-hover` so the two differ side by side. Dialogs carry the studio's
  deep drop and violet halo (`shadow-dialog`) over a blurred `--overlay`. A tooltip is the
  studio's dark chip in both themes.
- **Every colour is a token.** No raw Tailwind palette class (`text-red-500`) and no hex in
  components; user data (a tag's colour) and brand logos are the exceptions.
- **Shapes.** Badges and pill tabs are fully round; buttons and fields 10px (8px for
  small buttons and menu rows); tables, panels and menus 14px; dialogs 20px. Not the
  studio site's pill buttons (owner). The mark is monochrome; only the app icon puts it on violet.
- **Lists are tables**, not card grids. Cards only for choices (service type, templates).
  No icon tile per row unless the icon tells rows apart.
- **Monospace only for values people scan or copy** (tables, detail fields, code, logs), never
  inside sentences. Sentence case everywhere.
- **Icons for recognition.** Real logos for anything that is a brand (git providers,
  databases, registries, storage, DNS, notification channels, well-known images);
  one glyph per concept, the same one in the sidebar, section titles, menus and empty
  states (glyphs come only from `apps/web/components/glyphs`: Iconoir shapes and our own,
  stroke 2, 16px beside text); a neutral monogram tile for things users name themselves. One mark per row, never on
  form labels or plain values.
- **Buttons and options find their own icon.** A text-only button or menu item gets the icon
  of its verb (`apps/web/lib/action-icons.ts`); a text-only option in a select, a pill row, a
  tab list or a menu's checkboxes gets the mark of what it names: a glyph, a logo or a status
  dot (`apps/web/lib/option-icons.ts`). A list is marked whole or not at all, and one whose
  rows would all repeat one glyph stays bare. A list of things people named says what it
  lists with `names` (`<Select names="server">`, `FilterSelect`): a project gets its
  monogram, a server, an environment, a registry, an SSH key, a volume and the rest the
  glyph the sidebar and Settings use for it, and the options beside the names ("All",
  "None", the Panara Cloud host) keep their own mark. `autoIcon={false}` opts out.
- **Keyboard-first**: ⌘K for search and actions, `g`+letter navigation, `/` to search, `?` for
  shortcuts. The full list is under [Keyboard shortcuts](#keyboard-shortcuts).

## Page anatomy

- **One header per page** (`PageHeader`): title, one line, one primary button. Then an
  optional toolbar row (search, then a `Tabs` pill list for filters, 36px high), then content.
- **Overview pages**: a `StatStrip` of key facts under the header, then `Section`s (h2, hint,
  action over one hairline), 32px apart. An empty section is one muted sentence.
- **Charts over time are one component** (`MetricChart`, `components/ui/metric-chart.tsx`):
  server monitoring, a service's Metrics and a container's live usage all use it. Readings
  denser than the plot can show are grouped into buckets on the clock, sized so a point gets
  at least 4px (`lib/chart-series.ts`): the line is the bucket's average in violet
  (`--chart-1`) over a faint band from its lowest to its highest reading, and a single line has a fill that fades out
  under it. Rates (network, disk I/O) keep the bucket's peak instead, so a burst is not
  averaged away. An outage stays a gap. Short ranges show every reading. A server's ranges
  from 6 h on arrive already bucketed by its monitoring service (`points` instead of
  `readings`), a few hundred buckets sized to the plot, and only the newest is re-read on
  refresh; the time axis covers the whole range (`domain`), so a range older than the
  readings there are shows that part empty. A range longer than the history kept is
  disabled and says how long it is kept. Two lines are violet
  and grey with a key; a dashed line is an alert threshold, a limit or a deploy. Other
  charts take `--chart-1` to `--chart-5`: violet, ink, lilac and two greys.
  Hovering shows the time, the average and the range, and the charts of a page share the
  hover position. Nothing animates when readings arrive.
- **Every page uses the full width.** No page, section or form caps its own width; only
  overlays (dialogs, popovers), the sign-in screens, truncated cells and lines of prose do.
- **Form pages** follow [Forms](#forms). Settings sections not moved yet still use a
  `FieldGrid` with Save at the end of the section, or one `FormFooter` for a page of
  sections that belong together (a service's Source).
- **First run is a checklist, not a wizard.** On a fresh installation the instance
  administrator lands once on "Set up your panel" (`/setup`): a numbered list of one-time
  installation settings (panel domain and HTTPS, server IP, direct port, email, two-factor,
  panel backups, Git). Each step is a number or a check, one line of why, and its small
  form inline or a button to its Settings page; optional steps never block, and Finish and
  "Skip for now" both end it. The same steps sit on Home until the
  required ones are done or the list is dismissed: one round card (20px, 6px of padding and 6px between rows) of rows with 14px corners,
  each a circle or a check, the step's name, Required / Optional / Done (under the name on
  a phone) and a chevron in a small outline button. A row opens (one
  at a time, the next thing to do first) to one line of why, the step's action and its
  icon tile over a wash of its tone: amber for a required step, violet for an optional
  one, green for one that is done. Nobody is walked through creating a project,
  and adding servers has its own page under Servers.
- **Logs are one component** (`LogViewer`, `components/dashboard/docker/logs`): container
  logs, build logs and job output all use it. One row per entry: time, level in its colour,
  then the message in monospace, cut at the edge; error and warning rows carry a faint tint.
  A row says each thing once: the timestamp and level a program prints are the Time and
  Level columns, not the start of the message (its own time is in the detail when it says
  another moment), and a line that ends in JSON shows its message, the logger muted beside
  it and at most four fields. A line that continues the one above (a stack frame, a
  statement detail) stays with it instead of becoming a row, and a step marker is a quiet
  divider. A container that tails several files is one list: the `==> file <==` header is
  not a row, each line names its file in a Source column, and that column and its filter
  appear only when there is more than one source.
  Clicking a row, or Enter on it, opens the whole entry beside the list (full width on a
  phone): message, attached lines, JSON as a tree that folds (or the fields of a logfmt
  line), time in local and UTC and the raw line, each with a copy button; ↑ ↓ move between
  entries, Esc closes. The toolbar is search (how many lines are listed is written inside
  it), a level filter, then the page's own pickers; order, wrap, copy and download sit at
  the end. Lines are parsed once as they arrive (`lib/log-entries.ts`); the list is
  virtualised.
- **Logs, the terminal and code editors share one well and one palette.** The well is
  `bg-terminal`; its quieter text (time, level, keys) is `text-terminal-muted` or
  `text-terminal-faint`, solid greys that pass AA on plain and on tinted rows, never the
  ink at an opacity. ANSI colours are the `--ansi-*` tokens, each at least 4.5:1 on the
  well in both themes; xterm.js takes them from `lib/terminal-theme.ts`, which a test keeps
  equal to the CSS. A search match is `bg-mark` (the studio's warn), a selected row
  a light ink fill with an ink edge. CodeMirror editors (`components/shared/
  code-editor-theme.ts`) sit in the same well and colour code with the same tokens: keys
  violet, strings green, numbers and booleans amber, variables blue, comments grey.
- **Newest on top.** Every list on the shell shows the newest row first and new rows arrive
  at the top. The order button in the toolbar turns it to oldest first (a transcript reads
  better that way); the choice is remembered on the device per kind of list. Only rows are
  turned over: an entry's attached lines read top to bottom, a step's title stays above the
  lines of its step, and copy and download are always oldest first.
- **Live is one button, in one place.** The heading row of a list that follows ends in a
  slot of its own with Pause, or Go live when paused; nothing else is there, so no heading
  moves, and rows leave the same room when a column's heading would sit under it. Scrolling
  away from the newest row or opening a row pauses; scrolling back or closing it resumes,
  and Pause holds until Go live. While paused the list does not move; when rows arrived
  meanwhile the same button counts them ("Go live · 9 new"), as a badge on the button where
  the list has less room, and nothing floats over the rows. Older history loads past the
  oldest row without moving what is on screen.
- **Anything that reads like a log uses the same frame** (`ViewerShell`, same directory):
  it takes column definitions and a detail panel and owns the toolbar, the heading, the
  rows, the selection, the keys and the tail. Requests (`RequestsViewer`) is its second
  user: its own columns, the status coloured the way a level is (2xx quiet, 3xx blue, 4xx
  amber, 5xx red). A new list of events starts from the shell, not from a table. The output of a job that has no page of its own is at `/activity/jobs/<id>`.
- **Empty and error states**: a whole empty list is a compact dashed `EmptyState`. A failure
  is a plain sentence, with the raw message as a small mono line under it only when it helps.

## Forms

A form is a page, or a section of one, built from the pieces in `components/ui-kit/form.tsx`
with react-hook-form and a zod schema. The domain form (`components/forms/domain-form.tsx`)
and the backup schedule form (`components/forms/backup-schedule-form.tsx`) are the
reference. Pure rules (defaults, the schema, what is sent) live in a `lib/*-form.ts` file
with tests; the component only lays them out.

**Where it lives**

- **Three fields or fewer is a dialog; more is a page.** Never a side sheet, never a dialog
  that scrolls. A form page has its own URL (`…/domains/new`, `…/backups/<id>`), so it can
  be linked, reloaded and left with Back.
- **One component creates and edits.** It takes the record's id or nothing. Editing, it
  shows `FormSkeleton` while the record loads and `NotFoundState` when it is gone; the
  stored values become the form's defaults (`…Values(stored)`), and a live update of the
  record replaces them only while nothing has been typed. The title says which it is
  ("New backup schedule", "Edit backup schedule"); the fields and their order do not change.

**Layout**

- **A form page starts with `FormPageHeader`**: one back link to the list it came from, the
  title ("New registry", "Edit registry") and one muted line on what the record is for.
- **Groups, not boxes.** `FormBody` holds `FormGroup`s split by one hairline. A group has a
  short title and at most one line under it; from about 900px wide they sit in a 15rem
  column on the left and the fields on the right, below that above the fields. No card, no
  border around a field set, no group with one field unless it has to stand apart.
- **Fields are full width, one per row.** Two short fields that belong together (host and
  port, service and database) share a `FieldRow`, which puts them side by side only when
  there is room. Nothing is capped at a width, and nothing goes three across.
- **A field is label, control, then one line** (`FieldBlock`, `TextField`, `SwitchField`,
  `ChoiceField`). The label sits above, in the body size; the line under the control is the
  hint, or the error in its place, never both. A hint says what the value does or what
  happens with it, not what to type. A tool for the field (generate, load the list) is an
  icon button at the end of the control, with its name as the tooltip.
- **A switch leads its row**: the switch, then its label and hint. Its effect shows at once:
  fields it turns on appear under it, fields it turns off disappear.
- **Optional is marked, required is not.** Most fields are required, so only the others
  carry a muted "Optional" after the label. Required means the form cannot be saved
  without it; a field with a server default is optional, and the default is its
  placeholder ("3000", "All").
- **Defaults are values, placeholders are examples.** A field that has a sensible value
  starts with it ("/", Enabled on). A placeholder shows the shape of a value
  (`api.example.com`, `0 3 * * *`) or, for an optional field, what empty means; it never
  repeats the label.

**Long forms**

- **Ask first for the choice that changes the rest.** The engine, the provider or the kind
  is the first field; the fields that depend on it appear under it once it is made, and
  changing it clears only the values that no longer apply.
- **A choice of two to five kinds is a `ChoicePicker`**: a row of option buttons, each with
  its mark, the chosen one in neutral grey. More options, or names the user made (storage,
  services), are a `Select` with their marks (`SelectField` for a plain list). A yes/no is
  a switch.
- **Two or three one-word options are a `SegmentedToggle`** (Member / Admin): one grey
  track with the chosen option raised on it in the surface's colour, never a black or
  violet fill. The track is as tall as a button of the same size (28, 32 or 36px) and only
  as wide as its options need; `stretch` fills the row where that is wanted. What the
  choice means goes in the line under it, not in the option's label.
- **Rarely needed settings go under one `FormDisclosure`** ("Advanced routing") at the end:
  its title, a chevron, and one line that says what is inside. It opens by itself when the
  record already uses one of its settings, and when a field inside it has an error. There
  is one per form; a form that needs two is two forms.
- **A page of many small settings is a page of disclosures** (owner, the exception to one
  per form): a service's Cluster settings (`…/settings/advanced/swarm`; the page says "Docker Swarm" once, in its first line, and is a cluster everywhere else) is eleven
  `FormDisclosure`s down one `FormBody`, each its own form with Clear and Save in its
  `SectionActions`, because each saves one setting on its own. A section's title and
  one line of what it is stay on the left; while it holds nothing it is closed and its
  `closed` line says so where the fields would be ("Not set: the image's own health check
  runs"), and it opens by itself once it holds a setting. No list of sections beside it:
  the closed rows are the index. The link to such a page says how many sections are set
  ("3 of 11 customized").
- **Durations are typed in seconds**, even where Docker stores nanoseconds; the form
  converts (`lib/swarm-settings-form.ts`).

**Validation**

- **Nothing is red before the first save.** Fields are checked when the form is sent; from
  then on each field is checked again as it changes, so an error goes away as soon as it is
  fixed. Checking on blur moves the layout under the pointer and is not used.
- **The error replaces the hint**, under its field, with the alert mark, in red. One short
  sentence that says what to do: "Enter a hostname, such as app.example.com", "Use a port
  from 1 to 65535", "Choose where the certificate comes from". No "invalid", no "is required", no field name in capitals.
- **Focus goes to the first field with an error**, opening the disclosure it sits in, and
  the save bar says how many fields need attention; clicking that goes back to the first.
- **The server's refusal shows in the save bar** ("Couldn't save." and its message) and as
  a toast; the values stay as they were typed.

**Secrets**

- **A secret is written, never read back.** It is a password field. Creating, its hint says
  it is stored encrypted and never shown again; editing, it is empty with the placeholder
  "Saved" and the hint "Leave it empty to keep the saved password". Only a value typed is
  sent. A generated secret is shown once, with a copy button, on the page that made it.
- **A credential the backend sends back masked** (`********`) shows empty with "Saved" too,
  and the form sends the mask again when it is left empty, so the backend keeps the stored
  value (`lib/saved-secret.ts`).

**Test connection**

- A form that reaches another system (storage, a registry, a Git provider, a notification
  channel) has a "Test connection" outline button at the end of the group of fields it
  uses, not in the save bar. It tests the values as typed, so it never needs a save first.
  While it runs the button spins; the result is one line next to it, green with a check and
  what was reached ("Connected to bucket backups"), or red with the reason. Typing in one of
  those fields clears the result. A failed test does not block saving.
- `TestConnection` is that button. Its `run` resolves to what was reached, throws with the
  reason, or returns null when a field it needs is empty (that field shows why);
  `disabledReason` says why it can't run yet and is written in grey beside the button, not
  only in its tooltip (a tooltip is never the only place something is said: a phone has no
  hover); `label` renames it where "Test connection" would be wrong ("Send test" for a
  notification channel); `afterFailure` puts one way on beside a failed result ("Authorize
  on Gitea").
- **Choosing a kind that changes the form** (a DNS provider, a Git host) is a row of
  choice chips with the brand's logo, labelled like a field, never a tab row, for up to
  about six kinds. A `Choice` takes its logo from its label (`lib/option-icons`) or carries
  its own `icon`. With more kinds than that (the twelve notification types) it is one
  dropdown instead (`SelectField` with an `icon` per option): every option shows its logo
  and name, the chosen one shows both in the field, and the menu is the size of every
  other dropdown (owner).

**The save bar**

- **`FormBar` is pinned to the foot of the window**, one hairline above it, as wide as the
  form. Left: where the form stands ("Unsaved changes", "2 fields need attention", or why a
  save failed). Right: Cancel (quiet, no icon) and the primary button, which names the
  verb and the thing creating ("Add domain", "Create schedule") and is "Save" editing.
- **Editing, the button waits for a change** ("No changes" on hover). Creating, it is always
  on, so pressing it shows what is missing.
- **Saving** spins the button and turns its label into "Saving…" or "Creating…"; the form
  cannot be sent twice. Success is a toast with what happened ("Domain added") and a return
  to the list the form came from, where the row shows the change.
- **Leaving with unsaved changes asks first** ("Leave without saving?", Keep editing or
  Discard changes): Cancel, any link in the app, and closing or reloading the tab. Nothing
  asks when nothing changed.
- **A form that is one section of a settings page has no pinned bar.** Its last row is
  `SectionActions`: why the save failed on the left (`FormSaveError`), its buttons on the
  right (Discard when there is one, then Save, which waits for a change). A dialog form puts
  `FormSaveError` under its fields, above the footer.

**Keyboard**

- Tab order is reading order: the fields from top to bottom, the disclosure, then Cancel and
  the primary button. Creating, the first field has focus on load (not on touch screens,
  where it would open the keyboard); editing, nothing does.
- Enter in a single-line field sends the form, except in a field with its own Enter (the
  middleware list adds the typed name). ⌘S and ⌘↵ send it from anywhere on the page.
- Escape closes an open select or menu and otherwise does nothing on a form page: a stray
  key never drops what was typed. Leave with Cancel or the back arrow.

**Empty and loading**

- Loading a record shows the form's groups as grey bars (`FormSkeleton`), not a spinner.
  A list a field needs (storage, services) loads inside the field: the select shows
  "Loading…", its hint says what is being read.
- A choice with nothing to choose from says so in the field and links to where it is made
  ("No S3 storage yet. Add S3 storage"); the form does not hide or disable itself.

## Keyboard shortcuts

`?` opens this list in the app (`components/shell/shortcuts-dialog.tsx`); the matching rules
are in `lib/dashboard/shortcuts.ts`. ⌘ is Ctrl outside macOS. Single keys and `G` sequences
do nothing while you type in a field (the code editor and the terminal count as fields) or
while a dialog, menu or popover is open; ⌘S and ⌘↵ still work there. A digit or a symbol
(`?`, `/`, `[`, `]`) is matched by the character typed, so it works on any layout; a letter
typed on a non-Latin layout counts as the Latin letter of the same key. A key that `G` does
not continue still does what it does alone. A new shortcut goes in both files.

The list is a panel like the notifications one: the groups are cards on the page grey, a
row is the action and its keycaps, "then" between keys pressed one after the other and
"to" for a range. The filter matches an action or a group's name.

| Where | Keys | What |
|---|---|---|
| Anywhere | ⌘K | Command menu |
| | `?` | The list of shortcuts |
| | Esc | Close; on a detail page (a deployment, a job, a page with a back link) go back |
| | ⌘↵ | Confirm a dialog or the deploy review |
| Go to | `G` `H`, `G` `P`, `G` `A`, `G` `R`, `G` `S` | Home, Projects, Activity, Servers, Settings |
| | `G` `U` | Your account |
| Side menu and sections | `1` … `9` | Open one of the first nine rows of the second sidebar |
| | `[`, `]` | Previous, next settings page or section |
| Inside a service | `G` `O`, `G` `C` | Overview, Source (applications, compose) |
| | `G` `D` | Deployments (applications, compose) |
| | `G` `L`, `G` `M` | Logs, Metrics |
| | `G` `B` | Backups (databases) |
| | `G` `E` | Environment variables |
| Inside a server | `G` `O`, `G` `C`, `G` `T`, `G` `M` | Overview, Containers, Terminal, Monitoring |
| Lists and forms | `/` | Search or filter |
| | `J`, `K` | Next, previous row of a table |
| | ↵ | Open the row |
| | `X` | Select the row |
| | ⌫ | Delete the selected services (asks first) |
| | `C` | The page's New, Add, Create or Invite button |
| | ⌘S | Save |
| | ⌘↵ | Save or create a form |
| Log viewer | ↑, ↓ | Previous, next entry |
| | ↵, Esc | Open the entry, close it |
| | ⌘C | Copy the entry (when no text is selected) |

The `G` keys inside a service or a server exist only for the sections its second sidebar
lists: a database has no Deployments, a server that isn't set up has no Containers or
Monitoring. Deploy, restart, start and stop have no key of their own on purpose: run them
from ⌘K (it lists them for the open service, with the same confirmations as the service's
menu) so they can't fire by accident.

# GIS AI Assist

Windows-first implementation of the request → unattended AI → human-approved GIS action loop in the BRD.

## Quick start (Windows)

You need two kinds of machine. They can be the same PC.

- **REMOTE** (a GIS machine, where people use the app): double-click **`start-remote.bat`**.
- **HOST** (the AI Host, which runs Claude Code): double-click **`start-host.bat`**.

On the first run, each script installs packages and creates `.env` with this PC's name and user. It then asks for the URL of a **private** GitHub repo for the shared data; create an empty one first. Use the same URL on every machine. The first machine to run creates the repo's first commit. The host script also installs Claude Code and asks you to sign in once. Later runs skip all of this and just start. Keep the windows open.

## Run locally

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

Open `http://localhost:5173`. Data is stored as append-only JSON in `data/` and is intentionally ignored by Git.

## AI host

Configure the relay and AI command in `.env`, then run:

```powershell
npm run ai-host
```

The host takes a single-instance lock, performs a catch-up inbox check, listens for content-free `ai-request` signals, runs a periodic fallback check, and writes readable daily logs plus raw round output.

**What the AI is doing.** `logs/AI Host <date>.log` shows each round step by step in plain words, with the machine on every line and where each step's information came from, for example `Looking at picture SS0003.png   <- picture from the asker (via data store)`. Each round ends with its duration, its cost, the AI's summary, and the actions that are waiting for a person on the GIS machines. Claude's full output for the round is in `logs/raw/`.

**Cost.** A round stops at `GIS_AI_ROUND_BUDGET_USD` ($8 by default). With `GIS_AI_DAILY_BUDGET_USD` set, no new round starts once the day's rounds have cost that much. Every round is recorded in `data/rounds/` (time, requests, duration, cost, outcome). A request is never paid for twice in the same state. If a round finishes without answering it, or stops at a limit, the request is held until something about it changes (a follow-up, an action result) or the host restarts. A round that fails on an API or network error is tried again at the next checks, at most `GIS_AI_ROUND_RETRIES` (5) times.

**Chat sessions on the host.** `npm run ai-host:status` says whether the host is running and what today's rounds cost. The `/gis-ai-inbox` command checks it first and leaves the inbox to the host when it is running. `npm run ai-host:stop` stops a host whose window is gone; `start-host.bat` offers this when one is still running.

**Turn the relay on.** Without it, a new message waits for the host's next periodic check (up to `GIS_AI_SYNC_INTERVAL_MS`, 3 minutes), and the app has no way to know what the host is doing. Set the same two values in `.env` on the AI host and on every GIS machine, then restart both:

```
GIS_AI_RELAY_ENABLED=true
GIS_AI_RELAY_TOPIC=gis-ai-<long random text, kept private>
```

With the relay on, signals carry only these words, never request content: `ai-request` (a message is waiting), `ai-reply` (replies were pushed; apps pull at once), and `host-idle` / `host-answering` / `host-building` (what the host is doing; `host-idle` after work, then about every 9 minutes as a heartbeat, to stay within the free ntfy.sh limit of 250 messages a day). Waiting requests and the sidebar show the host as *answering now*, *building a new version*, *online*, or *offline* when an idle host has been silent for three checks. A request the host is answering, or building a version for, shows as **Running** until the host is done with it. After a reply that only says a new version is being built (`codeUpdated` is `In progress`, no actions), the request stays **Running** (*New version being prepared*) until the result arrives; after 90 minutes without one it is **Waiting for you** (*Build did not finish*).

**`data/` syncs both ways through Git, with no manual commands.** `data/` must be its own repository with an upstream branch.

- **The app (`npm start`)** commits and pushes every change about 1.5 s after it happens (a request, an approval, a run, a rejection). It also pulls every `GIS_AI_DATA_SYNC_MS` (60 s by default). When a pull brings new data, such as an AI reply, open pages refresh.
- **The AI host** syncs before every inbox read, and again after each round to push the replies. It sends the `ai-reply` signal only after the push.

Every record file has a unique name and is only ever added, so local commits are rebased onto the remote without conflicts. A failed fetch or push, a missing upstream, or a real conflict is logged as a `WARNING:` line and retried on the next sync; it is never skipped silently. Set `GIS_AI_GIT_SYNC=false` to turn syncing off. If a machine has no Git identity configured, commits are made as `GIS AI Assist (<machine id>)`.

The AI round runs the `/gis-ai-inbox` command ([.claude/commands/gis-ai-inbox.md](.claude/commands/gis-ai-inbox.md)) and uses the CLI:

```powershell
npm run cli -- inbox              # requests waiting for AI, with evidence checks
npm run cli -- evidence AI0001    # is each completed run usable as evidence?
npm run cli -- reply reply.json   # validate and append a sectioned reply
```

## Category of a new request

**New request** asks for a category. **General** needs only the question (scope is optional). **GIS** also asks for a **Sub category** (the list is in [src/sub-categories.ts](src/sub-categories.ts); the server refuses any other value) and, optionally, the dataset, workspace and version. The sub category is stored on the request as `subCategory`, shown in its captured context, found by the search box, and included in the inbox. Domain packs are internal: they hold the tools, standing rules and deny-lists. A request that names no pack gets `data-qc` ([server/packs.ts](server/packs.ts)).

## Asking the same question again

While a question is typed in **New request**, the app compares it with earlier requests, including follow-ups and closed or archived threads. When one asks the same thing, the form shows it with the AI's last answer and a **Continue in AI0006** button. The button opens that thread with the typed text, pictures and files in its reply box; nothing is sent until you press Send. A closed thread must be reopened first. **Send as new request anyway** still makes a new request. The check compares words in the page itself ([src/similar-requests.ts](src/similar-requests.ts)): it costs nothing, but a repeat in completely different words is not found. A request for another scope or dataset is not treated as the same question.

## Pictures in a request or follow-up

Paste a screenshot into the question or the reply box with **Ctrl+V**, drop an image file on it, or use the picture button. Up to 6 pictures per message (PNG, JPEG, GIF or WebP, 8 MB each); a follow-up may be only pictures. They are saved in the synced data folder (`data/screenshots/`) and shown as thumbnails in the thread. The inbox lists them under `pictures`, and the unattended round may read that folder (`Read(/data/screenshots/**)` is added to its allowed tools unless `GIS_AI_HOST_ALLOWED_TOOLS` is set). Pictures are not scrubbed for secrets the way text is, so crop out anything private.

## Files in a request or follow-up

Attach `.txt` and `.csv` files with the paperclip button, or drop or paste them like pictures: up to 5 per message, 2 MB each; a follow-up may be only files. They are saved as UTF-8 in the synced data folder (`data/attachments/`) and shown by name in the thread; click one to open it as text. The inbox lists them under `attachments`, and the unattended round may read that folder too. Recognised passwords and keys are replaced with `[REDACTED]` as in typed text, but every column is kept, so remove personal data first. For an Excel workbook, save the sheet as CSV. The AI host needs a version with this feature to see the files; an older one answers without them.

After an update the open page reloads itself once the app is back on the new version.

**Finding new versions.** A machine learns of a new version in two ways: release records the AI host writes to the synced data folder (within about a minute), and the `v<version>` tags on GitHub, checked shortly after start and every 6 hours (`GIS_AI_UPDATE_CHECK_MS`). Either one shows the "Version X is available" banner and an amber dot on the machine name. **Settings → Updates** shows the current version, has a **Check for updates** button that does both checks at once, and installs the new version with one click.

## Where things go in the app

The sidebar holds **Requests** and the machine name, nothing more. Everything about one request (results, actions, pictures, files) lives in that request's thread. Settings for the whole machine are sections of one **Settings** window, opened by clicking the machine name (`src/settings.tsx`, `SECTIONS`), and an action that needs a setting links to its section. New features follow the same rule, including the ones the development round builds (`.claude/commands/gis-ai-develop.md`).

## Files and GIS editing on a GIS machine

The AI never touches a GIS machine itself. It proposes actions, and they run on the requester's machine once approved. Their results (`actionRecords[].result.data`) sync back for the AI's next round.

**Allowed folders.** File and GIS actions may touch only this machine's allowed folders. A person at the machine chooses them in the app: click the machine name at the bottom of the sidebar → **Settings → Allowed folders** (or the button on a waiting file action's card), pick a drive (`C:\`, `D:\`…) or type a full folder path, type ALLOW. Removing one is a click. Changes apply without a restart. The list is saved in `allowed-folders.local` in the app folder (git-ignored, never synced; `GIS_AI_ALLOWED_FOLDERS_FILE` moves it). It can be changed only from the app on that machine itself (a request from another computer or another web site is refused), never by an action, reply or update, and the file tools refuse that file. An empty list refuses every file action.

Folders can also be set in `.env` (shown read-only in the panel and added to the list):

```ini
GIS_AI_ALLOWED_FOLDERS=D:\GISData;C:\Projects   # always allowed on this machine, in addition to the app's list (restart to change)
GIS_AI_AUTO_APPROVE=true                        # optional starting value: let reads run without a click (Settings › Auto-approve overrides it)
GIS_AI_AUTO_APPROVE_TOOLS=qc.inspect,qc.recheck,gp.describe,migration.validate,migration.reconcile,fs.list,fs.read,gis.query
GIS_AI_AUTO_APPROVE_ENTERPRISE_WRITES=false     # optional starting value: let ticked writes also edit enterprise (.sde) data
```

At most `GIS_AI_AUTO_APPROVE_MAX_PER_REQUEST` (15) actions run by themselves on one request; after that each one waits for a person, which bounds the AI's investigation loop. The count starts again each time a person sends a follow-up or approves an action by hand on that request. Script-file writes let through by **Create and change script files** neither count towards this limit nor wait because of it.

Auto-approve can also be turned on or off in the app: **Settings › Auto-approve** (click the machine name at the bottom of the sidebar). Pick which tools it covers there: reads, and writes too if you want them to run by themselves (auto data repair). **Create and change script files** (on by default, `GIS_AI_AUTO_APPROVE_SCRIPT_WRITES`) lets the AI write code files without a click while data and other files still wait for a person; running a script is `py.run`/`gis.script`, approved on its own. Ticked GIS writes run by themselves on a file geodatabase; on enterprise data (`.sde`) only when **Include edits to enterprise geodatabases** is also on. Writes to DEFAULT/production stay blocked and app updates always need a person. The choice is saved in `auto-approve.local` (`GIS_AI_AUTO_APPROVE_FILE`, git-ignored, never synced), applies at once, and wins over the `.env` values above. Like allowed folders, only the app on that machine itself (localhost) can change it.

**Default connection.** **Settings › Default connection** holds the `.sde` (with its version) or `.gdb` that GIS actions use on this machine when neither the action nor the request names one. It fills in the approval form and GIS requests sent without a workspace, and auto-approved actions run on it instead of on whatever was approved last. It is saved in `default-connection.local` (`GIS_AI_DEFAULT_CONNECTION_FILE`, git-ignored, never synced) and can be changed only in the app on that machine. It loosens nothing: the file must be inside an allowed folder, and edits to DEFAULT/production stay blocked. On a GIS request it is part of the captured context, so it is shared with the AI like a typed workspace.

**When a connection does not open.** **Test connection** on the same page opens it with ArcGIS Pro, says why it fails and lists its versions to pick from; saving and starting the app test it too. Every GIS action also checks its connection and version before anything else. If that fails, nothing runs and the request does not go to the AI: it waits for you with a button to the setting, and **Retry** once it is fixed. Auto-approve leaves a connection that is known not to open alone until a test or a retry opens it. `Default` is accepted for the DEFAULT version whatever its owner (`dbo.DEFAULT`, `sde.DEFAULT`).

**Approving by hand.** One click approves an action. An edit to enterprise data (a GIS write on a `.sde` workspace) also asks you to tick a box confirming you checked it. Nothing asks you to type a word any more: REPAIR went in 0.4.8 and UPDATE in 0.4.22; an app update installs with one click.

**Seeing it from another tab.** While requests wait for you, the browser tab shows how many: in its title (`(2) Waiting for you · GIS AI Assist`) and as an amber badge on its icon ([src/tab-status.ts](src/tab-status.ts)). It is the same count as in the sidebar, for all machines.

**Links.** Web addresses in what the AI writes (its reply, evidence, next action, proposed actions) and in run results are clickable and open in a new tab ([src/find-links.ts](src/find-links.ts)). Only `http` and `https` addresses are linked.

**Files and folders.** Windows paths (`C:\...`, `S:\...`, `\\server\share\...`) in a request's thread are clickable too ([src/find-paths.ts](src/find-paths.ts)). Each has two links: the folder part opens that folder in Windows Explorer, and the last part shows the file selected in its folder. The file itself is never opened, so a click cannot run a script. Explorer opens on the machine the app runs on, so the paths are links only in the app on that machine itself (localhost); a path on another machine's `C:` says it was not found. Network servers named with a dot or an IP address open only inside an allowed folder ([server/open-path.ts](server/open-path.ts)).

**Closing and archiving.** Under each request's title: **Close request** (optional note) stops the thread. No follow-ups or approvals are accepted, and the AI leaves it alone. **Reopen** brings it back. **Archive** closes it and hides it from the list; it is under **Archived** in the state filter, and **Restore** puts it back as it was. Nothing is deleted: each change is a record in `data/status/`, synced like the rest.

**Several requests at once.** Tick the boxes at the start of the rows (Shift+click ticks a range; the box in the list head ticks everything in the current view). The list head then offers **Close** (one optional note for all), **Reopen**, **Archive** and **Restore**; a number shows when a button applies to only some of the ticked requests. Only requests visible in the list are changed.

| Tools | What they do | Safeguards |
|---|---|---|
| `fs.list`, `fs.read` | List folders, read text files | Allowed folders only; `.env`, `.sde`, key files never read; secrets redacted |
| `fs.write` | Create, overwrite or append a text file | Script/code files (`.py`, `.js`, `.html`, `.ps1`, `.sql`…) run by themselves when auto-approve is on with **Create and change script files** (the default); any other file (data, `.csv`, `.json`, `.md`…) waits for a person unless `fs.write` itself is ticked. Original copied to the run folder first |
| `gis.query` | Count, schema and rows of a feature class/table. A table or view with no ObjectID is read directly (still a read; edit tools refuse it) | Explicit workspace/version; empty scope stops |
| `gis.update`, `gis.calculate`, `gis.delete`, `gis.append` | Edit with ArcGIS Pro (arcpy) | Person approves, ticking a box for enterprise (.sde) data, or auto-approve if ticked (enterprise data only with enterprise edits on); DEFAULT/production blocked; stops unchanged unless the `where` matches `expectedCount` rows; matched rows saved to `before.json` and a file geodatabase copied before the edit |
| `py.run` | Runs an AI-written plain Python script (no GIS data) | No workspace or version asked for. Person approves after reading the script, or auto-approve if ticked; runs in its own run folder with `GIS_AI_PYTHON` (default: ArcGIS Pro's Python). **Not confined to the allowed folders: the review is the safeguard.** |
| `gis.script` | Runs an AI-written arcpy script | Person approves after reading the full script in the app (ticking a box for enterprise data), or auto-approve if ticked; file geodatabase copied first. **This is code execution on the GIS machine: the review is the safeguard, so auto-approving it means trusting the AI unread.** |

Enterprise data: the workspace is a `.sde` connection file and the version a named, non-default version (edits go through `ChangeVersion`, traditional versioning). File geodatabase: the workspace is the `.gdb` and the version is left empty. Backups live in `runs/<run tag>/` on the GIS machine.

## New functionality: the app updates itself

When a request needs something the app cannot do yet, the AI builds it and every machine can install it.

1. **The inbox round** writes `logs/develop/<AI id>.json` (what to build) and tells the requester a new version is coming.
2. **The AI host** checks out `origin/main` into a separate worktree (`<app folder>.develop`) and runs `/gis-ai-develop` there ([.claude/commands/gis-ai-develop.md](.claude/commands/gis-ai-develop.md)). That round may only edit files in the worktree and run tests and builds.
3. **The host's own code** ([server/develop.ts](server/develop.ts)) refuses the change if it touches the release pipeline, the start scripts, the AI's permissions or the package list. Otherwise it sets the next version, runs `npm test` and `npm run build` itself, and only then commits, tags `v<version>` and pushes to `main`.
4. **The request gets an "Update to <version>" action**, and every machine shows an *update available* banner. A person approves it with one click; the app fast-forwards to that tag, rebuilds and restarts (`start-remote.bat` relaunches it). If anything fails it rolls back to the previous version ([server/self-update.ts](server/self-update.ts)).
5. **The AI host updates itself**: before each round it fast-forwards to `origin/main` and restarts, when it is on `main` with no local edits.

Requirements: each machine's app folder is a Git clone of the app repository that can fetch from it, and the AI host can push to `main`. A machine on a version before 0.4.0 must be updated by hand once (pull, then restart with the new `start-*.bat`). Settings: `GIS_AI_DEVELOP=false` turns development rounds off; `GIS_AI_HOST_AUTO_PULL=false` stops the host updating itself; `GIS_AI_DEVELOP_TIMEOUT_MS` (default 60 min).

## Rules the core enforces

| Rule | Where |
|---|---|
| Every query/run/fix carries an explicit workspace/version, stored in the action record. Manual approval uses the version chosen in the app. Auto approval uses this request's last manual version on this machine, else the user's last manual version, else it waits for a person. A GIS action may name its `workspace` (and `version`): auto approval then runs only on that workspace, and only if this user approved it by hand on this machine before; otherwise it waits. The approval card pre-fills it. | `actions.ts` (`validateTarget`, `resolveAutoTarget`), `runner.ts` |
| A run that loads 0 features of a required entity stops and writes no report. Result records include loaded counts per entity. | `actions.ts` (`assertScopeLoaded`), `adapter.ts` |
| A run's result is evidence only if its workspace is the requester's, its counts are not 0, and it was published by the machine that produced it. | `evidence.ts` |
| Only the machine that produced a run publishes it. Runs already published by another machine are skipped. | `runs.ts` |
| `dependsOn`: a dependent action never starts until its dependency is Done, and it is cancelled if that dependency fails or is rejected. Known transient platform errors are offered for retry. | `actions.ts`, `runner.ts` |
| Replies use headed sections and a 4-line status block. Older replies are mapped onto the same sections. | `reply-format.ts`, `model.ts` |
| Trace/check logs use fixed tags, one step per line, strict hop → path → branch → root evaluation, and "possible X" labels for features that fail an entity filter. | `trace.ts` |

## Architecture

- `server/store.ts`: append-only file store and derived lifecycle state
- `server/relay.ts`: content-free ntfy publisher/subscriber
- `server/ai-host.ts` + `server/git-sync.ts`: debounced, single-round unattended listener that always pulls first
- `server/actions.ts`: target, version, catalogue, schema, workspace, ordering, and write-scope guards
- `server/runner.ts`: the single execution path for manual and auto approval
- `server/auto-approve.ts`: the auto-approve switch, tool list and enterprise-edits option from Settings (local file)
- `server/adapter.ts`: GIS platform boundary. Routes `fs.*` to `server/files.ts` (allowed folders), `gis.*` to `server/arcpy/sidecar.py` (ArcGIS Pro), and the older QC/migration/geoprocessing tools to a safe mock
- `server/runs.ts`, `server/evidence.ts`: run provenance and evidence checks
- `server/trace.ts`: trace/check log format and strict evaluation
- `server/packs.ts`: Data QC, data migration, and geoprocessing starter packs
- `src/`: live React requester UI

The mock adapter makes the full approval/result loop demonstrable without ArcGIS Pro. Replace it with an `arcpy` sidecar that implements `GisAdapter`. Action validation stays in the core and runs before the adapter is called. The sidecar must:

- open the given workspace/version explicitly;
- call the empty-scope guard before writing a report;
- write `runs/<tag>/manifest.json` with `producedBy`;
- log traces in the `trace.ts` format.

## Production configuration

- Set a long random relay topic.
- Use a private Git remote for `data/`, with an upstream branch set.
- Run the host as a non-admin account.
- Give each machine its own `GIS_MACHINE_ID`. Do not copy another machine's `runs/` folder; its runs will not be published.
- Replace the mock adapter before connecting real GIS data.
- Never put connection files or credentials in the data directory.

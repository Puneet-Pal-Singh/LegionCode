# LegionCode

An open-source workspace for coding agents on your Mac and in the cloud. Run tasks in parallel, follow the commands each agent runs and review each patch alongside the conversation.

[Website](https://legioncode.dev/) · [Documentation](https://legioncode.dev/docs/) · [Changelog](https://legioncode.dev/docs/changelog/) · [Original repository](https://github.com/Puneet-Pal-Singh/LegionCode)

## Get started

| Where you want to work | Start here |
| --- | --- |
| **LegionCode Cloud** | [Open Cloud](https://legioncode.dev/agents/) or [request an invitation](https://legioncode.dev/cloud/). Connect a GitHub repository and [review your first change](https://legioncode.dev/docs/quickstart/). Each task gets a separate checkout. |
| **LegionCode Desktop** | [Download for macOS](https://github.com/Puneet-Pal-Singh/LegionCode/releases). Use an Apple silicon Mac with Node.js and npm. Read the installation and upgrade notes for your release. |
| **From source** | Follow the [local development guide](https://legioncode.dev/docs/local-development/) for dependencies, service configuration and startup commands. |

Bring a [provider key](https://legioncode.dev/docs/providers/) and choose a model for the task. Local work is free. Model usage can still incur charges from your provider.

## Demo

https://github.com/user-attachments/assets/63b74e6a-b3c3-48ca-aae9-7ad1ac99cce8

[Watch the original 4K demo on Google Drive](https://drive.google.com/file/d/19-WzmcB3nmhzkmBg2PpKwjtN7GGTHR8r/view?usp=sharing)

## What you can do

- **Work in parallel.** Give each local chat its own [Git worktree](https://legioncode.dev/docs/parallel-tasks/#use-git-worktrees-on-your-mac) to keep your edits separate. Cloud tasks get separate checkouts, even when they start from the same branch.
- **Manage a running task.** [Steer the current request](https://legioncode.dev/docs/runs/) or queue the next one. Choose [permissions](https://legioncode.dev/docs/permissions/) before the agent edits files or runs commands.
- **Review a specific turn.** Open its [saved diff](https://legioncode.dev/docs/review/) even after the working tree changes. Ask for revisions in the same chat.

## Coding harnesses and models

Use the built-in LegionCode harness with a model from **Settings → Providers**. It reads project files, applies edits and runs commands under your chosen permissions. To use another harness, open **Settings → Coding agents**.

The [agent selector](https://legioncode.dev/#integrations) covers LegionCode, Codex, Claude Code, Antigravity and OpenCode. See [connection options](https://legioncode.dev/docs/providers/) for the harnesses available in your build.

<details>
<summary>Account, workspace and integration settings</summary>

### Sign in

Choose **Continue with GitHub** or **Continue with Google**. Desktop opens your default browser through `app.legioncode.dev/login`. Check the account shown and choose **Continue on desktop** to sign in on this device or **Continue to Web Agents** to stay in your browser. Sign in online the first time. On macOS, choose **Continue with saved session** to use a previous sign-in. Desktop can reopen a saved local profile offline while its session is valid.

On macOS, development and packaged builds use the same default profile in `~/Library/Application Support/@legioncode/desktop`. Desktop saves provider keys, agent secrets, MCP settings and remembered sign-ins in the app profile. Each encryption key is stored in a private file. The development CLI keeps its own session in `~/Library/Application Support/dev.legioncode.cli.development/auth.json`. These files are restricted to your user account. Other programs running as you can read them. After upgrading from an older storage format, sign in again and reconnect providers and servers once. Earlier encrypted files remain on disk and are not imported.

Local work is free. If Desktop finds an older profile, you can associate it with your account or choose **Later** and sign out. Your projects and history stay on this computer.

Desktop shows local and Cloud chats together in Projects. Each chat takes one line. Hover over a chat to check where it runs. Each local folder gets one project row. Folders with the same name get a short hint. If one GitHub Cloud project matches several checkouts, its chats appear once under a matching folder name, with a stable checkout ID breaking ties. Automatic Cloud delegation requires a unique project match. The location menu below the composer switches where you work. Local chats and uncommitted changes stay on your computer. Sign in to the same account on Web to see Cloud chats.

In **Activity**, the project initials and name appear above the chat title. A laptop or cloud icon identifies the device or saved Cloud environment below it. Hover over the mark on the right to see which harness ran the chat. Older chats may only show **Cloud** when the environment is unknown. Enable **Compact activity rows** in Settings for a single line.

**Settle all** moves finished chats from **Done** to **Settled**, including those under **Show more**. If only some chats are eligible, the button shows the number you can settle. Working chats stay in place. To bring a chat back, expand **Settled** and choose **Move to Done**.

Drag the right edge of **Projects** to resize the sidebar. Double-click the divider to reset it, or focus it and use the arrow keys. Hover over a project to see its location and chat counts. The pencil starts a chat. Open **…** to pin the project, edit its displayed name, mark chats as read or archive inactive, unpinned chats. Desktop display names stay on this device. **Reveal in Finder** opens the verified local folder.

Web uses the browser’s default scale at 100% zoom. Desktop uses a more compact layout at 100%. On Desktop, press **⌘+** or **⌘−** to zoom in or out. Use **⌘0** or choose **Reset** in the top-right zoom controls to return to 100%. Choose **110%** for the previous Desktop size. On Windows and Linux, use **Ctrl** in place of **⌘**.

Open **New tab** in the right sidebar for **Browser**, **Terminal**, **Files** and **Changes**. Cloud projects also have **Cloud environment**. The embedded browser runs in Desktop. Split terminals require an open local project in Desktop.

On **New tab**, open **…** beside **Open** to pin or hide shortcuts, add a named HTTP or HTTPS page, or reset the shortcuts. Custom pages and hidden shortcuts last for the current panel session. Web opens pages in a new browser tab.

In **Files**, select **Show Markdown source** (`</>`) to see the code and use the book icon to return to the preview. Hover over a blue link or focus it to see the destination. The toolbar also lets you copy paths and text or wrap source lines.

In Desktop, use the VS Code button or choose **Finder** from its menu. Local files open directly. For Cloud files and saved reads, choose a new `.md` or `.txt` file to save the displayed text (up to 1 MiB). A saved read may contain only part of the file.

On Web, the Files tree shows the branch without task edits when the checkout expires. A saved preview stays open. Branch files open in VS Code for the Web. For other previews, use **Download displayed text** and open the copy in your editor.

Open **Changes** to review saved edits, search the diff or hide whitespace changes and test files. Hover over a filename in a chat activity row or focus it with the keyboard to see its path.

While a Cloud task runs, **Stop generation** stays beside the follow-up action. **Steer** changes the current task. **Queue** saves a message for a later turn. If the worker disconnects, **Refresh saved status** checks the original attempt without starting it again. Use **Stop generation** to request cancellation. Wait for the saved status to confirm the outcome before resubmitting work.

During a local server restart, saved chats stay visible. Wait for Desktop to reconnect before opening or changing local chats. While visible, Web and Desktop check Cloud history every five seconds when idle and every two seconds during a run or pending approval. Returning to the app also refreshes the list. If Cloud refresh fails, choose **Retry** in the notification to refresh the list without reloading Desktop.

If a folder fails to open, Desktop shows one notification. Use **Choose folder** to try again or dismiss it to stay in your chat. Desktop checks that it can still access the original project before resuming commands.

Connect a local repository once. Desktop checks saved folders on startup. If macOS renumbers the system volume, Desktop can restore older connections in your home directory when the original folder and Git metadata still match. If the folder is unavailable or Desktop cannot verify it, use **Choose folder** to select the original project. You can pin or archive a saved local chat from the sidebar without reopening its folder. To restore a chat, go to **Settings → Archived chats** and choose **Unarchive**.

Use the pencil beside a section name to start a chat in that section, even when it is collapsed. Open **… → Move to section** on a chat or project to choose a section or create one. Choose **Remove from section** to return it to its original group. Drag a section heading or chat to the blue line to move it. Moving a chat keeps its original project. For keyboard control, focus the heading or chat, press **Option+Space** or **Alt+Space**, then use the up and down arrows. Press **Enter** to drop or **Escape** to cancel.

Section names and order, Cloud chat placements and linked repository placements and pins sync between Web and Desktop. Local chat and unlinked folder placements stay on this device.

In **By projects**, pinned chats appear above your folders. Expand a folder to see its chats. Desktop keeps your place and expanded groups when you switch between Local and Cloud chats in the same window. Hover over a chat to see its project, environment and linked pull requests. The card previews a reply already loaded in this window or shows the chat status and age. Open Search in the sidebar header with **⌘K** or **Ctrl+K**. Web starts with Chats and Desktop starts with All. Search chat titles and project names, open settings or run an action. Use the arrow keys and Enter to select a result, or Escape to close.

Choose **Rename** from the chat title or sidebar menu, or focus a title and press **F2**. Press **Enter** or click away to save. **Escape** cancels. You can rename, pin and archive a saved Desktop chat without reopening its folder. Reading files and running tools still require project access.

**Mark as unread** adds a reminder on this device until you open the chat or mark it read. On Web, **Open in new window** uses the same private link as **Share**. The link requires access to the original account.

In a GitHub project, ask the agent to attach a pull request by number. After approval, LegionCode verifies the PR and saves a link with the turn. The link stays visible when you collapse the activity. You can also ask the agent to update a PR or merge a reviewed head commit. Each action requires a separate approval and GitHub access for the selected repository. If the head changes, review the new commit before merging.

On Desktop and Web, expand a completed or failed integration call (GitHub API, MCP, Cloud environment or web search) and choose **Show raw tool call output** to inspect or copy its saved JSON. The inspector shows selected arguments and the recorded result. It flags truncated output and masks common credentials. Shell commands, including `git` and `gh`, keep their terminal output without a JSON inspector.

On Desktop, open Settings from either a local or Cloud project. To check local command permissions, use **Settings → Terminal → Local command access**. Open **Settings → LegionCode Cloud** to manage environments and view personal keys. Use **Settings → Cloud computer** to check the connection and see which tools and files are available during a run.

To reuse project setup, open **Cloud** in the location menu below the new chat composer. On Desktop, check the project name above the environments. If the local folder has no unique match, Desktop uses the last selected Cloud project or asks you to choose one.

Choose **Cloud → Create environment**, select up to eight GitHub repositories, then choose **Set up and publish** in the right sidebar. The first repository becomes the primary checkout, even if you started in another project. Other repositories appear under `cloud-repos/owner/name`.

Keep the setup chat open while the agent inspects the selected revisions. Click **Cloud Environment Onboarding: Setup** in the message to read the skill. The agent chooses an installer for each checkout. Cloud runs the install script in a clean sandbox and saves the start skill after verification. Use trusted repositories because the builder has network access. Dependency installation with npm and pnpm skips lifecycle scripts.

Automatic setup uses the installer profiles bundled with the setup skill. If a checkout needs a custom installer, review the proposed commands before saving them. For npm and pnpm projects, the agent can select a Vite app at the root or in a subdirectory. The Vite check supports a direct `vite build`, optionally paired with `tsc -b` or `tsc --noEmit`, without build hooks. Cloud builds a disposable copy, checks the output page, then starts a local server and requests the page’s JavaScript modules.

Cloud verifies a fresh restore and rechecks the revisions before publishing privately. Use **Retry setup and publish** to repeat inspection after a failure. If the checkout advanced after the build, review the saved draft and choose **Rebuild and publish** to verify it again. Reopening a transcript cannot trigger publication.

For an existing environment, open **Settings → LegionCode Cloud**, choose the three dots beside its name and select **Continue setup**. Look for the setup chat in **Recents** on Web and Desktop. It keeps its project connection and gets a clean checkout. The setup request starts automatically when a connected model is ready and approval mode is set to Ask. Otherwise, choose a model and send the request. After a reload, **Resume setup** restores the request for manual submission. Choose **Needs attention** to review the description and commands the agent proposes in chat. **Finish review** fills the right sidebar with the proposed setup for review. The changes remain unsaved. If the environment changed during setup, review the latest draft first. You can also edit the install script and startup instructions manually. Installers have network access. Keep credentials out of the scripts and workspace.

In Settings, **Save** keeps a draft. **Personal vault** lists personal key names by environment. In a setup chat, **Save for future chats** saves draft changes. Choose **Save and publish** above the composer to run the installer in a separate sandbox, verify the snapshot in a fresh sandbox and publish it privately. Wait for **Environment published**. Editing the saved draft invalidates its pending build. An existing publication stays available until you replace it. Keep dependencies inside the workspace and leave tracked source files unchanged. Global installs and running processes do not carry over. Choose **Use for new chats** to select the verified version for the primary project. A chat pins its selection on first use. If the primary branch advances, rebuild the snapshot and start a new chat. Deleting an environment removes it from the picker. Previously pinned chats can still reference its files.

In a new Cloud chat on Web or Desktop, select **Cloud access** beside the project to check GitHub sign-in, repository access and the task shell separately. If checkout fails, use **Reload destination** in the notification at the top of the window. Reloading keeps the draft and does not resend it. **Check access again** verifies the selected repository and branch and refreshes the deployment status without changing permissions. A successful install prepares the environment.

On development Cloud, a fresh Build turn can answer from chat history without downloading the repository. The first authorized workspace tool prepares the files and saves the starting snapshot before it runs. Resuming saved edits still restores them up front.

When **Offline Bash checks** is available in Build mode, each approved command runs in a fresh copy of the edited files and installed dependencies. Use the file tools for persistent edits and the Git tools for repository status. Generated files are discarded after each check. **Isolated shell** runs commands in the signed checkout itself. Both modes run offline, so install dependencies during setup. If the runner changes, start a new chat. Existing chats retain their original checkout policy.

Open **Toggle summary** in a chat. Select a section heading to collapse it and see the item count, or select it again to expand it.

- **Pull requests** lists linked Cloud pull requests. Expand **Merged PRs** to see the merged ones.
- **Outputs** lists documents and files created in the chat. The **+** button starts an editable request for another file in your draft.
- **Created chats** shows where each child chat runs and its current status. Select a row to open that chat, even after it finishes.
- **Sources** lists attached images and cited links. **View all** opens the Sources tab in the right sidebar. Use **+** to attach images when the model supports them.

In a Cloud chat, open **Toggle summary**. The **Cloud environment** dropdown lists published environments for the primary repository. Choose one for new chats. The summary keeps showing the saved environment for an existing chat. Select the name or gear to open **Cloud environment** in the right sidebar on Web and Desktop. **Install script** edits Bash. **Start skill** edits Markdown guidance for the agent. Save each dialog, then choose **Update environment** to build, verify and publish the update for new chats. **Apply to this chat** updates the next checkout of a pinned chat when all repositories, their order and revisions match. Start a new chat if any of them changed. A running task keeps its existing checkout.

New prepared environments restrict task network access to the listed package hosts and any extra domains you allow. The installer runs separately with internet access. Environment variables are readable by the installer and agent. For an HTTP secret, allow the exact HTTPS host in both network access and the secret’s domain list. Use a placeholder such as `Authorization: Bearer {{MY_TOKEN}}`. Changing its destination requires entering the value again. Both scopes belong to the private environment owner.

**HTTP Previews** accepts ports from 1024 through 65535. Select a configured port in the summary for a bounded, read-only view of the root HTTP response. **SSH connection** requires an active supported checkout and an operator-configured gateway. It copies a temporary connection command without modifying your SSH config.

In **Changes**, **Latest turn** shows the primary repository’s saved turn diff. For a Cloud run, choose a repository from **Changes source** to review that checkout. Choose **Since checkout** and review the full diff for sensitive data. Choose **Draft PR**, enter a title and description, then **Save private draft**. **View private draft** reopens the saved snapshot. **Show saved diff** opens it in the diff viewer even after the checkout expires. Each run allows one snapshot per repository. It stays inside LegionCode and never creates a branch or a GitHub pull request.

Open the environment summary and select a repository under **Changes** to compare its files since checkout or view uncommitted changes. Use the same search, file tree, and split view as on Desktop. **Desktop** opens the graphical session when the checkout allows it. An isolated setup preview is temporary. Choose **Take over** to send input and **Return control** when finished. Taking control of the display does not pause terminal commands.

In a supported development workspace, open **Toggle summary → Create PR** on Web or Desktop. The arrow lists Commit, Push and Create PR. Available actions depend on the checkout. Cloud workspace publication combines all three steps. Review the repository, original branch, base commit and saved patch together. Enter the commit and draft title, check the author and email, then select **Commit, push & create draft PR**. This publishes all reviewed changes on a new branch. When you reopen the summary, look under **Pull requests** for the verified draft. It replaces **Create PR** for that turn. Changing the project default leaves the original target intact. You can still inspect the patch in **Changes** without repository access. If publication is unconfirmed, check GitHub for the branch and pull request before trying again.

In a linked Desktop or Web project chat, send **move this task to cloud** on its own in Build mode to start a Cloud worker with your previous request. The original chat, files and uncommitted changes stay in place. If the last request is too long or contains sensitive text, describe the task explicitly. To choose a published environment by name, send a request like **Use the Web build Cloud environment to build the site**. The environment must belong to the same primary repository.

Send **Use two Cloud workers** to review two assignments before launch. Both use the selected provider and can incur usage charges.

In a local Desktop chat linked to one Cloud project, select a local CLI model or use Native in Build mode. For example, select **Codex** and a model available to your signed-in CLI. Desktop runs the local assignment and any parent work in read-only mode using that CLI’s file-based sign-in. You don’t need to enter a LegionCode Native provider key for Codex. Only the Cloud assignment goes to LegionCode Cloud, which uses its own hosted model and GitHub access.

Use `Local [Explore]:` or `Cloud [Explore]:` for a read-only search with source references. Keep `Local:` or `Cloud:` for general assignments. Both open as regular chats. The popup labels only the specialist role. To launch just one read-only Cloud chat, type `/cloud explore` followed by the question in Desktop or Web.

For a draft pull request, use `Cloud [PR]: fix(scope): title | assignment` with a fourth `Parent:` line. The Cloud chat prepares edits on its private branch. Review the saved patch and confirm publication in the initiating chat. On workspace-only development checkouts, this uses your connected GitHub account and supports up to ten modified regular text files. The branch must still point to the original base and the resulting tree must match the saved snapshot. Signed Native checkouts use their original Git lease. Only a confirmed GitHub receipt supplies the draft link. Keep the initiating chat open while it waits.

Send the following three lines to finish the original turn after launch confirmation. Add a fourth line such as `Parent: Identify the package manager.` to give the original chat its own work. The parent can finish while a longer task is still running. Open a task from the chat list above the composer. To stop just that task, hover over its row or focus it with the keyboard, then select **Stop** and confirm **Stop?** within 3.5 seconds. If Cloud reports a GitHub access problem, select **Cloud access → Check access again**. For a missing grant, use **Settings → Git & worktrees → Restore access**. Check which chats started before sending again.

```text
Start one local chat and one Cloud chat.
Local [Explore]: Identify the local build command.
Cloud: Check the supported Node version in the repository.
```

The final answer links to chats that confirmed their launch. Open a row to follow its progress. When reviewing a proposed Cloud launch, select **Send results back to this chat** to start a follow-up here when the work finishes. Leave it off to finish after launch. Direct Cloud commands keep their existing follow-up behavior.

Messages from other chats appear in a bubble with the sending chat’s name above it. Select the name to open that chat. For messages longer than two lines, select **Show more** to read the full message or **Show less** to collapse it.

Final replies group HTML previews, Markdown reports and linked HTTPS documents below the answer. Use **Open** to view an item or its arrow for copy and download options where available. HTML source downloads as text.

When you choose a model in a Cloud chat, Web and Desktop remember it for new chats in that workspace. A chat with its own selection keeps it. Local model choices stay on this computer.

When you open the model picker, connected providers appear under **LegionCode** below Favorites. Each provider lists dated models newest first. Models without dates follow, ordered by version when the model ID includes one. Select a provider icon to filter the list. Select it again or collapse the group to show all providers. Choose **Manage models** to show or hide models for each provider. Coding agents keep their own connections.

On Web and Desktop, choose **+** in the model picker to open **Settings → Providers**. Select a provider, check where the key will be stored, enter the key and choose **Save**.

To reuse a device key, open the intended Cloud project on Desktop. In **Settings → Providers → Saved on this device**, choose **Use in Cloud** for that provider. This saves an encrypted copy for Cloud agents and keeps the original on your device. Open the same project on Web and reopen the model picker to check the connection. Desktop and Web share Cloud provider connections, model visibility and workspace defaults. Opening an older chat does not change the default model for new chats.

New chats start in **Build** when the workspace supports it. Use `/plan` followed by your request to plan without editing files. Press **Shift+Tab** in the idle composer to switch modes, or select **Plan** to return to Build. In Plan, choose `/implement` in an empty composer to switch to Build and review a draft implementation request before sending. Read-only folders stay in Plan.

Use **Settings → Chat → New chats → Permissions** to choose the starting mode for new LegionCode chats on this device. Web and Desktop each store this preference locally. The default is **Approve for me**. Web and Desktop each remember a Cloud chat’s permission choice on that device, including **Full access** if you confirm it. This choice does not transfer to a new chat or another client. Environment setup starts with **Ask for approval**. **Approve for me** accepts small, exact replacements in selected source and documentation files. Path, size and text rules can miss unsafe code. Commands, whole-file writes and edits outside these rules still prompt. **Ask for approval** prompts before edits and commands. **Full access** can allow both automatically, including commands with access outside the project on your Mac. Plan mode remains read-only.

Open the arrow beside **Allow once** to see the available scopes. You can allow small replacements in specific files or choose small edits across the workspace. Reuse lasts up to 30 minutes within the displayed chat and workspace or run. A different operation or changed permissions can require another decision. For search and command requests, read the scope shown before approving. A grant for one query or command does not cover new arguments.

When a GitHub API tool asks for approval, check the repository and target. You can allow additional pages of the same issue, repeated status checks for one Actions run, or pull request reads across that repository, including patches and checks. These permissions do not cover job logs, GitHub CLI calls or changes on GitHub.

To run Cloud tasks in parallel on Web, open a browser tab for each task and click the pencil beside the project in each tab. Reloading a tab restores its selected chat. A fresh tab skips other tabs’ empty drafts when choosing a conversation.

During a turn, **Thinking** updates in place with the current activity. Expand the row to inspect tool calls. Hover over a file name to see its path. After the turn, expand **Worked for** to review activity across accepted steering messages. Collapse it to keep the conversation and final answer visible. Open **Turn details** for recorded tool calls, requests, wait times and available usage estimates.

You can ask for a private Markdown report, a static HTML preview or a reviewable patch. Select the report or patch filename to open the saved content in the sidebar. Hover over the patch link or focus it with the keyboard to reveal the download button. Inline HTML previews block scripts and external resources.

For a Desktop comparison, open a running local preview such as `http://localhost:3000/` in **Browser** from an existing idle Local chat. Choose **Compare next turn**, wait for the first screenshot, then send the change. Keep the tab, chat and server open. After a successful turn Desktop captures the same page again. Both images use a fresh 1280 × 800 view with no signed-in cookies, redirects or external assets. Use a loopback HTTP address with a port of 1024 or higher and no query or fragment.

The pair stays in memory until you leave the chat, dismiss it or replace it. Choose **Attach both** to add the images to a draft for a model that accepts images. For a page requiring sign-in or a native app, attach your own screenshots.

A private PR draft in chat stays in the conversation. Creating a draft on GitHub publishes it to the repository. If publication is interrupted, check the remote branch and open PRs before retrying. When the GitHub connection provides review and check data, ask for required checks and unresolved threads on the current PR head.

A failed read or invalid tool input appears in the workflow and the model can continue with another action. When the agent asks for a decision, choose an option, type a reply, or skip an optional question. Answering a question never grants tool permissions.

### Desktop commands on macOS

Check the **Build** entry in the local environment details before starting a build. **Single executable** can run a version check or a Git inspection with your account’s file and network access. Each command uses a temporary home directory and cannot start child processes. Finding Node or the GitHub CLI does not confirm that a project can build or that GitHub is signed in.

For scripts that launch child processes, install the Native setup PKG on a clean Mac. The standalone app lacks the system service. Open the installed Desktop app, choose **File → Set Up Local Execution…** and complete verification. Look for **Shell commands and subprocesses**. Bash uses a separate Node and npm installation, an isolated home, read-only Git metadata and no network access. Check that project dependencies are available first.

For a local development package, run `corepack pnpm --filter @legioncode/desktop package:native-setup` on macOS. The build writes an unsigned PKG under `apps/desktop/release/`. Building it leaves system services unchanged.

In Desktop Local Build, a command still running after five seconds returns a session ID. The agent can check new output or stop the same command with `shell_session` while retaining the original approval. File reads remain available. Wait for the command to finish before editing or starting another command. Stopping Bash closes Bash for the rest of the turn. Sessions end with the turn and keep the original command deadlines.

Expand a command in the conversation to review the invocation and output. Long commands can show early lines while they run. If output is shortened, check the end for the final diagnostic and exit status. An accepted permission only confirms the decision. Check the command result before relying on it.

### Cloud

[Request a Cloud invitation](https://legioncode.dev/cloud/) with your GitHub email. If your invitation is tied to GitHub and you signed in with Google, link the invited GitHub account in **Settings → Account**. Use **Cloud & usage → Refresh status** to check your invitation.

Once approved, follow [Your first task](https://legioncode.dev/docs/quickstart/) to connect a repository and provider, make a small edit, and review it.

### Desktop storage

Open **Settings → Storage** to inspect folder sizes, open saved files, or change where new worktrees go. Desktop uses `~/.legioncode` by default. To use a different home, set `LEGIONCODE_HOME` to an absolute path with an existing parent. Use an empty private directory owned by your account. Changing the location leaves existing files in place.

Local replies save supported patches, reports and visualizations when displayed. Hover over a patch to see its path or use the folder action to reveal a copy. Cloud outputs and input images require an explicit save. HTML is saved as plain text. Files are grouped by account, chat, message and content. The files are private to your OS user and remain on disk after deleting a chat.

In a Local workspace, use **Export a Local chat** to save completed turns as JSONL and available patches separately. Export includes prompts and replies, which may contain sensitive text. It excludes internal tool events, sign-in data and binary attachments. The export limit is 16 MB. Live chat history and credentials remain in the existing Desktop profile. Clearing temporary files only removes recognized scratch and cache files older than a day.

Open a Local Git project's worktree picker and choose **New worktree**. Confirm the source and destination. The checkout starts at the current commit with detached HEAD. Uncommitted edits stay in the source. The action requires the native Mac workspace writer and a Git repository with a recognized remote. Use the picker to reopen linked checkouts with saved access. Removing a chat does not remove its worktree. If creation is interrupted, inspect the destination before trying again.

### Settings

Select your name at the bottom left of the welcome screen or workspace. Choose **Settings** to manage your account, **Support** for help, or **Log out** to end access on this device. When cloud tasks are running, you can keep them running or stop them before logging out. Tasks left running may continue to use machine time.

Choose your name in the menu to open **Settings → Account**. Review your name and email, manage GitHub and Google sign-in, or log out of this device. If GitHub is your only sign-in method, your next GitHub sign-in refreshes the verified primary email shown here. Link another method before removing your last one. In **Privacy**, optional analytics are off by default.

To permanently delete your LegionCode account, stop any active Cloud tasks. In **Settings → Account**, expand **Advanced settings**, choose **Delete**, type `DELETE`, then choose **Delete account**. This ends all hosted sessions and removes Cloud chats and workspaces. Cloud file cleanup runs separately and retries on the daily schedule. Local files stay on disk. A new account gets a separate local profile and cannot reopen the old profile’s history.

Web and Desktop use the same Settings sections. On Desktop, **Storage**, locally installed skills and **MCP servers** use this computer and its local project even when you open Settings from Cloud. Web explains which controls require Desktop. Provider connections and archived chats follow the active workspace.

Open Settings and press `/` to search. Use **Providers** for LegionCode API keys, **Models** to choose what appears in the composer, and **Coding agents** for agent connections. Under **Coding agents → Codex → Authentication**, choose **ChatGPT**, **CLI** or **API key**. Claude Code and Antigravity offer **CLI** and **API key**. OpenCode uses its provider chooser. Desktop shows the same device profile from Local and Cloud chats. Choose **Advanced** to manage agent preferences. For interactive CLI sign-in, choose **Open local settings** from a Cloud chat and use a local project.

For Cloud drafts, expand **Cloud workspace** under the agent in Desktop. On Web, select **API key** where offered. Choose **Connect to workspace** to use a saved Cloud account. If several accounts are saved, choose one first. Opening the tab never connects an account automatically.

Choose **Cloud draft** in the model picker footer to start a draft. In **Coding agents**, expand **Cloud draft settings** to choose which agent to list first. Each agent can start drafts without chat history or require review before sending. A review requirement in **Handoffs** applies to all agents. Once connected, open **Check model availability** and choose **Check models** to set a default draft model. These preferences stay on this device. If an account lacks the saved model, choose a model when drafting.

Select a harness in **Coding agents** on Desktop. If a CLI is missing, follow its installation guide or choose an existing executable, then refresh. Open a local project to use interactive CLI sign-in.

- **Codex** supports ChatGPT, CLI sign-in and a saved OpenAI key. ChatGPT and CLI share a local profile. Choose **Connect to project** to use the ChatGPT account for the current project.
- **Claude Code** supports CLI sign-in and a saved Anthropic key. Chrome integration is optional and requires the browser extension.
- **OpenCode** lists providers and models separately. Choose **Add provider**, search and expand a row to connect. The list depends on the installed CLI or cloud workspace.
- **Antigravity** supports Google sign-in through the CLI and a saved Gemini key. Key-based sessions use a separate local profile.

Desktop encrypts provider keys and connection settings using your system credential store. The first time Desktop opens an older key database, it encrypts the existing entries together. If the credential store is locked, unlock it and retry. The original entries stay unchanged until the upgrade succeeds. Confirm the executable before linking a key. New sessions and tools run by the CLI can use it. OpenCode also uses linked keys to discover models. If a key or executable changes, unlink and reconnect it. Unlinking leaves the key in **Providers** and does not end running sessions. Cloud key storage requires separate consent.

Use **Git & worktrees** to manage GitHub repository access, repository defaults and linked worktrees. When GitHub sign-in is connected but repository access is missing, choose **Restore access** to reuse existing permissions for the linked account. Then select **Check access again** in the Cloud access dialog. For first-time access or additional scopes, choose **Authorize on GitHub** and review the requested access. A rate limit, restricted branch or unavailable command runner does not require a new grant. With a Cloud project open, you can also edit its name and starting branch or copy a project command there. Check Cloud access under **Account**, adjust Cloud drafts under **Chat**, and choose the Desktop launch view under **General**.

### Run from source

See the [local development guide](https://legioncode.dev/docs/local-development/) for prerequisites, environment variables, Cloudflare bindings, and verification steps.

To use the development account and Cloud services, run `LEGIONCODE_DESKTOP_HOSTED_TARGET=development corepack pnpm --filter @legioncode/desktop dev`. For a workspace build, set the same variable when running `corepack pnpm build`. Desktop selects its account storage and endpoints at build time. The default is production. Changing the variable when launching an already compiled app has no effect.

### Desktop integrations

In **Settings → MCP servers**, use **Discover** to start from a recommended server, **Import** to review a JSON, JSONC or TOML configuration, or **Installed** to copy a server found in a local agent. Copies leave the original files unchanged. Choose the target project and review variable references such as `${TOKEN}`. Re-enter omitted values and sign in separately when needed.

A connection check runs a local command with your permissions or contacts a remote service. Check only servers you trust. Review the tools, confirm access, and enable the experimental MCP gateway to use them across model providers in LegionCode Build. You can restrict a server by project or provider. Open **Activity** to see recent operations on this device.

- Type `/mcp` in the composer to select tools for a message. Each call requires approval. Use `/prompts` to preview text or `/webmcp` for compatible tools on an open page.
- On Web and Desktop, open **Settings → Skills** to read the bundled Cloud skills. Type `$cloud` in a Cloud chat to select Cloud Desktop or Cloud Environment Runtime. The environment setup flow attaches Setup automatically. Pasting its name into an ordinary chat does not start a build.
- On Desktop, open **Settings → Skills → Installed** to search and preview skills or commands. Use **Plugins & imports** to create a skill or command, browse workspace plugins, or review a local or public GitHub file. A plugin’s proposed MCP servers require a separate import. Removing the plugin leaves those servers in MCP settings.
- Type `$` or `/skill:` to select a skill. Use `$plugin:skill` or `[$label](skill://plugin:skill)` to choose the source. A short name selects a plugin skill only when it is unique and no standalone skill owns the name. Disabled skills still reserve their names. Desktop plugin installs stay local to the workspace. Cloud chats can use bundled and personal skills.
- Start a line with `/` to browse commands. Command instructions can use `$ARGUMENTS` for the rest of the line or `$1` and `$2` for individual arguments.

### Add a skill

For a skill that travels with your account, open **Settings → Skills → New skill** on Web or Desktop. Write or import a `SKILL.md` with YAML `name` and `description` fields and instructions below the front matter. Save it, then open the `$` picker in a new turn on any signed-in client. Choose `$personal:<name>` to use that version. Reopen the picker to refresh after editing on another device. No rebuild is needed.

From the CLI, use `legioncode skills add path/to/SKILL.md`, `legioncode skills list`, `legioncode skills show NAME`, `legioncode skills update path/to/SKILL.md` or `legioncode skills remove NAME`. Quote the task to preserve the dollar sign, for example `legioncode exec --cloud '$personal:review review my changes'` for a skill named `review`.

Personal skills sync only the selected Markdown document (up to 24 KiB encoded). Companion scripts, linked files and local workspace plugins stay on disk. Use explicit mentions and keep secrets out of instructions. Desktop saves the selected document with the local turn for retries. Edits and deletion affect future selections.

For a repository skill on Desktop, put a `SKILL.md` in `.agents/skills/<name>/` and select **Reload** in Skills settings. Start the file with YAML front matter containing a lowercase, hyphenated `name` and a `description` that says when to use it. Write the instructions below the closing `---`. Set `disable-model-invocation: true` to require explicit selection.

To ship an ordinary built-in skill, put the same file under `packages/platform-protocol/src/skills/app/<name>/` for Desktop or `packages/platform-protocol/src/skills/cloud/<plugin>/skills/<name>/` for Cloud. Match the folder name to the skill name. Rebuild the clients and hosted service to refresh the bundled catalogs. No registry edit is required. Bundled skills default to explicit selection. Only the trusted environment setup workflow can select installer profiles for automatic execution.

</details>

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities through the process in [SECURITY.md](SECURITY.md), and review the project standards in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

LegionCode is released under the [MIT License](LICENSE).

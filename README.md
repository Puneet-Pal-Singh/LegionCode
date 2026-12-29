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

Choose **Continue with GitHub** or **Continue with Google**. Desktop opens your default browser through `app.legioncode.dev/login`. Check the account shown and choose **Continue on desktop** to sign in on this device or **Continue to Web Agents** to stay in your browser. Sign in online the first time. Desktop can reopen your local profile offline when your operating system supports protected storage.

Local work is free. If Desktop finds an older profile, you can associate it with your account or choose **Later** and sign out. Your projects and history stay on this computer.

### Cloud

[Request a Cloud invitation](https://legioncode.dev/cloud/) with your GitHub email. If your invitation is tied to GitHub and you signed in with Google, link the invited GitHub account in **Settings → Account**. Use **Cloud & usage → Refresh status** to check your invitation.

Once approved, follow [Your first task](https://legioncode.dev/docs/quickstart/) to connect a repository and provider, make a small edit, and review it.

### Settings

Select your name at the bottom left of the welcome screen or workspace. Choose **Settings** to manage your account, **Support** for help, or **Log out** to end access on this device. When cloud tasks are running, you can keep them running or stop them before logging out. Tasks left running may continue to use machine time.

Choose your name in the menu to open **Settings → Account**. Review your name and email, manage GitHub and Google sign-in, or log out of this device. If GitHub is your only sign-in method, your next GitHub sign-in refreshes the verified primary email shown here. Link another method before removing your last one. In **Privacy**, optional analytics are off by default.

To permanently delete your LegionCode account, stop any active Cloud tasks. In **Settings → Account**, expand **Advanced settings**, choose **Delete**, type `DELETE`, then choose **Delete account**. This ends all hosted sessions and removes Cloud chats and workspaces. Cloud file cleanup runs separately and retries on the daily schedule. Local files stay on disk. A new account gets a separate local profile and cannot reopen the old profile’s history.

Open Settings and press `/` to search. Use **Providers** for LegionCode API keys, **Models** to choose what appears in the composer, and **Coding agents** for agent connections. In a cloud workspace, select a saved account and choose **Connect to workspace**.

Select a harness in **Coding agents** on Desktop. If a CLI is missing, follow its installation guide or choose an existing executable, then refresh. Open a local project to use interactive CLI sign-in.

- **Codex** supports ChatGPT, CLI sign-in and a saved OpenAI key. ChatGPT and CLI share a local profile. Choose **Connect to project** to use the ChatGPT account for the current project.
- **Claude Code** supports CLI sign-in and a saved Anthropic key. Chrome integration is optional and requires the browser extension.
- **OpenCode** lists providers and models separately. Choose **Add provider**, search and expand a row to connect. The list depends on the installed CLI or cloud workspace.
- **Antigravity** supports Google sign-in through the CLI and a saved Gemini key. Key-based sessions use a separate local profile.

Desktop saves provider keys in an unencrypted local database protected by OS file permissions. Confirm the executable before linking a key. New sessions and tools run by the CLI can use it. OpenCode also uses linked keys to discover models. If a key or executable changes, unlink and reconnect it. Unlinking leaves the key in **Providers** and does not end running sessions. Cloud key storage requires separate consent.

Use **Git & worktrees** to connect or disconnect GitHub repository access separately from sign-in. In **Settings → Cloud & usage**, check the connection, edit the project name and starting branch for future tasks, or copy a project command. Repository picker and cloud draft preferences apply on this device. **Git & worktrees** includes draft defaults and, on Desktop, controls for switching between linked worktrees.

### Run from source

See the [local development guide](https://legioncode.dev/docs/local-development/) for prerequisites, environment variables, Cloudflare bindings, and verification steps.

### Desktop integrations

In **Settings → MCP servers**, use **Discover** to start from a recommended server, **Import** to review a JSON, JSONC or TOML configuration, or **Installed** to copy a server found in a local agent. Copies leave the original files unchanged. Choose the target project and review variable references such as `${TOKEN}`. Re-enter omitted values and sign in separately when needed.

A connection check runs a local command with your permissions or contacts a remote service. Check only servers you trust. Review the tools, confirm access, and enable the experimental MCP gateway to use them across model providers in LegionCode Build. You can restrict a server by project or provider. Open **Activity** to see recent operations on this device.

- Type `/mcp` in the composer to select tools for a message. Each call requires approval. Use `/prompts` to preview text or `/webmcp` for compatible tools on an open page.
- Open **Settings → Skills → Installed** to search and preview skills or commands. Use **Plugins & imports** to create a skill or command, browse workspace plugins, or review a local or public GitHub file. A plugin’s proposed MCP servers require a separate import. Removing the plugin leaves those servers in MCP settings.
- Type `$` or `/skill:` to select a skill. Start a line with `/` to browse commands. Command instructions can use `$ARGUMENTS` for the rest of the line or `$1` and `$2` for individual arguments.

</details>

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities through the process in [SECURITY.md](SECURITY.md), and review the project standards in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

LegionCode is released under the [MIT License](LICENSE).

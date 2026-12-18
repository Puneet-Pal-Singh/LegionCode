# LegionCode

LegionCode is an open-source AI coding-agent workspace. Connect a GitHub repository, choose your model provider, and run coding tasks in isolated cloud workspaces from your browser.

Describe a change, follow the agent's work, and review the diff. Ask for revisions in the same conversation or leave inline feedback before taking a Git action.

Use models from frontier labs or open-weight models such as DeepSeek, GLM, Kimi, and more through OpenRouter, Cloudflare AI Gateway, and other supported providers. Bring your own API keys and choose a model for each task.

[Website](https://legioncode.dev/) · [Documentation](https://legioncode.dev/docs/)

## Why LegionCode?

We’re building LegionCode because we want working with coding agents to feel straightforward: bring your repository, pick a model, and stay close to the code as it changes. Conductor, OpenCode, and Codex inspired us to build a workspace of our own, with cloud execution and a choice of model providers.

LegionCode is open source so you can inspect how it works, run it yourself, and shape it around your own workflow. Desktop can run agents locally and gives you a choice of where your work runs.

## Demo

https://github.com/user-attachments/assets/63b74e6a-b3c3-48ca-aae9-7ad1ac99cce8

[Watch the original 4K demo on Google Drive](https://drive.google.com/file/d/19-WzmcB3nmhzkmBg2PpKwjtN7GGTHR8r/view?usp=sharing)

## Getting started

### Sign in

Choose **Continue with GitHub** or **Continue with Google**. Desktop opens your default browser through `app.legioncode.dev/login`. Check the account shown and choose **Continue on desktop** to sign in on this device or **Continue to Web Agents** to stay in your browser. Sign in online the first time. Desktop can reopen your local profile offline when your operating system supports protected storage.

Local work is free. If Desktop finds an older profile, you can associate it with your account or choose **Later** and sign out. Your projects and history stay on this computer.

Desktop shows local and Cloud chats together in Projects. Each chat takes one line. Hover over a chat to check where it runs. Activity shows the project above the title and the device or Cloud below it. Enable **Compact activity rows** in Settings for a single line. Desktop groups a local checkout with a Cloud project when they have a unique matching GitHub repository. The location menu below the composer switches where you work. Local chats and uncommitted changes stay on your computer. Sign in to the same account on Web to see Cloud chats.

To reuse project setup, choose **Default environment → Create environment** in a Cloud project on Web or Desktop. Name the environment, select GitHub repositories and choose **Get started** to save a draft and prepare a setup request. For an existing draft, choose **Set up in chat**. Send the proposed request to have the agent inspect and install dependencies. Review the command results. Open the environment again, choose **Edit → Load suggestion** if the agent returned a setup proposal, or enter the install script and startup instructions yourself. Keep secrets out of both fields.

Choose **Save draft → Publish** to make the setup available in your other Cloud chats. Draft edits stay private to your account and leave the published version unchanged. **Apply to this chat** inserts the published setup from the list or the current edits from the editor into your next message for review. Applying edits leaves the saved version alone. Before sending, reopen the picker and choose **Save for future chats** to create a named copy, or **Use default environment** to remove the setup. Commands use the chat’s normal permission settings. Each run checks out the current project only. Other selected repositories provide context and let you reuse the setup when you open them separately. Each fresh sandbox may need to reinstall dependencies.

To continue a Desktop chat in the other location, type `/handoff` and review the selected history. Open the matching project, insert the text into an empty draft and add your next request. This moves conversation context only. Check the branch and working tree separately.

To reuse a device key, open the Cloud project on Desktop, choose **Use in Cloud** in the composer or **Providers**, and confirm the workspace. This saves an encrypted copy for Cloud agents and keeps the original on your device. Desktop and Web share Cloud provider connections, model visibility and workspace defaults. An explicit model choice for a chat stays on the client where you made it.

In LegionCode Native, **Supervised** prompts before file edits and commands. **Auto-accept edits** allows project edits and asks before commands. **Full access** allows both automatically, including commands that may access files outside the project on your Mac. All three let the agent read project files and inspect Git status and diffs without prompting. For supported local actions, open the menu beside **Allow once** to allow matching requests in this chat. Dedicated web search and MCP calls still ask. Plan mode remains read-only.

A failed read or invalid tool input appears in the workflow and the model can continue with another action. When the agent asks for a decision, choose an option, type a reply, or skip an optional question. Answering a question never grants tool permissions.

### Cloud

[Request access](https://legioncode.dev/cloud/) to the private alpha. If your invitation is tied to GitHub and you signed in with Google, link the invited GitHub account in **Settings → Account**. Use **Cloud & usage → Refresh status** to check your invitation.

Once approved, follow [Your first task](https://legioncode.dev/docs/quickstart/) to connect a repository and provider, make a small edit, and review it.

### Settings

Select your name at the bottom left of the welcome screen or workspace. Choose **Settings** to manage your account, **Support** for help, or **Log out** to end access on this device. When cloud tasks are running, you can keep them running or stop them before logging out. Tasks left running may continue to use machine time.

Choose your name in the menu to open **Settings → Account**. Review your name and email, manage GitHub and Google sign-in, or log out of this device. If GitHub is your only sign-in method, your next GitHub sign-in refreshes the verified primary email shown here. Link another method before removing your last one. In **Privacy**, optional analytics are off by default.

To permanently delete your LegionCode account, stop any active Cloud tasks. In **Settings → Account**, expand **Advanced settings**, choose **Delete**, type `DELETE`, then choose **Delete account**. This ends all hosted sessions and removes Cloud chats and workspaces. Cloud file cleanup runs separately and retries on the daily schedule. Local files stay on disk. A new account gets a separate local profile and cannot reopen the old profile’s history.

Open Settings and press `/` to search. Use **Providers** for LegionCode API keys, **Models** to choose what appears in the composer, and **Coding agents** for agent connections. In a cloud workspace, select a saved account and choose **Connect to workspace**.

On Desktop, open **Coding agents**. If a CLI is missing, follow its installation guide or choose an existing executable, then refresh. Open a local project to use interactive CLI sign-in.

- **Codex** supports ChatGPT, CLI sign-in and a saved OpenAI key. ChatGPT and CLI share a local profile. Choose **Connect to project** to use the ChatGPT account for the current project.
- **Claude Code** supports CLI sign-in and a saved Anthropic key. Chrome integration is optional and requires the browser extension.
- **OpenCode** lists providers and models separately. Choose **Add provider**, search and expand a row to connect. The list depends on the installed CLI or cloud workspace.
- **Antigravity** supports Google sign-in through the CLI and a saved Gemini key. Key-based sessions use a separate local profile.

Desktop saves provider keys in an unencrypted local database protected by OS file permissions. Confirm the executable before linking a key. New sessions and tools run by the CLI can use it. OpenCode also uses linked keys to discover models. If a key or executable changes, unlink and reconnect it. Unlinking leaves the key in **Providers** and does not end running sessions. Cloud key storage requires separate consent.

Use **Git & worktrees** to connect or disconnect GitHub repository access separately from sign-in. In **Settings → Cloud & usage**, check the connection, edit the project name and starting branch for future tasks, or copy a project command. Repository picker and cloud draft preferences apply on this device. **Git & worktrees** includes draft defaults and, on Desktop, controls for switching between linked worktrees.

### Run from source

Local development is being stabilized. See the [local development guide](https://legioncode.dev/docs/local-development/) for prerequisites, environment variables, Cloudflare bindings, and verification steps.

### Desktop integrations

In **Settings → MCP servers**, use **Discover** to start from a recommended server, **Import** to review a JSON, JSONC or TOML configuration, or **Installed** to copy a server found in a local agent. Copies leave the original files unchanged. Choose the target project and review variable references such as `${TOKEN}`. Re-enter omitted values and sign in separately when needed.

A connection check runs a local command with your permissions or contacts a remote service. Check only servers you trust. Review the tools, confirm access, and enable the experimental MCP gateway to use them across model providers in LegionCode Build. You can restrict a server by project or provider. Open **Activity** to see recent operations on this device.

- Type `/mcp` in the composer to select tools for a message. Each call requires approval. Use `/prompts` to preview text or `/webmcp` for compatible tools on an open page.
- Open **Settings → Skills → Installed** to search and preview skills or commands. Use **Plugins & imports** to create a skill or command, browse workspace plugins, or review a local or public GitHub file. A plugin’s proposed MCP servers require a separate import. Removing the plugin leaves those servers in MCP settings.
- Type `$` or `/skill:` to select a skill. Start a line with `/` to browse commands. Command instructions can use `$ARGUMENTS` for the rest of the line or `$1` and `$2` for individual arguments.

## Some notes

Desktop and CLI clients for local agent execution are in active development, along with orchestration for agent harnesses such as Codex, OpenCode, and Claude Code.

## Documentation

The [documentation](https://legioncode.dev/docs/) covers setup, providers, permissions, troubleshooting, and self-hosting.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities through the process in [SECURITY.md](SECURITY.md), and review the project standards in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

LegionCode is released under the [MIT License](LICENSE).

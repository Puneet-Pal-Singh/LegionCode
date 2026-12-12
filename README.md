# LegionCode

LegionCode is an open-source AI coding-agent workspace. Connect a GitHub repository, choose your model provider, and run coding tasks in isolated cloud workspaces from your browser.

Describe a change, follow the agent's work, and review the diff. Ask for revisions in the same conversation or leave inline feedback before taking a Git action.

Use models from frontier labs or open-weight models such as DeepSeek, GLM, Kimi, and more through OpenRouter, Cloudflare AI Gateway, and other supported providers. Bring your own API keys and choose a model for each task.

[Website](https://legioncode.dev/) · [Documentation](https://legioncode.dev/docs/)

## Why LegionCode?

We’re building LegionCode because we want working with coding agents to feel straightforward: bring your repository, pick a model, and stay close to the code as it changes. Conductor, OpenCode, and Codex inspired us to build a workspace of our own, with cloud execution and a choice of model providers.

LegionCode is open source so you can inspect how it works, run it yourself, and shape it around your own workflow. Local execution is also in development, so you’ll be able to choose where your agents run as well as which models they use.

## Demo

https://github.com/user-attachments/assets/63b74e6a-b3c3-48ca-aae9-7ad1ac99cce8

[Watch the original 4K demo on Google Drive](https://drive.google.com/file/d/19-WzmcB3nmhzkmBg2PpKwjtN7GGTHR8r/view?usp=sharing)

## Getting started

### Cloud

Try LegionCode Cloud (currently in private alpha) by [requesting access](https://legioncode.dev/cloud/) with the email associated with your GitHub account.

Once approved, follow [Your first task](https://legioncode.dev/docs/quickstart/) to connect a repository and provider, make a small edit, and review it.

### Settings

Open Settings and press `/` to search. Use **Providers** for LegionCode API keys, **Models** to choose what appears in the composer, and **Coding agents** for agent connections. In a cloud workspace, select a saved account and choose **Connect to workspace**.

On Desktop, open **Coding agents**. If a CLI is missing, follow its installation guide or choose an existing executable, then refresh. Open a local project to use interactive CLI sign-in.

- **Codex** supports ChatGPT, CLI sign-in and a saved OpenAI key. ChatGPT and CLI share a local profile. Choose **Connect to project** to use the ChatGPT account for the current project.
- **Claude Code** supports CLI sign-in and a saved Anthropic key. Chrome integration is optional and requires the browser extension.
- **OpenCode** lists providers and models separately. Choose **Add provider**, search and expand a row to connect. The list depends on the installed CLI or cloud workspace.
- **Antigravity** supports Google sign-in through the CLI and a saved Gemini key. Key-based sessions use a separate local profile.

Desktop saves provider keys in an unencrypted local database protected by OS file permissions. Confirm the executable before linking a key. New sessions and tools run by the CLI can use it. OpenCode also uses linked keys to discover models. If a key or executable changes, unlink and reconnect it. Unlinking leaves the key in **Providers** and does not end running sessions. Cloud key storage requires separate consent.

Use **Cloud account** for GitHub access. In **Settings → Cloud**, check the connection, edit the project name and starting branch for future tasks, or copy a project command. Repository picker and cloud draft preferences apply on this device. **Git & worktrees** includes draft defaults and, on Desktop, controls for switching between linked worktrees.

### Run from source

Local development is being stabilized. See the [local development guide](https://legioncode.dev/docs/local-development/) for prerequisites, environment variables, Cloudflare bindings, and verification steps.

## Some notes

Desktop and CLI clients for local agent execution are in active development, along with orchestration for agent harnesses such as Codex, OpenCode, and Claude Code.

## Documentation

The [documentation](https://legioncode.dev/docs/) covers setup, providers, permissions, troubleshooting, and self-hosting.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Report vulnerabilities through the process in [SECURITY.md](SECURITY.md), and review the project standards in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

LegionCode is released under the [MIT License](LICENSE).

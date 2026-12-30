export const site = {
  name: "LegionCode",
  url: "https://legioncode.dev",
  description:
    "Run coding agents on your Mac or in isolated cloud workspaces. Choose your model, inspect commands and review each diff in LegionCode.",
  githubUrl: "https://github.com/Puneet-Pal-Singh/LegionCode",
  xUrl: "https://x.com/legioncodedev",
  desktopReleases: "https://github.com/Puneet-Pal-Singh/LegionCode/releases",
  agentsUrl: "https://legioncode.dev/agents/",
  docsUrl: "https://legioncode.dev/docs/",
  ogImage: "/assets/legioncode-og-final.png",
} as const;

export const docsRoutes = [
  "overview",
  "quickstart",
  "private-alpha",
  "repositories",
  "runs",
  "review",
  "parallel-tasks",
  "providers",
  "credentials",
  "permissions",
  "architecture",
  "execution",
  "persistence",
  "local-development",
  "deployment",
  "environment-variables",
  "troubleshooting",
  "changelog",
] as const;

export const productStructuredData = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: site.name,
  url: site.url,
  description: site.description,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Web, macOS (Apple silicon)",
  codeRepository: site.githubUrl,
  license: "https://opensource.org/license/mit",
  featureList: [
    "Isolated cloud workspaces for coding-agent runs",
    "Configurable model providers",
    "Review-first file changes",
  ],
} as const;

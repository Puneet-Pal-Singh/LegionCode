import type { Draft } from "../../shared/mcp";

type Recommendation = { title: string; purpose: string; entry: Draft };

function remote(title: string, purpose: string, url: string, oauth = true): Recommendation {
  return {
    title, purpose,
    entry: {
      name: title.toLowerCase().replaceAll(" ", "-"),
      config: { type: "http", url, headers: {}, oauth: oauth ? {} : undefined },
    },
  };
}

// Bundled metadata only. Browsing the directory never contacts third parties.
export const recommendations: Recommendation[] = [
  {
    title: "GitHub", purpose: "Issues and pull requests",
    entry: {
      name: "github",
      config: { type: "http", url: "https://api.githubcopilot.com/mcp/",
        headers: { Authorization: "Bearer ${GITHUB_TOKEN}" } },
    },
  },
  remote("Linear", "Projects and issues", "https://mcp.linear.app/mcp"),
  remote("Notion", "Pages and databases", "https://mcp.notion.com/mcp"),
  remote("Figma", "Designs and components", "https://mcp.figma.com/mcp"),
  remote("Vercel", "Deployments and logs", "https://mcp.vercel.com"),
  remote("Supabase", "Databases and projects", "https://mcp.supabase.com/mcp"),
  remote("Sentry", "Errors and performance", "https://mcp.sentry.dev/mcp"),
  remote("Context7", "Library documentation", "https://mcp.context7.com/mcp", false),
  remote("Cloudflare Docs", "Developer documentation", "https://docs.mcp.cloudflare.com/mcp", false),
  remote("Stripe", "Customers and payments", "https://mcp.stripe.com/"),
  remote("Neon", "Postgres projects", "https://mcp.neon.tech/mcp"),
  remote("PlanetScale", "Database insights", "https://mcp.pscale.dev/mcp/planetscale-insights-only"),
  remote("Atlassian", "Jira and Confluence", "https://mcp.atlassian.com/v2/mcp"),
  remote("Asana", "Projects and tasks", "https://mcp.asana.com/v2/mcp"),
  remote("Airtable", "Bases and records", "https://mcp.airtable.com/mcp"),
  remote("Granola", "Meeting notes", "https://mcp.granola.ai/mcp"),
  remote("PostHog", "Product analytics", "https://mcp.posthog.com/mcp"),
  remote("Amplitude", "Analytics and cohorts", "https://mcp.amplitude.com/mcp"),
  remote("Datadog", "Metrics and logs (US1)", "https://mcp.datadoghq.com/v1/mcp"),
  remote("Exa", "Web search", "https://mcp.exa.ai/mcp", false),
  {
    title: "Playwright", purpose: "Local browser automation",
    entry: { name: "playwright", config: {
      type: "stdio", command: "npx", args: ["-y", "@playwright/mcp", "--isolated"], env: {},
    } },
  },
  {
    title: "Firecrawl", purpose: "Extract website content",
    entry: { name: "firecrawl", config: {
      type: "stdio", command: "npx", args: ["-y", "firecrawl-mcp"],
      env: { FIRECRAWL_API_KEY: "${FIRECRAWL_API_KEY}" },
    } },
  },
];

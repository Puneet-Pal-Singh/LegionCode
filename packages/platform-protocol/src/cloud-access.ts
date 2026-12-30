import { z } from "zod";

// Shared wire and storage bounds for a single account. The caller cannot
// change a quota, visibility or network permission through a skill.
export const cloudEnvironmentLimits = Object.freeze({
  environments: 16, repositories: 8, name: 80, description: 600, installScript: 8192, startInstructions: 4096,
});

// Exact DNS names only. No URLs, wildcard suffix matches, IP literals or alternate ports.
export const CloudHostSchema = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
  .refine(host => !/\.(internal|localhost|local|invalid|test|onion)$/.test(host));
export const CloudPortSchema = z.number().int().min(1024).max(65535);
const distinct = (values: unknown[]) => new Set(values).size === values.length;
const key = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
  .refine(k => !/^(?:LD_|DYLD_|BASH|GIT_|PYTHON|LC_|LEGION|NODE_|NPM_CONFIG_|SSH_|SSL_|CURL_|ENV$|PATH$|HOME$|LANG$|IFS$|SHELLOPTS$|CDPATH$|USER$|SHELL$|CONSTRUCTOR$|PROTOTYPE$|__PROTO__$)/i.test(k));
const scope = z.enum(["environment", "personal"]);
export const CloudVariableSchema = z.object({ key, scope, value: z.string().max(2048).regex(/^[^\0]*$/) }).strict();
export const CloudSecretSchema = z.object({
  key, scope, domains: z.array(CloudHostSchema).max(12).refine(distinct), ref: z.string().uuid().optional(),
}).strict();
export const CloudSecretWriteSchema = z.object({ key, value: z.string().min(1).max(2048).regex(/^[\x20-\x7e]+$/) }).strict();

export const CloudAccessSchema = z.object({
  unrestricted: z.boolean(), packages: z.boolean(), domains: z.array(CloudHostSchema).max(64).refine(distinct),
  ports: z.array(CloudPortSchema).max(16).refine(distinct), ssh: z.boolean(),
  variables: z.array(CloudVariableSchema).max(32), secrets: z.array(CloudSecretSchema).max(16),
}).strict().refine(a => distinct([...a.variables, ...a.secrets].map(v => v.key)), "Use each key only once.");
export type CloudAccess = z.infer<typeof CloudAccessSchema>;
export const packageHosts = [
  "registry.npmjs.org", "registry.yarnpkg.com", "yarnpkg.com", "repo.yarnpkg.com", "nodejs.org",
  "pypi.org", "files.pythonhosted.org", "pypi.python.org", "astral.sh", "download.pytorch.org",
  "proxy.golang.org", "sum.golang.org", "go.dev", "dl.google.com", "storage.googleapis.com",
  "crates.io", "index.crates.io", "static.crates.io", "static.rust-lang.org", "sh.rustup.rs",
  "rubygems.org", "index.rubygems.org", "repo.maven.apache.org", "repo1.maven.org", "plugins.gradle.org",
  "services.gradle.org", "downloads.gradle.org", "api.nuget.org", "globalcdn.nuget.org",
  "repo.packagist.org", "getcomposer.org", "archive.ubuntu.com", "security.ubuntu.com", "deb.debian.org",
  "security.debian.org", "dl-cdn.alpinelinux.org", "hex.pm", "repo.hex.pm", "pub.dev", "deno.land", "jsr.io",
];

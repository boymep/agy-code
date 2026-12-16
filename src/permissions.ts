import type {
  ModeOption,
  PermissionAutoRule,
  PermissionOption,
  PermissionRuleBucket,
  PermissionsConfig,
} from "./types";

export const BYPASS_MODE_ID = "bypass";

export const BYPASS_MODE_OPTION: ModeOption = {
  id: BYPASS_MODE_ID,
  name: "Bypass permissions",
  description:
    "Auto-approve all tool, command, and MCP requests without asking.",
};

const MAX_COMMAND_RULE_LEN = 200;
const MCP_TITLE_RE = /\bmcp_([a-z0-9][a-z0-9_-]*)/i;

type PermissionTarget =
  | { kind: "mcp"; server: string; tool: string }
  | { kind: "mcpName"; name: string }
  | { kind: "command"; commandLine: string };

export function withBypassMode(modes: ModeOption[]): ModeOption[] {
  if (modes.length === 0 || modes.some((mode) => mode.id === BYPASS_MODE_ID)) {
    return modes;
  }
  return [...modes, BYPASS_MODE_OPTION];
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeMcpToken(value: string): string {
  return value.toLowerCase().replace(/-/g, "_");
}

function extractDetailTarget(
  detail: string | undefined,
): PermissionTarget | undefined {
  if (!detail) {
    return undefined;
  }
  const trimmed = detail.trim();
  if (!trimmed.startsWith("{")) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }

  const obj = parsed as Record<string, unknown>;
  const server =
    asNonEmptyString(obj.ServerName) ??
    asNonEmptyString(obj.serverName) ??
    asNonEmptyString(obj.server);
  const tool =
    asNonEmptyString(obj.ToolName) ??
    asNonEmptyString(obj.toolName) ??
    asNonEmptyString(obj.tool);
  if (server && tool) {
    return { kind: "mcp", server, tool };
  }

  const commandLine =
    asNonEmptyString(obj.CommandLine) ?? asNonEmptyString(obj.command);
  if (commandLine) {
    return { kind: "command", commandLine };
  }

  return undefined;
}

function extractTarget(
  title: string,
  detail: string | undefined,
): PermissionTarget | undefined {
  const fromDetail = extractDetailTarget(detail);
  if (fromDetail) {
    return fromDetail;
  }
  const match = title.match(MCP_TITLE_RE);
  if (match) {
    return { kind: "mcpName", name: match[0].toLowerCase() };
  }
  return undefined;
}

function matchesMcpRule(pattern: string, server: string, tool: string): boolean {
  if (!pattern) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  const slashIdx = pattern.indexOf("/");
  if (slashIdx > 0) {
    const serverPat = pattern.slice(0, slashIdx);
    const toolPat = pattern.slice(slashIdx + 1);
    if (!toolPat) {
      return false;
    }
    if (serverPat !== "*" && serverPat !== server) {
      return false;
    }
    if (toolPat === "*") {
      return true;
    }
    if (toolPat.endsWith("*")) {
      return tool.startsWith(toolPat.slice(0, -1));
    }
    return tool === toolPat;
  }
  if (slashIdx === 0) {
    return false;
  }
  const canonical = `mcp_${normalizeMcpToken(server)}_${normalizeMcpToken(tool)}`;
  const normPat = normalizeMcpToken(pattern);
  if (normPat.endsWith("*")) {
    return canonical.startsWith(normPat.slice(0, -1));
  }
  return canonical === normPat;
}

function matchesMcpNameRule(pattern: string, name: string): boolean {
  if (!pattern) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  const targetName = name.toLowerCase();
  const slashIdx = pattern.indexOf("/");
  if (slashIdx > 0) {
    const serverPat = pattern.slice(0, slashIdx);
    const toolPat = pattern.slice(slashIdx + 1).toLowerCase();
    if (!toolPat) {
      return false;
    }
    if (serverPat === "*") {
      return toolPat === "*";
    }
    const prefix = `mcp_${normalizeMcpToken(serverPat)}_`;
    if (toolPat === "*") {
      return targetName.startsWith(prefix);
    }
    if (toolPat.endsWith("*")) {
      return targetName.startsWith(prefix + toolPat.slice(0, -1));
    }
    return targetName === prefix + toolPat;
  }
  if (slashIdx === 0) {
    return false;
  }
  const pat = pattern.toLowerCase();
  if (pat.endsWith("*")) {
    return targetName.startsWith(pat.slice(0, -1));
  }
  return targetName === pat;
}

function matchesCommandRule(pattern: string, commandLine: string): boolean {
  if (!pattern) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  const cmd = commandLine.trim();
  if (pattern.endsWith("*")) {
    return cmd.startsWith(pattern.slice(0, -1));
  }
  return (
    cmd === pattern ||
    cmd.startsWith(`${pattern} `) ||
    cmd.startsWith(`${pattern}\t`)
  );
}

function matchesRule(rule: string, target: PermissionTarget): boolean {
  const trimmed = rule.trim();
  if (trimmed.startsWith("mcp(") && trimmed.endsWith(")")) {
    const pattern = trimmed.slice(4, -1).trim();
    if (target.kind === "mcp") {
      return matchesMcpRule(pattern, target.server, target.tool);
    }
    if (target.kind === "mcpName") {
      return matchesMcpNameRule(pattern, target.name);
    }
    return false;
  }
  if (trimmed.startsWith("command(") && trimmed.endsWith(")")) {
    if (target.kind !== "command") {
      return false;
    }
    return matchesCommandRule(trimmed.slice(8, -1).trim(), target.commandLine);
  }
  return false;
}

export function deriveAlwaysAllowRule(
  title: string,
  detail?: string,
): PermissionAutoRule | undefined {
  const target = extractTarget(title, detail);
  if (!target) {
    return undefined;
  }
  if (target.kind === "mcp") {
    return { scope: "mcp", pattern: `${target.server}/${target.tool}` };
  }
  if (target.kind === "mcpName") {
    return { scope: "mcp", pattern: target.name };
  }
  const pattern = target.commandLine.trim();
  if (!pattern || pattern.length > MAX_COMMAND_RULE_LEN || /[\r\n]/.test(pattern)) {
    return undefined;
  }
  return { scope: "command", pattern };
}

export function formatPermissionRule(rule: PermissionAutoRule): string {
  return `${rule.scope}(${rule.pattern})`;
}

export function evaluatePermission(
  title: string,
  detail: string | undefined,
  config: PermissionsConfig,
): PermissionRuleBucket {
  const target = extractTarget(title, detail);
  if (!target) {
    return "ask";
  }
  if (config.deny.some((rule) => matchesRule(rule, target))) {
    return "deny";
  }
  if (config.ask.some((rule) => matchesRule(rule, target))) {
    return "ask";
  }
  if (config.allow.some((rule) => matchesRule(rule, target))) {
    return "allow";
  }
  return "ask";
}

export function pickAllowOption(
  options: PermissionOption[],
): PermissionOption | undefined {
  return (
    options.find((opt) => opt.kind === "allow_once") ??
    options.find((opt) => opt.kind.startsWith("allow")) ??
    options.find((opt) => /allow|approve|yes/i.test(opt.name))
  );
}

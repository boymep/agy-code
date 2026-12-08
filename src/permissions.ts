import type {
  PermissionOption,
  PermissionRuleBucket,
  PermissionsConfig,
} from "./types";

type PermissionTarget =
  | { kind: "mcp"; server: string; tool: string }
  | { kind: "command"; commandLine: string };

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function extractTarget(detail: string | undefined): PermissionTarget | undefined {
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

function matchesMcpRule(pattern: string, server: string, tool: string): boolean {
  if (!pattern) {
    return false;
  }
  if (pattern === "*") {
    return true;
  }
  const slashIdx = pattern.indexOf("/");
  if (slashIdx <= 0) {
    return false;
  }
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
    if (target.kind !== "mcp") {
      return false;
    }
    return matchesMcpRule(trimmed.slice(4, -1).trim(), target.server, target.tool);
  }
  if (trimmed.startsWith("command(") && trimmed.endsWith(")")) {
    if (target.kind !== "command") {
      return false;
    }
    return matchesCommandRule(trimmed.slice(8, -1).trim(), target.commandLine);
  }
  return false;
}

export function evaluatePermission(
  _title: string,
  detail: string | undefined,
  config: PermissionsConfig,
): PermissionRuleBucket {
  const target = extractTarget(detail);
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

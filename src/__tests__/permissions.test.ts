import { describe, expect, it } from "vitest";
import { evaluatePermission, pickAllowOption } from "../permissions";
import type { PermissionOption, PermissionsConfig } from "../types";

function makeConfig(
  overrides: Partial<Pick<PermissionsConfig, "allow" | "ask" | "deny">> = {},
): PermissionsConfig {
  return {
    allow: overrides.allow ?? [],
    ask: overrides.ask ?? [],
    deny: overrides.deny ?? [],
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: false,
    settingsPath: "/Users/alice/.gemini/antigravity-cli/settings.json",
  };
}

describe("evaluatePermission", () => {
  describe("MCP rules", () => {
    it("matches exact server/tool rules and rejects non-matching servers or tools", () => {
      const config = makeConfig({ allow: ["mcp(github/list_issues)"] });

      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ ServerName: "github", ToolName: "list_issues" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ ServerName: "github", ToolName: "create_issue" }),
          config,
        ),
      ).toBe("ask");

      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ ServerName: "gitlab", ToolName: "list_issues" }),
          config,
        ),
      ).toBe("ask");
    });

    it("matches server wildcards, tool prefix wildcards, and global wildcard", () => {
      const serverWildcard = makeConfig({ allow: ["mcp(github/*)"] });
      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ ServerName: "github", ToolName: "get_pr" }),
          serverWildcard,
        ),
      ).toBe("allow");
      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ ServerName: "linear", ToolName: "get_pr" }),
          serverWildcard,
        ),
      ).toBe("ask");

      const prefixWildcard = makeConfig({ allow: ["mcp(github/list_*)"] });
      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ serverName: "github", toolName: "list_repos" }),
          prefixWildcard,
        ),
      ).toBe("allow");
      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ serverName: "github", toolName: "delete_repo" }),
          prefixWildcard,
        ),
      ).toBe("ask");

      const globalWildcard = makeConfig({ allow: ["mcp(*)"] });
      expect(
        evaluatePermission(
          "MCP tool",
          JSON.stringify({ server: "acme", tool: "ping" }),
          globalWildcard,
        ),
      ).toBe("allow");
    });
  });

  describe("command rules", () => {
    it("matches exact commands and commands with arguments, without partial-word matches", () => {
      const config = makeConfig({
        allow: ["command(npm install)", "command(git)"],
      });

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm install" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm install lodash" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm installer" }),
          config,
        ),
      ).toBe("ask");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ command: "git status" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ command: "gitlab-runner exec" }),
          config,
        ),
      ).toBe("ask");
    });

    it("matches wildcard command rules", () => {
      const config = makeConfig({ allow: ["command(npm test*)"] });

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm test" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm test:unit --watch" }),
          config,
        ),
      ).toBe("allow");

      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "npm run build" }),
          config,
        ),
      ).toBe("ask");

      const allCommands = makeConfig({ allow: ["command(*)"] });
      expect(
        evaluatePermission(
          "Run command",
          JSON.stringify({ CommandLine: "echo hi" }),
          allCommands,
        ),
      ).toBe("allow");
    });
  });

  describe("precedence", () => {
    it("enforces deny > ask > allow", () => {
      const detail = JSON.stringify({
        ServerName: "github",
        ToolName: "delete_repo",
      });

      expect(
        evaluatePermission(
          "MCP tool",
          detail,
          makeConfig({
            allow: ["mcp(github/*)"],
            deny: ["mcp(github/delete_repo)"],
          }),
        ),
      ).toBe("deny");

      expect(
        evaluatePermission(
          "MCP tool",
          detail,
          makeConfig({
            allow: ["mcp(github/*)"],
            ask: ["mcp(github/delete_repo)"],
          }),
        ),
      ).toBe("ask");

      expect(
        evaluatePermission(
          "MCP tool",
          detail,
          makeConfig({
            allow: ["mcp(*)"],
            ask: ["mcp(github/*)"],
            deny: ["mcp(github/delete_*)"],
          }),
        ),
      ).toBe("deny");
    });
  });

  describe("unknown or unparseable detail", () => {
    it("safely returns ask", () => {
      const config = makeConfig({
        allow: ["mcp(*)", "command(*)"],
        deny: ["mcp(*)", "command(*)"],
      });

      expect(evaluatePermission("Unknown", undefined, config)).toBe("ask");
      expect(evaluatePermission("Unknown", "", config)).toBe("ask");
      expect(evaluatePermission("Unknown", "not json", config)).toBe("ask");
      expect(evaluatePermission("Unknown", "[1, 2, 3]", config)).toBe("ask");
      expect(
        evaluatePermission("Unknown", JSON.stringify({ path: "/tmp/a" }), config),
      ).toBe("ask");
    });
  });
});

describe("pickAllowOption", () => {
  it("prefers allow_once over allow_always and falls back to name match", () => {
    const options: PermissionOption[] = [
      { optionId: "deny", name: "Reject", kind: "reject_once" },
      { optionId: "always", name: "Allow always", kind: "allow_always" },
      { optionId: "once", name: "Allow once", kind: "allow_once" },
    ];
    expect(pickAllowOption(options)?.optionId).toBe("once");

    expect(
      pickAllowOption([
        { optionId: "deny", name: "Reject", kind: "reject_once" },
        { optionId: "always", name: "Allow always", kind: "allow_always" },
      ])?.optionId,
    ).toBe("always");

    expect(
      pickAllowOption([
        { optionId: "no", name: "No", kind: "other" },
        { optionId: "yes", name: "Approve action", kind: "other" },
      ])?.optionId,
    ).toBe("yes");

    expect(
      pickAllowOption([{ optionId: "no", name: "Cancel", kind: "reject_once" }]),
    ).toBeUndefined();
  });
});

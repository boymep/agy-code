import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import { matchesSessionCwd } from "../sessions";

const HOME = "/Users/alice";

describe("matchesSessionCwd", () => {
  it("matches only home dir and empty cwd when no workspace is open", () => {
    expect(matchesSessionCwd("", undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(HOME, undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/`, undefined, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/acme/app`, undefined, HOME)).toBe(false);
    expect(matchesSessionCwd(`${HOME}/projects/x`, undefined, HOME)).toBe(false);
    expect(matchesSessionCwd("/tmp/other", undefined, HOME)).toBe(false);
  });

  it("matches only exact home dir and empty cwd when workspace equals homeDir", () => {
    expect(matchesSessionCwd("", HOME, HOME)).toBe(true);
    expect(matchesSessionCwd(HOME, HOME, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/`, `${HOME}/`, HOME)).toBe(true);
    expect(matchesSessionCwd(`${HOME}/acme/app`, HOME, HOME)).toBe(false);
    expect(matchesSessionCwd(`${HOME}/projects/x`, HOME, HOME)).toBe(false);
  });

  it("matches exact project workspace and nested subdirs only", () => {
    const workspace = `${HOME}/acme/app`;
    expect(matchesSessionCwd(workspace, workspace, HOME)).toBe(true);
    expect(matchesSessionCwd(`${workspace}/`, workspace, HOME)).toBe(true);
    expect(matchesSessionCwd(`${workspace}/sub`, workspace, HOME)).toBe(true);
    expect(matchesSessionCwd(`${workspace}/a/b`, `${workspace}/`, HOME)).toBe(
      true,
    );
    expect(matchesSessionCwd(`${HOME}/acme/app-2`, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd(`${HOME}/acme/app2/sub`, workspace, HOME)).toBe(
      false,
    );
    expect(matchesSessionCwd(`${HOME}/acme`, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd(HOME, workspace, HOME)).toBe(false);
    expect(matchesSessionCwd("", workspace, HOME)).toBe(false);
  });
});

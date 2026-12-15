import type { SlashCommand } from "../../../src/types";

export interface RankableCommand extends SlashCommand {
  aliases?: string[];
}

function scoreCommand(cmd: RankableCommand, q: string): number | null {
  const name = cmd.name.toLowerCase();
  const aliases = cmd.aliases?.map((a) => a.toLowerCase()) ?? [];
  if (name === q) {
    return 0;
  }
  if (aliases.some((a) => a === q)) {
    return 1;
  }
  if (name.startsWith(q)) {
    return 2;
  }
  if (aliases.some((a) => a.startsWith(q))) {
    return 3;
  }
  if (name.includes(q) || aliases.some((a) => a.includes(q))) {
    return 4;
  }
  if ((cmd.description ?? "").toLowerCase().includes(q)) {
    return 5;
  }
  return null;
}

export function filterSlashCommands<T extends RankableCommand>(
  commands: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return commands;
  }
  const scored: Array<{ cmd: T; score: number; index: number }> = [];
  for (let i = 0; i < commands.length; i += 1) {
    const cmd = commands[i];
    const score = scoreCommand(cmd, q);
    if (score !== null) {
      scored.push({ cmd, score, index: i });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((entry) => entry.cmd);
}

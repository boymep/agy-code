import { describe, expect, it } from "vitest";
import {
  buildElicitationAnswers,
  buildElicitationContent,
  buildElicitationFields,
  createInitialDraft,
  formatElicitationAnswer,
  isElicitationComplete,
  normalizeElicitationSchema,
} from "../elicitation";
import type { ElicitationPrompt } from "../types";

describe("normalizeElicitationSchema", () => {
  it("normalizes valid agy ask_question schema with oneOf, items.anyOf, and required", () => {
    const schema = normalizeElicitationSchema({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Choose database",
          description: "Primary store",
          oneOf: [
            { const: "pg", title: "PostgreSQL" },
            { const: "sqlite" },
          ],
        },
        q1: {
          type: "array",
          title: "Pick modules",
          items: {
            anyOf: [
              { const: "auth", title: "Auth" },
              { const: "logs", title: "Logs" },
            ],
          },
        },
      },
      required: ["q0"],
    });

    expect(schema).toEqual({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Choose database",
          description: "Primary store",
          oneOf: [
            { const: "pg", title: "PostgreSQL" },
            { const: "sqlite", title: "sqlite" },
          ],
        },
        q1: {
          type: "array",
          title: "Pick modules",
          items: {
            anyOf: [
              { const: "auth", title: "Auth" },
              { const: "logs", title: "Logs" },
            ],
          },
        },
      },
      required: ["q0"],
    });
  });

  it("handles malformed or missing schema safely", () => {
    expect(normalizeElicitationSchema(null)).toEqual({
      type: "object",
      properties: {},
    });
    expect(normalizeElicitationSchema("invalid")).toEqual({
      type: "object",
      properties: {},
    });
  });
});

describe("buildElicitationFields", () => {
  it("orders qN numerically and pairs qN_other onto its question", () => {
    const schema = normalizeElicitationSchema({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "First",
          oneOf: [{ const: "a", title: "Option A" }],
        },
        q0_other: {
          type: "string",
          title: "Other",
          description: "Optional free-form answer",
        },
        q1: {
          type: "array",
          title: "Second",
          items: { enum: ["x", "y"] },
        },
        q10: {
          type: "string",
          title: "Eleventh",
        },
        q2: {
          type: "boolean",
          title: "Third",
        },
        customNote: {
          type: "number",
          title: "Retries",
        },
      },
      required: ["q0", "customNote"],
    });

    const fields = buildElicitationFields(schema);
    expect(fields.map((f) => f.key)).toEqual([
      "q0",
      "q1",
      "q2",
      "q10",
      "customNote",
    ]);
    expect(fields[0]).toMatchObject({
      key: "q0",
      kind: "single-select",
      required: true,
      otherKey: "q0_other",
      otherTitle: "Other",
      otherDescription: "Optional free-form answer",
    });
    expect(fields[1]).toMatchObject({
      key: "q1",
      kind: "multi-select",
      options: [
        { const: "x", title: "x" },
        { const: "y", title: "y" },
      ],
    });
    expect(fields[2].kind).toBe("boolean");
    expect(fields[3].kind).toBe("text");
    expect(fields[4]).toMatchObject({
      key: "customNote",
      kind: "number",
      required: true,
    });
  });
});

describe("isElicitationComplete and buildElicitationContent", () => {
  it("validates required fields and accepts paired otherKey as alternative", () => {
    const schema = normalizeElicitationSchema({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Language",
          oneOf: [
            { const: "ts", title: "TypeScript" },
            { const: "go", title: "Go" },
          ],
        },
        q0_other: {
          type: "string",
          title: "Other",
        },
        q1: {
          type: "array",
          title: "Targets",
          items: {
            anyOf: [
              { const: "web", title: "Web" },
              { const: "cli", title: "CLI" },
            ],
          },
        },
        retries: {
          type: "integer",
          title: "Retries",
        },
        confirm: {
          type: "boolean",
          title: "Confirm",
        },
      },
      required: ["q0", "q1", "retries"],
    });

    const fields = buildElicitationFields(schema);
    const draft = createInitialDraft(fields);

    expect(isElicitationComplete(fields, draft)).toBe(false);

    draft.text.q0_other = "Rust";
    draft.multi.q1 = ["web", "cli"];
    draft.num.retries = "3";
    draft.bool.confirm = true;

    expect(isElicitationComplete(fields, draft)).toBe(true);
    expect(buildElicitationContent(fields, draft)).toEqual({
      q0_other: "Rust",
      q1: ["web", "cli"],
      retries: 3,
      confirm: true,
    });

    draft.num.retries = "not-a-number";
    expect(isElicitationComplete(fields, draft)).toBe(false);
  });

  it("omits empty optional values from built content", () => {
    const schema = normalizeElicitationSchema({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Pick one",
          oneOf: [{ const: "a", title: "A" }],
        },
        q0_other: { type: "string", title: "Other" },
        note: { type: "string", title: "Note" },
      },
    });
    const fields = buildElicitationFields(schema);
    const draft = createInitialDraft(fields);
    draft.single.q0 = "a";
    draft.text.q0_other = "   ";
    draft.text.note = "";

    expect(isElicitationComplete(fields, draft)).toBe(true);
    expect(buildElicitationContent(fields, draft)).toEqual({ q0: "a" });
  });
});

describe("formatElicitationAnswer", () => {
  const makePrompt = (rawSchema: unknown): ElicitationPrompt => ({
    requestId: "req-1",
    sessionId: "sess-1",
    mode: "form",
    message: "Please answer",
    requestedSchema: normalizeElicitationSchema(rawSchema),
  });

  it("returns empty string for missing or empty content", () => {
    const prompt = makePrompt({
      type: "object",
      properties: { q0: { type: "string", title: "Pick" } },
    });
    expect(formatElicitationAnswer(prompt, undefined)).toBe("");
    expect(formatElicitationAnswer(prompt, {})).toBe("");
    expect(formatElicitationAnswer(prompt, { q0: "   " })).toBe("");
  });

  it("formats single-select option titles, raw fallbacks, and empty labels", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Choose database",
          oneOf: [
            { const: "pg", title: "PostgreSQL" },
            { const: "sqlite", title: "SQLite" },
          ],
        },
      },
    });
    expect(formatElicitationAnswer(prompt, { q0: "pg" })).toBe(
      "Choose database\nPostgreSQL",
    );
    expect(formatElicitationAnswer(prompt, { q0: "mysql" })).toBe(
      "Choose database\nmysql",
    );

    const unlabeled = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "",
          oneOf: [{ const: "pg", title: "PostgreSQL" }],
        },
      },
    });
    expect(formatElicitationAnswer(unlabeled, { q0: "pg" })).toBe("PostgreSQL");
  });

  it("formats single-select with Other custom text", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Language",
          oneOf: [
            { const: "ts", title: "TypeScript" },
            { const: "other", title: "Other" },
          ],
        },
        q0_other: {
          type: "string",
          title: "Other",
        },
      },
    });

    expect(formatElicitationAnswer(prompt, { q0_other: "Rust" })).toBe(
      "Language\nRust",
    );
    expect(
      formatElicitationAnswer(prompt, { q0: "other", q0_other: "Rust" }),
    ).toBe("Language\nRust");
  });

  it("formats multi-select option titles together with Other custom text", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "array",
          title: "Targets",
          items: {
            anyOf: [
              { const: "web", title: "Web" },
              { const: "cli", title: "CLI" },
              { const: "other", title: "Other" },
            ],
          },
        },
        q0_other: { type: "string", title: "Other" },
      },
    });

    expect(
      formatElicitationAnswer(prompt, {
        q0: ["web", "cli"],
        q0_other: "Mobile",
      }),
    ).toBe("Targets\nWeb, CLI, Mobile");

    expect(
      formatElicitationAnswer(prompt, {
        q0: ["web", "other"],
        q0_other: "Mobile",
      }),
    ).toBe("Targets\nWeb, Mobile");
  });

  it("formats boolean, number, text, and multi-question numbered answers", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Database",
          oneOf: [{ const: "pg", title: "PostgreSQL" }],
        },
        q1: { type: "boolean", title: "Enable cache" },
        q2: { type: "integer", title: "Retries" },
        q3: { type: "string", title: "Notes" },
      },
    });

    expect(
      formatElicitationAnswer(prompt, {
        q0: "pg",
        q1: true,
        q2: 3,
        q3: "  use pooling  ",
      }),
    ).toBe(
      [
        "1. Database — PostgreSQL",
        "2. Enable cache — Yes",
        "3. Retries — 3",
        "4. Notes — use pooling",
      ].join("\n"),
    );

    expect(formatElicitationAnswer(prompt, { q1: false })).toBe(
      "Enable cache\nNo",
    );
  });

  it("includes unknown non-empty content keys as fallback", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "Mode",
          oneOf: [{ const: "fast", title: "Fast" }],
        },
        q0_other: { type: "string", title: "Other" },
      },
    });

    expect(
      formatElicitationAnswer(prompt, {
        q0: "fast",
        extraNote: "Ship today",
      }),
    ).toBe("1. Mode — Fast\n2. extraNote — Ship today");
  });
});

describe("buildElicitationAnswers", () => {
  const makePrompt = (rawSchema: unknown): ElicitationPrompt => ({
    requestId: "req-1",
    sessionId: "sess-1",
    mode: "form",
    message: "Please answer",
    requestedSchema: normalizeElicitationSchema(rawSchema),
  });

  it("returns empty array for missing or blank content", () => {
    const prompt = makePrompt({
      type: "object",
      properties: { q0: { type: "string", title: "Pick" } },
    });
    expect(buildElicitationAnswers(prompt, undefined)).toEqual([]);
    expect(buildElicitationAnswers(prompt, {})).toEqual([]);
    expect(buildElicitationAnswers(prompt, { q0: "   " })).toEqual([]);
  });

  it("returns structured question/answer pairs in field order across field kinds and fallbacks", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q10: { type: "string", title: "Notes" },
        q0: {
          type: "string",
          title: "Database",
          oneOf: [
            { const: "pg", title: "PostgreSQL" },
            { const: "other", title: "Other" },
          ],
        },
        q0_other: { type: "string", title: "Other" },
        q1: {
          type: "array",
          title: "Targets",
          items: {
            anyOf: [
              { const: "web", title: "Web" },
              { const: "cli", title: "CLI" },
              { const: "other", title: "Other" },
            ],
          },
        },
        q1_other: { type: "string", title: "Other" },
        q2: { type: "boolean", title: "Enable cache" },
        q3: { type: "integer", title: "Retries" },
      },
    });

    expect(
      buildElicitationAnswers(prompt, {
        q10: "  use pooling  ",
        q0: "pg",
        q0_other: "read replica",
        q1: ["web", "other"],
        q1_other: "Mobile",
        q2: false,
        q3: 3,
        extraFlag: true,
      }),
    ).toEqual([
      { question: "Database", answer: "PostgreSQL (read replica)" },
      { question: "Targets", answer: "Web, Mobile" },
      { question: "Enable cache", answer: "No" },
      { question: "Retries", answer: "3" },
      { question: "Notes", answer: "use pooling" },
      { question: "extraFlag", answer: "Yes" },
    ]);
  });

  it("handles Other-only single-select and empty titles", () => {
    const prompt = makePrompt({
      type: "object",
      properties: {
        q0: {
          type: "string",
          title: "",
          oneOf: [
            { const: "ts", title: "TypeScript" },
            { const: "other", title: "Other" },
          ],
        },
        q0_other: { type: "string", title: "Other" },
      },
    });

    expect(
      buildElicitationAnswers(prompt, { q0: "other", q0_other: "Rust" }),
    ).toEqual([{ question: "", answer: "Rust" }]);
  });
});

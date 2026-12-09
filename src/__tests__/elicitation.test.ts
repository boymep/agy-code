import { describe, expect, it } from "vitest";
import {
  buildElicitationContent,
  buildElicitationFields,
  createInitialDraft,
  isElicitationComplete,
  normalizeElicitationSchema,
} from "../elicitation";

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

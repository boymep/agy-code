import type {
  ElicitationAnswer,
  ElicitationEnumOption,
  ElicitationMultiSelectItems,
  ElicitationPrompt,
  ElicitationProperty,
  ElicitationSchema,
} from "./types";

export type ElicitationFieldKind =
  | "single-select"
  | "multi-select"
  | "text"
  | "boolean"
  | "number";

export interface ElicitationField {
  key: string;
  kind: ElicitationFieldKind;
  title: string;
  description?: string;
  required: boolean;
  options: ElicitationEnumOption[];
  otherKey?: string;
  otherTitle?: string;
  otherDescription?: string;
}

export interface ElicitationDraft {
  single: Record<string, string>;
  multi: Record<string, string[]>;
  text: Record<string, string>;
  bool: Record<string, boolean>;
  num: Record<string, string>;
}

const QUESTION_KEY_RE = /^q(\d+)$/;

function asString(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      items.push(entry);
    }
  }
  return items;
}

function normalizeEnumOptions(raw: unknown): ElicitationEnumOption[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const options: ElicitationEnumOption[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const constValue = asString(obj.const);
    if (constValue === undefined) {
      continue;
    }
    const title = asString(obj.title);
    options.push({
      const: constValue,
      title: title ?? constValue,
    });
  }
  if (options.length === 0) {
    return undefined;
  }
  return options;
}

function normalizeMultiSelectItems(
  raw: unknown,
): ElicitationMultiSelectItems | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const anyOf = normalizeEnumOptions(obj.anyOf);
  const enumValues = asStringArray(obj.enum);
  if (!anyOf && (!enumValues || enumValues.length === 0)) {
    return undefined;
  }
  const result: ElicitationMultiSelectItems = {};
  if (anyOf) {
    result.anyOf = anyOf;
  }
  if (enumValues && enumValues.length > 0) {
    result.enum = enumValues;
  }
  return result;
}

export function normalizeElicitationSchema(raw: unknown): ElicitationSchema {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "object", properties: {} };
  }
  const obj = raw as Record<string, unknown>;
  const properties: Record<string, ElicitationProperty> = {};
  const rawProps = obj.properties;
  if (rawProps && typeof rawProps === "object" && !Array.isArray(rawProps)) {
    for (const [key, entry] of Object.entries(rawProps)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const prop: ElicitationProperty = {
        type: asString(rec.type) ?? "string",
      };
      const title = asString(rec.title);
      if (title !== undefined) {
        prop.title = title;
      }
      const description = asString(rec.description);
      if (description !== undefined) {
        prop.description = description;
      }
      const oneOf = normalizeEnumOptions(rec.oneOf);
      if (oneOf) {
        prop.oneOf = oneOf;
      }
      const enumValues = asStringArray(rec.enum);
      if (enumValues && enumValues.length > 0) {
        prop.enum = enumValues;
      }
      const items = normalizeMultiSelectItems(rec.items);
      if (items) {
        prop.items = items;
      }
      properties[key] = prop;
    }
  }
  const required = asStringArray(obj.required);
  const schema: ElicitationSchema = {
    type: asString(obj.type) ?? "object",
    properties,
  };
  if (required && required.length > 0) {
    schema.required = required;
  }
  return schema;
}

function optionsFromProperty(prop: ElicitationProperty): ElicitationEnumOption[] {
  if (prop.oneOf && prop.oneOf.length > 0) {
    return prop.oneOf;
  }
  if (prop.enum && prop.enum.length > 0) {
    return prop.enum.map((value) => ({ const: value, title: value }));
  }
  if (prop.items?.anyOf && prop.items.anyOf.length > 0) {
    return prop.items.anyOf;
  }
  if (prop.items?.enum && prop.items.enum.length > 0) {
    return prop.items.enum.map((value) => ({ const: value, title: value }));
  }
  return [];
}

function classifyField(prop: ElicitationProperty): ElicitationFieldKind {
  if (prop.type === "array") {
    const hasItems =
      Boolean(prop.items?.anyOf?.length) || Boolean(prop.items?.enum?.length);
    if (hasItems) {
      return "multi-select";
    }
  }
  if (
    (prop.oneOf && prop.oneOf.length > 0) ||
    (prop.enum && prop.enum.length > 0)
  ) {
    return "single-select";
  }
  if (prop.type === "boolean") {
    return "boolean";
  }
  if (prop.type === "number" || prop.type === "integer") {
    return "number";
  }
  return "text";
}

function isPlainTextProperty(prop: ElicitationProperty): boolean {
  return (
    prop.type === "string" &&
    !prop.oneOf?.length &&
    !prop.enum?.length &&
    !prop.items
  );
}

function questionIndex(key: string): number | undefined {
  const match = QUESTION_KEY_RE.exec(key);
  if (!match) {
    return undefined;
  }
  return Number(match[1]);
}

function sortPropertyKeys(keys: string[]): string[] {
  return [...keys].sort((a, b) => {
    const idxA = questionIndex(a);
    const idxB = questionIndex(b);
    if (idxA !== undefined && idxB !== undefined) {
      return idxA - idxB;
    }
    if (idxA !== undefined) {
      return -1;
    }
    if (idxB !== undefined) {
      return 1;
    }
    return 0;
  });
}

export function buildElicitationFields(
  schema: ElicitationSchema,
): ElicitationField[] {
  const requiredSet = new Set(schema.required ?? []);
  const pairedOtherKeys = new Set<string>();
  const allKeys = Object.keys(schema.properties);

  for (const key of allKeys) {
    if (questionIndex(key) === undefined) {
      continue;
    }
    const candidateOtherKey = `${key}_other`;
    const otherProp = schema.properties[candidateOtherKey];
    const mainProp = schema.properties[key];
    if (!otherProp || !mainProp) {
      continue;
    }
    const mainKind = classifyField(mainProp);
    const isChoice = mainKind === "single-select" || mainKind === "multi-select";
    if (isChoice && isPlainTextProperty(otherProp)) {
      pairedOtherKeys.add(candidateOtherKey);
    }
  }

  const orderedKeys = sortPropertyKeys(
    allKeys.filter((key) => !pairedOtherKeys.has(key)),
  );

  const fields: ElicitationField[] = [];
  for (const key of orderedKeys) {
    const prop = schema.properties[key];
    const kind = classifyField(prop);
    const field: ElicitationField = {
      key,
      kind,
      title: prop.title ?? key,
      description: prop.description,
      required: requiredSet.has(key),
      options: optionsFromProperty(prop),
    };
    const otherKey = `${key}_other`;
    if (pairedOtherKeys.has(otherKey)) {
      const otherProp = schema.properties[otherKey];
      field.otherKey = otherKey;
      field.otherTitle = otherProp.title ?? "Other";
      field.otherDescription = otherProp.description;
    }
    fields.push(field);
  }
  return fields;
}

export function createInitialDraft(
  fields: ElicitationField[],
): ElicitationDraft {
  const draft: ElicitationDraft = {
    single: {},
    multi: {},
    text: {},
    bool: {},
    num: {},
  };
  for (const field of fields) {
    if (field.kind === "single-select") {
      draft.single[field.key] = "";
    } else if (field.kind === "multi-select") {
      draft.multi[field.key] = [];
    } else if (field.kind === "boolean") {
      draft.bool[field.key] = false;
    } else if (field.kind === "number") {
      draft.num[field.key] = "";
    } else {
      draft.text[field.key] = "";
    }
    if (field.otherKey) {
      draft.text[field.otherKey] = "";
    }
  }
  return draft;
}

function hasOtherText(field: ElicitationField, draft: ElicitationDraft): boolean {
  if (!field.otherKey) {
    return false;
  }
  return (draft.text[field.otherKey] ?? "").trim().length > 0;
}

export function isElicitationComplete(
  fields: ElicitationField[],
  draft: ElicitationDraft,
): boolean {
  for (const field of fields) {
    if (!field.required) {
      continue;
    }
    if (hasOtherText(field, draft)) {
      continue;
    }
    if (field.kind === "single-select") {
      if (!draft.single[field.key]) {
        return false;
      }
    } else if (field.kind === "multi-select") {
      const selected = draft.multi[field.key];
      if (!selected || selected.length === 0) {
        return false;
      }
    } else if (field.kind === "text") {
      if ((draft.text[field.key] ?? "").trim().length === 0) {
        return false;
      }
    } else if (field.kind === "number") {
      const raw = (draft.num[field.key] ?? "").trim();
      if (!raw || !Number.isFinite(Number(raw))) {
        return false;
      }
    }
  }
  return true;
}

export function buildElicitationContent(
  fields: ElicitationField[],
  draft: ElicitationDraft,
): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.kind === "single-select") {
      const val = draft.single[field.key];
      if (val) {
        content[field.key] = val;
      }
    } else if (field.kind === "multi-select") {
      const selected = draft.multi[field.key];
      if (selected && selected.length > 0) {
        content[field.key] = [...selected];
      }
    } else if (field.kind === "boolean") {
      content[field.key] = Boolean(draft.bool[field.key]);
    } else if (field.kind === "number") {
      const raw = (draft.num[field.key] ?? "").trim();
      if (raw && Number.isFinite(Number(raw))) {
        content[field.key] = Number(raw);
      }
    } else {
      const val = (draft.text[field.key] ?? "").trim();
      if (val) {
        content[field.key] = val;
      }
    }
    if (field.otherKey) {
      const otherVal = (draft.text[field.otherKey] ?? "").trim();
      if (otherVal) {
        content[field.otherKey] = otherVal;
      }
    }
  }
  return content;
}

function isOtherValue(raw: string, option?: ElicitationEnumOption): boolean {
  if (/^_*other_*$/i.test(raw)) {
    return true;
  }
  return Boolean(option && /^other$/i.test(option.title.trim()));
}

function formatFallbackValue(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        entry === undefined || entry === null ? "" : String(entry).trim(),
      )
      .filter(Boolean)
      .join(", ");
  }
  return String(value).trim();
}

export function buildElicitationAnswers(
  prompt: ElicitationPrompt,
  content: Record<string, unknown> | undefined,
): ElicitationAnswer[] {
  if (!content) {
    return [];
  }

  const fields = buildElicitationFields(prompt.requestedSchema);
  const consumed = new Set<string>();
  const entries: ElicitationAnswer[] = [];

  for (const field of fields) {
    consumed.add(field.key);
    if (field.otherKey) {
      consumed.add(field.otherKey);
    }

    let answer = "";
    if (field.kind === "single-select") {
      const raw = asString(content[field.key])?.trim();
      const other = field.otherKey
        ? asString(content[field.otherKey])?.trim()
        : undefined;
      const option = raw
        ? field.options.find((opt) => opt.const === raw)
        : undefined;
      if (other) {
        if (!raw || isOtherValue(raw, option) || raw === other || !option) {
          answer = other;
        } else {
          answer = `${option.title} (${other})`;
        }
      } else if (raw) {
        answer = option?.title ?? raw;
      }
    } else if (field.kind === "multi-select") {
      const selected = asStringArray(content[field.key]) ?? [];
      const other = field.otherKey
        ? asString(content[field.otherKey])?.trim()
        : undefined;
      const optionMap = new Map(field.options.map((opt) => [opt.const, opt]));
      const labels: string[] = [];
      for (const val of selected) {
        const trimmed = val.trim();
        if (!trimmed) {
          continue;
        }
        const opt = optionMap.get(trimmed);
        if (other && isOtherValue(trimmed, opt)) {
          continue;
        }
        const text = opt?.title ?? trimmed;
        if (!labels.includes(text)) {
          labels.push(text);
        }
      }
      if (other && !labels.includes(other)) {
        labels.push(other);
      }
      answer = labels.join(", ");
    } else if (field.kind === "boolean") {
      const val = content[field.key];
      if (typeof val === "boolean") {
        answer = val ? "Yes" : "No";
      }
    } else if (field.kind === "number") {
      const val = content[field.key];
      if (typeof val === "number" && Number.isFinite(val)) {
        answer = String(val);
      } else if (typeof val === "string") {
        answer = val.trim();
      }
    } else {
      const val = content[field.key];
      if (val !== undefined && val !== null) {
        answer = String(val).trim();
      }
    }

    if (answer) {
      entries.push({ question: field.title.trim(), answer });
    }
  }

  for (const [key, val] of Object.entries(content)) {
    if (consumed.has(key)) {
      continue;
    }
    const answer = formatFallbackValue(val);
    if (answer) {
      entries.push({ question: key.trim(), answer });
    }
  }

  return entries;
}

export function formatElicitationAnswer(
  prompt: ElicitationPrompt,
  content: Record<string, unknown> | undefined,
): string {
  const entries = buildElicitationAnswers(prompt, content);
  if (entries.length === 0) {
    return "";
  }
  if (entries.length === 1) {
    const { question, answer } = entries[0];
    return question ? `${question}\n${answer}` : answer;
  }
  return entries
    .map(
      ({ question, answer }, idx) =>
        `${idx + 1}. ${question ? `${question} — ` : ""}${answer}`,
    )
    .join("\n");
}

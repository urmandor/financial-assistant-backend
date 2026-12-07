import type { Schema } from "@google/genai";
import type { ChatFunctionCall } from "./chatTypes";

export type ChatToolset = Array<{ functionDeclarations: Array<{ name: string; parameters?: Schema }> }>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function matchesSchema(value: unknown, schema: Schema): boolean {
  if (value === null) return schema.nullable === true;
  if (schema.enum && !schema.enum.some((item) => item === value)) return false;
  switch (schema.type) {
    case "OBJECT": {
      if (!isObject(value)) return false;
      const properties = schema.properties ?? {};
      return (schema.required ?? []).every((key) => Object.hasOwn(value, key)) &&
        Object.entries(value).every(([key, item]) =>
          Object.hasOwn(properties, key) && matchesSchema(item, properties[key])
        );
    }
    case "ARRAY":
      return Array.isArray(value) && value.every((item) => schema.items && matchesSchema(item, schema.items));
    case "STRING":
      return typeof value === "string";
    case "BOOLEAN":
      return typeof value === "boolean";
    case "NUMBER":
      return typeof value === "number" && Number.isFinite(value);
    case "INTEGER":
      return typeof value === "number" && Number.isSafeInteger(value);
    default:
      return false;
  }
}

export function validateChatToolCalls(calls: ChatFunctionCall[], tools: ChatToolset, step: number) {
  const allowed = new Map(tools.flatMap(({ functionDeclarations }) =>
    functionDeclarations.map((declaration) => [declaration.name, declaration] as const)
  ));
  const valid: Array<ChatFunctionCall & { callId: string }> = [];
  const rejected: Array<{ callId: string; name: string; status: "rejected"; reason: string }> = [];
  for (const [index, call] of calls.entries()) {
    const callId = `${step}:${index + 1}`;
    const declaration = allowed.get(call?.name);
    const args = call?.args === undefined ? {} : call.args;
    if (!declaration || !matchesSchema(args, declaration.parameters ?? { type: "OBJECT" } as Schema)) {
      rejected.push({
        callId,
        name: declaration?.name ?? "unavailable_tool",
        status: "rejected",
        reason: declaration ? "invalid_arguments" : "tool_not_allowed",
      });
      continue;
    }
    valid.push({ ...call, callId });
  }
  return { valid, rejected };
}

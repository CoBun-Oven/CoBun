import { randomUUID } from "crypto";
import { z } from "zod";
import type { CoBunToolCall } from "@cobun-oven/model-providers";

export interface ToolPromptDefinition {
  name: string;
  description: string;
  inputSchema?: z.ZodTypeAny;
  inputJsonSchema?: Record<string, unknown>;
}

interface PromptFieldDescription {
  typeName: string;
  isOptional: boolean;
  values?: string;
  description?: string;
}

export function generateXMLToolsPrompt(tools: ToolPromptDefinition[]): string {
  const lines = [
    "",
    "",
    "### Tool Use Instructions",
    "You can execute tasks by calling tools. To call a tool, wrap it in a <tool_call> XML block with the correct parameter tags.",
    "Format:",
    '<tool_call name="tool_name">',
    "  <param_name>value</param_name>",
    "</tool_call>",
    "",
    "Crucial XML Rules:",
    "1. DO NOT escape special characters (like <, >, &) inside parameter tags (e.g. inside <content> or <newText>). Write them raw. The parser handles raw content.",
    "2. Ensure parameter tag names match the parameter names exactly (case-sensitive).",
    "3. You can execute multiple tool calls in a single turn.",
    "",
    "Available Tools:",
    "",
  ];

  for (const tool of tools) {
    lines.push(`- **${tool.name}**: ${tool.description}`, "  Parameters:");
    if (tool.inputSchema instanceof z.ZodObject) {
      for (const [key, property] of Object.entries(
        tool.inputSchema.shape,
      ) as Array<[string, z.ZodTypeAny]>) {
        const field = describeZodPromptField(property);
        const values = field.values ? `, values: ${field.values}` : "";
        const description = field.description
          ? ` - ${field.description.replace(/\s+/g, " ").trim()}`
          : "";
        lines.push(
          `    - \`${key}\`: (type: ${field.typeName}${
            field.isOptional ? ", optional" : ""
          }${values})${description}`,
        );
      }
    } else if (tool.inputJsonSchema) {
      const properties = tool.inputJsonSchema.properties;
      const required = new Set(
        Array.isArray(tool.inputJsonSchema.required)
          ? tool.inputJsonSchema.required.filter(
            (value): value is string => typeof value === "string",
          )
          : [],
      );
      if (properties && typeof properties === "object") {
        for (const [key, value] of Object.entries(properties)) {
          const property = value && typeof value === "object"
            ? (value as Record<string, unknown>)
            : {};
          const typeName = typeof property.type === "string" ? property.type : "unknown";
          const description = typeof property.description === "string"
            ? ` - ${property.description.replace(/\s+/g, " ").trim()}`
            : "";
          lines.push(
            `    - \`${key}\`: (type: ${typeName}${
              required.has(key) ? "" : ", optional"
            })${description}`,
          );
        }
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function generateNativeToolsPrompt(
  tools: Array<Pick<ToolPromptDefinition, "name" | "description">>,
  includeNames = true,
): string {
  const names = includeNames ? tools.map(tool => tool.name).sort().join(", ") : "";
  return [
    "### Native Tool Use",
    "Use the provided native function tools when an operation requires workspace access.",
    "Validate every argument against the supplied schema, use exact tool names, and wait for tool results before claiming success.",
    "Batch independent reads of existing inputs only. Reuse successful results until there is evidence of a change. On a file conflict, reread the affected file and merge with its latest contents.",
    ...(tools.some(tool => ["write_file", "edit_file", "apply_patch"].includes(tool.name))
      ? [
        "Before editing, check proposed changes against project preferences for the files just read. Current user instructions take precedence.",
      ]
      : []),
    "Respect explicit step boundaries. When asked to pause, wait for confirmation or make only one call, stop at that boundary even if later steps are already known.",
    "Do not print XML <tool_call> blocks or imitate tool calls in normal response text.",
    ...(includeNames || !tools.length ? [`Available tools: ${names || "none"}.`] : []),
  ].join("\n");
}

/** Inspect the accepted input without depending on private Zod internals. */
export function unwrapToolInputSchema(schema: z.ZodType): z.ZodType {
  let current = schema;
  while (true) {
    if (
      current instanceof z.ZodOptional
      || current instanceof z.ZodNullable
      || current instanceof z.ZodDefault
      || current instanceof z.ZodPrefault
    ) {
      const inner = current.unwrap();
      if (!(inner instanceof z.ZodType)) return current;
      current = inner;
    } else if (current instanceof z.ZodPipe) {
      const inner = current.in;
      if (!(inner instanceof z.ZodType)) return current;
      current = inner;
    } else {
      return current;
    }
  }
}

function describeZodPromptField(schema: z.ZodTypeAny): PromptFieldDescription {
  const current = unwrapToolInputSchema(schema);
  return {
    typeName: current.type,
    isOptional: schema.isOptional(),
    values: current instanceof z.ZodEnum ? current.options.join(", ") : undefined,
    description: schema.description ?? current.description,
  };
}

export function parseXMLToolCalls(text: string): CoBunToolCall[] {
  const toolCalls: CoBunToolCall[] = [];
  const toolCallPattern = /<tool_call\s+name="([^"]+)"\s*>([\s\S]*?)<\/tool_call>/g;
  let toolCallMatch: RegExpExecArray | null;

  while ((toolCallMatch = toolCallPattern.exec(text)) !== null) {
    const argumentsRecord: Record<string, unknown> = {};
    const parameterPattern = /<([a-zA-Z0-9_]+)\s*>([\s\S]*?)<\/\1\s*>/g;
    let parameterMatch: RegExpExecArray | null;

    while (
      (parameterMatch = parameterPattern.exec(toolCallMatch[2])) !== null
    ) {
      argumentsRecord[parameterMatch[1]] = parseToolArgument(
        trimOneBoundaryNewline(parameterMatch[2]),
      );
    }

    toolCalls.push({
      id: `xml_call_${randomUUID()}`,
      name: toolCallMatch[1],
      arguments: JSON.stringify(argumentsRecord),
    });
  }
  return toolCalls;
}

/**
 * Recover tool calls that local/weak models emit as plain response text
 * instead of native function calls: Hermes/Qwen-style bare `<tool_call>`
 * tags wrapping JSON, and fenced ```json blocks shaped like a tool call.
 *
 * Loose text formats are prone to false positives (e.g. a JSON example in an
 * explanation), so a candidate is only accepted when `isKnownTool` confirms
 * the parsed name is a registered tool.
 */
export function parseTextToolCalls(
  text: string,
  isKnownTool: (name: string) => boolean,
): CoBunToolCall[] {
  const toolCalls: CoBunToolCall[] = [];
  const candidates: string[] = [];

  const bareTagPattern = /<tool_call\s*>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let match: RegExpExecArray | null;
  while ((match = bareTagPattern.exec(text)) !== null) {
    candidates.push(match[1]);
  }

  const fencePattern = /```(?:json|tool_call|tool_code)?\s*\n([\s\S]*?)```/g;
  while ((match = fencePattern.exec(text)) !== null) {
    candidates.push(match[1].trim());
  }

  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      const normalized = normalizeTextToolCall(entry);
      if (normalized && isKnownTool(normalized.name)) {
        toolCalls.push({
          id: `text_call_${randomUUID()}`,
          name: normalized.name,
          arguments: normalized.arguments,
        });
      }
    }
  }
  return toolCalls;
}

function normalizeTextToolCall(
  entry: unknown,
): { name: string; arguments: string } | null {
  if (entry === null || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const name = record.name ?? record.tool ?? record.tool_name;
  if (typeof name !== "string" || !name) return null;
  const rawArguments = record.arguments ?? record.parameters ?? record.input ?? {};
  if (typeof rawArguments === "string") {
    return { name, arguments: rawArguments };
  }
  if (rawArguments !== null && typeof rawArguments === "object") {
    return { name, arguments: JSON.stringify(rawArguments) };
  }
  return null;
}

function trimOneBoundaryNewline(value: string): string {
  return value.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

function parseToolArgument(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d+\.\d+$/.test(value)) return Number.parseFloat(value);
  if (
    (value.startsWith("[") && value.endsWith("]"))
    || (value.startsWith("{") && value.endsWith("}"))
  ) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      // Preserve malformed JSON-like input as text for downstream validation.
    }
  }
  return value;
}

/** Collect corrected tool inputs using public Zod 4 input types. */
export async function promptToolInput(
  schema: z.ZodType,
  currentArgsStr: string,
  interaction: {
    askSelect: (
      message: string,
      options: Array<{ value: string; label: string }>,
    ) => Promise<string | null>;
    askText: (message: string, initialValue?: string) => Promise<string | null>;
  },
): Promise<string | null> {
  try {
    if (!(schema instanceof z.ZodObject)) {
      return null;
    }

    const currentArgs = JSON.parse(currentArgsStr) as unknown;
    if (
      !currentArgs
      || typeof currentArgs !== "object"
      || Array.isArray(currentArgs)
    )
      return null;
    const shape = schema.shape;
    const updatedArgs: Record<string, unknown> = {};

    for (const [key, fieldSchema] of Object.entries(shape)) {
      const val = (currentArgs as Record<string, unknown>)[key];
      const valStr = val !== undefined
        ? typeof val === "object"
          ? JSON.stringify(val)
          : String(val)
        : "";
      const typedFieldSchema = fieldSchema as z.ZodTypeAny;
      const description = typedFieldSchema.description || `Parameter "${key}"`;

      let result: unknown = null;
      const unwrapped = unwrapToolInputSchema(typedFieldSchema);

      if (unwrapped instanceof z.ZodBoolean) {
        const choice = await interaction.askSelect(
          `${description} (boolean):`,
          [
            { value: "true", label: "true" },
            { value: "false", label: "false" },
          ],
        );
        if (choice === null) return null;
        result = choice === "true";
      } else if (unwrapped instanceof z.ZodEnum) {
        const options = unwrapped.options.map((value) => ({
          value: String(value),
          label: String(value),
        }));
        const choice = await interaction.askSelect(
          `${description} (select):`,
          options,
        );
        if (choice === null) return null;
        result = unwrapped.options.find((value) => String(value) === choice);
      } else {
        const input = await interaction.askText(
          `${description} (${key}):`,
          valStr,
        );
        if (input === null) return null;

        if (unwrapped instanceof z.ZodNumber) {
          const num = Number(input);
          result = isNaN(num) ? input : num;
        } else if (
          unwrapped instanceof z.ZodArray
          || unwrapped instanceof z.ZodObject
        ) {
          try {
            result = JSON.parse(input);
          } catch {
            result = input;
          }
        } else {
          result = input;
        }
      }

      if (result !== undefined && result !== "") {
        updatedArgs[key] = result;
      }
    }

    return JSON.stringify(updatedArgs);
  } catch {
    return null;
  }
}

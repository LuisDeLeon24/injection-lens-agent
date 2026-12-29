import { readFileSync } from "node:fs";
import path from "node:path";

type Schema = {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  minItems?: number;
  $ref?: string;
  allOf?: Schema[];
  if?: Schema;
  then?: Schema;
};

const schemaDir = path.join(process.cwd(), "spec", "v1");

function loadSchema(name: string): Schema {
  return JSON.parse(readFileSync(path.join(schemaDir, name), "utf8")) as Schema;
}

function resolve(schema: Schema): Schema {
  if (!schema.$ref) {
    return schema;
  }
  return loadSchema(schema.$ref);
}

function typeOf(value: unknown): string {
  if (Array.isArray(value)) {
    return "array";
  }
  if (value === null) {
    return "null";
  }
  return typeof value;
}

export function validateAgainstSchema(value: unknown, schema: Schema, pathLabel = "$"): string[] {
  const resolved = resolve(schema);
  const errors: string[] = [];

  if (resolved.const !== undefined && value !== resolved.const) {
    errors.push(`${pathLabel} must equal ${JSON.stringify(resolved.const)}`);
  }
  if (resolved.enum && !resolved.enum.includes(value)) {
    errors.push(`${pathLabel} must be one of ${resolved.enum.join(", ")}`);
  }
  if (resolved.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      errors.push(`${pathLabel} must be integer`);
      return errors;
    }
  } else if (resolved.type && typeOf(value) !== resolved.type) {
    errors.push(`${pathLabel} must be ${resolved.type}`);
    return errors;
  }
  if (typeof value === "string") {
    if (resolved.minLength !== undefined && value.length < resolved.minLength) {
      errors.push(`${pathLabel} is shorter than ${resolved.minLength}`);
    }
    if (resolved.pattern && !new RegExp(resolved.pattern).test(value)) {
      errors.push(`${pathLabel} does not match ${resolved.pattern}`);
    }
  }
  if (typeof value === "number") {
    if (resolved.minimum !== undefined && value < resolved.minimum) {
      errors.push(`${pathLabel} is below ${resolved.minimum}`);
    }
    if (resolved.maximum !== undefined && value > resolved.maximum) {
      errors.push(`${pathLabel} is above ${resolved.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (resolved.minItems !== undefined && value.length < resolved.minItems) {
      errors.push(`${pathLabel} has fewer than ${resolved.minItems} items`);
    }
    if (resolved.items) {
      value.forEach((item, index) => {
        errors.push(...validateAgainstSchema(item, resolved.items as Schema, `${pathLabel}[${index}]`));
      });
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of resolved.required ?? []) {
      if (!(key in record)) {
        errors.push(`${pathLabel}.${key} is required`);
      }
    }
    for (const [key, child] of Object.entries(resolved.properties ?? {})) {
      if (key in record && record[key] !== undefined) {
        errors.push(...validateAgainstSchema(record[key], child, `${pathLabel}.${key}`));
      }
    }
    if (resolved.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (record[key] === undefined) {
          continue;
        }
        if (!resolved.properties || !(key in resolved.properties)) {
          errors.push(`${pathLabel}.${key} is not allowed`);
        }
      }
    }
  }
  for (const child of resolved.allOf ?? []) {
    errors.push(...validateAgainstSchema(value, child, pathLabel));
  }
  if (resolved.if && resolved.then) {
    const matched = validateAgainstSchema(value, resolved.if, pathLabel).length === 0;
    if (matched) {
      errors.push(...validateAgainstSchema(value, resolved.then, pathLabel));
    }
  }
  return errors;
}

export function validateSpec(name: "policy" | "verdict" | "provenance" | "receipt", value: unknown): string[] {
  return validateAgainstSchema(value, loadSchema(`${name}.schema.json`));
}

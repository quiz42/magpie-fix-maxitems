// fix-maxitems.middleware.js — repair non-numeric JSON-Schema numeric constraints
// (maxItems etc.) emitted by some agents (notably Antigravity CLI via ACP),
// which Google rejects with "400 value at properties.<x>.maxItems must be a number".
//
// Design (v2, after review by agent 1545134f):
//   * Surgery is confined to tool declarations (input_schema / parameters /
//     parametersJsonSchema / function_declarations) and, inside them, to positions
//     that are JSON Schemas by construction (properties values, items, anyOf/…).
//   * Business data — messages, tool results, examples, defaults, enums, consts —
//     is never touched, because we never recurse into those keys.
//   * Invalid numeric keywords are DROPPED (an unenforceable constraint is noise),
//     and every removal is logged with its precise path via console.log.
//   * The request is rewritten so the call succeeds — a read-only validator cannot
//     block anything anyway: magpie ignores hooks that throw.

// keywords that must be non-negative INTEGERS per JSON Schema
const INTEGER_KEYWORDS = new Set([
  "maxItems", "minItems", "maxLength", "minLength",
  "maxProperties", "minProperties", "maxContains", "minContains",
]);
// keywords that must be numbers (fractions are legitimate here)
const NUMBER_KEYWORDS = new Set([
  "maximum", "minimum", "exclusiveMaximum", "exclusiveMinimum", "multipleOf",
]);

function invalidNumeric(key, value) {
  if (INTEGER_KEYWORDS.has(key)) {
    return typeof value !== "number" || !Number.isInteger(value) || value < 0;
  }
  if (NUMBER_KEYWORDS.has(key)) {
    return typeof value !== "number";
  }
  return false;
}

// keys whose values are schemas (or arrays/maps of schemas) BY CONSTRUCTION
const SCHEMA_VALUE_KEYS = new Set([
  "items", "additionalItems", "contains", "additionalProperties",
  "propertyNames", "not", "if", "then", "else", "unevaluatedItems",
  "unevaluatedProperties",
]);
const SCHEMA_ARRAY_KEYS = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SCHEMA_MAP_KEYS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"]);

// keys that hold business/example data — explicitly never entered
// (examples, default, enum, const, description, title, messages, content, …)
// are simply absent from the sets above, so the walker never descends into them.

function fixSchema(schema, path, removals) {
  if (Array.isArray(schema)) {
    // arrays inside a schema are only legal at positions the caller passes explicitly;
    // treat every element as a schema (used for anyOf etc.)
    schema.forEach((s, i) => fixSchema(s, `${path}[${i}]`, removals));
    return;
  }
  if (!schema || typeof schema !== "object") return;

  for (const key of [...INTEGER_KEYWORDS, ...NUMBER_KEYWORDS]) {
    if (Object.hasOwn(schema, key) && invalidNumeric(key, schema[key])) {
      removals.push(`${path}.${key} (was ${JSON.stringify(schema[key])})`);
      delete schema[key];
    }
  }
  if (schema.properties && typeof schema.properties === "object") {
    for (const [name, sub] of Object.entries(schema.properties)) {
      fixSchema(sub, `${path}.properties.${name}`, removals);
    }
  }
  for (const key of SCHEMA_MAP_KEYS) {
    if (key === "properties") continue;
    const map = schema[key];
    if (map && typeof map === "object") {
      for (const [name, sub] of Object.entries(map)) {
        fixSchema(sub, `${path}.${key}.${name}`, removals);
      }
    }
  }
  for (const key of SCHEMA_VALUE_KEYS) {
    if (schema[key] && typeof schema[key] === "object") {
      fixSchema(schema[key], `${path}.${key}`, removals);
    }
  }
  for (const key of SCHEMA_ARRAY_KEYS) {
    if (Array.isArray(schema[key])) {
      schema[key].forEach((sub, i) => fixSchema(sub, `${path}.${key}[${i}]`, removals));
    }
  }
}

function fixDeclaration(declaration, path, removals) {
  if (!declaration || typeof declaration !== "object") return;
  for (const key of ["input_schema", "parameters", "parametersJsonSchema", "schema"]) {
    if (declaration[key] && typeof declaration[key] === "object") {
      fixSchema(declaration[key], `${path}.${key}`, removals);
    }
  }
}

function fixTools(tools, path, removals) {
  if (!Array.isArray(tools)) return;
  tools.forEach((tool, index) => {
    const p = `${path}[${index}]`;
    fixDeclaration(tool, p, removals);
    fixDeclaration(tool?.function, `${p}.function`, removals);
    for (const key of ["functionDeclarations", "function_declarations", "declarations"]) {
      if (Array.isArray(tool?.[key])) {
        tool[key].forEach((entry, i) => fixDeclaration(entry, `${p}.${key}[${i}]`, removals));
      }
    }
  });
}

export function onRequest(body, ctx) {
  if (!body || typeof body !== "object" || !Array.isArray(body.tools)) return;
  // work on a deep copy: never mutate the caller's object
  const copy = JSON.parse(JSON.stringify(body));
  const removals = [];
  fixTools(copy.tools, "tools", removals);
  if (removals.length === 0) return;
  console.log(
    `fix-maxitems: dropped ${removals.length} invalid numeric constraint(s) for ${ctx?.model ?? "unknown model"}: ${removals.join("; ")}`,
  );
  return copy;
}

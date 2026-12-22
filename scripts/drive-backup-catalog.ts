/** PostgreSQL custom-archive TOC verification for complete backup captures. */

export interface CatalogObject {
  schema?: string;
  table?: string;
  name?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface DumpCatalogInventory {
  tables: CatalogObject[];
  schemas?: string[];
  /** Optional same-snapshot schema metadata, including extension ownership. */
  schemaObjects?: CatalogObject[];
  functions?: CatalogObject[];
  triggers?: CatalogObject[];
  policies?: CatalogObject[];
  /** Extensions are optional for callers using the smaller legacy fixture shape. */
  extensions?: CatalogObject[];
}

interface DumpIdentifier {
  value: string;
  rest: string;
}

interface ExpectedDumpObject {
  type: string;
  schema: string;
  tag: string;
  table?: string;
  label: string;
  /** PostgreSQL catalog OID captured in the same exported snapshot. */
  oid?: string;
  /** False means pg_dump may intentionally omit this entry. */
  required: boolean;
}

function objectKey(schema: string, name: string): string {
  return `${schema}.${name}`;
}

function decodeDumpIdentifier(value: string): string {
  if (!value.startsWith('"')) return value;
  let decoded = '';
  let index = 1;
  while (index < value.length) {
    const char = value[index];
    if (char === '"') {
      if (value[index + 1] === '"') {
        decoded += '"';
        index += 2;
        continue;
      }
      // Function TOC tags can have a quoted name followed by arguments.
      return decoded + value.slice(index + 1);
    }
    decoded += char;
    index++;
  }
  return value;
}

/** Read identifiers without splitting quoted names or function arguments. */
function readDumpIdentifiers(input: string, expected: number): DumpIdentifier[] {
  const result: DumpIdentifier[] = [];
  let rest = input.trimStart();
  for (let count = 0; count < expected && rest.length > 0; count++) {
    let value = '';
    let index = 0;
    let depth = 0;
    let quote: '"' | "'" | null = null;
    while (index < rest.length) {
      const char = rest[index];
      if (quote) {
        value += char;
        if (char === quote) {
          if (rest[index + 1] === quote) {
            value += rest[index + 1];
            index += 2;
            continue;
          }
          quote = null;
        }
        index++;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        value += char;
        index++;
        continue;
      }
      if (char === '(') depth++;
      else if (char === ')') {
        if (depth === 0) return [];
        depth--;
      }
      if (/\s/.test(char) && depth === 0) break;
      value += char;
      index++;
    }
    if (quote || depth !== 0) return [];
    result.push({ value: decodeDumpIdentifier(value), rest: rest.slice(index).trimStart() });
    rest = rest.slice(index).trimStart();
  }
  return result.length === expected ? result : [];
}

/** pg_restore sanitizes newlines but deliberately does not quote TOC fields. */
function sanitizeToc(value: string): string {
  return value.replace(/[\r\n]/g, ' ');
}

function delimitersBalanced(input: string): boolean {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quote) {
      if (char === quote) {
        if (input[index + 1] === quote) index++;
        else quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth++;
    else if (char === ')') {
      if (depth === 0) return false;
      depth--;
    }
  }
  return quote === null && depth === 0;
}

function rawMatch(rest: string, expected: ExpectedDumpObject): boolean {
  const schema = sanitizeToc(expected.schema);
  const tag = sanitizeToc(expected.tag);
  const table = expected.table === undefined ? '' : sanitizeToc(expected.table);
  let prefix: string;
  if (expected.type === 'SCHEMA') prefix = `- ${schema}`;
  else if (expected.type === 'EXTENSION') prefix = `- ${tag}`;
  else if (expected.type === 'ROW SECURITY') prefix = `${schema} ${table}`;
  else if (expected.type === 'TRIGGER' || expected.type === 'POLICY') prefix = `${schema} ${table} ${tag}`;
  else prefix = `${schema} ${tag}`;
  // TOC fields are raw. Extension entries have no owner in pg_dump; other
  // supported entries retain the owner field and therefore a trailing space.
  return rest.startsWith(`${prefix} `) || (expected.type === 'EXTENSION' && rest === prefix);
}

function identifierCount(type: string): number {
  if (type === 'EXTENSION') return 2;
  return type === 'TRIGGER' || type === 'POLICY' ? 4 : 3;
}

function lexerMatch(identifiers: DumpIdentifier[], expected: ExpectedDumpObject): boolean {
  if (expected.type === 'SCHEMA') {
    return identifiers[0].value === '-' && identifiers[1].value === expected.schema;
  }
  if (expected.type === 'EXTENSION') {
    return identifiers[0].value === '-' && identifiers[1].value === expected.tag;
  }
  if (expected.type === 'ROW SECURITY') {
    return identifiers[0].value === expected.schema && identifiers[1].value === expected.table;
  }
  if (expected.type === 'TRIGGER' || expected.type === 'POLICY') {
    return identifiers[0].value === expected.schema
      && identifiers[1].value === expected.table
      && identifiers[2].value === expected.tag;
  }
  return identifiers[0].value === expected.schema && identifiers[1].value === expected.tag;
}

function schemaMentioned(rest: string, inventory: DumpCatalogInventory): boolean {
  const schemas = new Set<string>();
  for (const value of inventory.schemas || []) schemas.add(String(value));
  for (const value of inventory.schemaObjects || []) {
    const schema = String(value.schema || value.schema_name || value.name || '');
    if (schema) schemas.add(schema);
  }
  for (const item of [
    ...inventory.tables,
    ...(inventory.functions || []),
    ...(inventory.triggers || []),
    ...(inventory.policies || []),
    ...(inventory.extensions || []),
  ]) {
    const schema = String(item.schema || item.schema_name || '');
    if (schema) schemas.add(schema);
  }
  for (const schema of schemas) {
    const raw = sanitizeToc(schema);
    const quoted = `"${raw.replaceAll('"', '""')}"`;
    if (rest.startsWith(`${raw} `) || rest.startsWith(`${quoted} `)) return true;
  }
  return false;
}

function requiredText(value: unknown, label: string): string {
  const text = value === undefined || value === null ? '' : String(value);
  if (!text) throw new Error(`${label} is missing a name; backup refused.`);
  return text;
}

function booleanValue(value: unknown): boolean | undefined {
  if (value === true || value === 't' || value === 'true') return true;
  if (value === false || value === 'f' || value === 'false') return false;
  return undefined;
}

function objectOid(value: CatalogObject): string | undefined {
  const oid = value.oid ?? value.object_oid ?? value.catalog_oid;
  return oid === undefined || oid === null || oid === '' ? undefined : String(oid);
}

function extensionMember(value: CatalogObject): boolean {
  const explicit = booleanValue(value.extension_member);
  if (explicit !== undefined) return explicit;
  return value.extension_oid !== undefined && value.extension_oid !== null
    || value.extension_name !== undefined && value.extension_name !== null;
}

function extensionConfig(value: CatalogObject): boolean {
  return booleanValue(value.extension_config) === true || booleanValue(value.extension_config_table) === true;
}

/** pg_dump uses FirstNormalObjectId - 1 (16383) for built-in extensions. */
function extensionDump(value: CatalogObject, inventory: DumpCatalogInventory): boolean {
  const explicit = booleanValue(value.extension_dump) ?? booleanValue(value.extension_dump_definition);
  if (explicit !== undefined) return explicit;
  const builtin = booleanValue(value.builtin) ?? booleanValue(value.is_builtin);
  if (builtin !== undefined) return !builtin;
  const name = String(value.extname || value.extension_name || (value.kind === undefined ? value.name : '') || '');
  const extension = (inventory.extensions || []).find(item => {
    const itemOid = objectOid(item);
    return (value.extension_oid !== undefined && value.extension_oid !== null && itemOid === String(value.extension_oid))
      || (name && String(item.name || item.extname || '') === name);
  });
  if (extension) return extensionDump(extension, { ...inventory, extensions: [] });
  if (value.extension_oid !== undefined && value.extension_oid !== null
    || value.extension_name !== undefined && value.extension_name !== null) {
    throw new Error(`Catalog object references an unknown extension; backup refused.`);
  }
  // A relation/routine OID is not an extension OID. Only the extension entry
  // itself may use its own OID for the built-in/user-added distinction.
  if (value.kind !== undefined) return false;
  const oid = objectOid(value);
  if (oid && /^\d+$/.test(oid)) return Number(oid) > 16383;
  return false;
}

/** Build the raw TOC signatures represented by the captured catalog. */
function expectedObjects(inventory: DumpCatalogInventory): ExpectedDumpObject[] {
  const expected: ExpectedDumpObject[] = [];
  const add = (
    type: string,
    schema: string,
    tag: string,
    label: string,
    options: { table?: string; oid?: string; required?: boolean } = {},
  ): void => {
    expected.push({ type, schema, tag, table: options.table, label, oid: options.oid, required: options.required !== false });
  };
  const schemaObjects: CatalogObject[] = inventory.schemaObjects && inventory.schemaObjects.length > 0
    ? inventory.schemaObjects
    : (inventory.schemas || []).map(name => ({ name } as CatalogObject));
  for (const value of schemaObjects) {
    const schema = requiredText(value.schema || value.schema_name || value.name, 'Catalog schema');
    const optional = schema === 'public' || extensionMember(value);
    // public is a default schema and its definition is commonly omitted.
    add('SCHEMA', schema, '-', `schema ${schema}`, { oid: objectOid(value), required: !optional });
  }
  const schemaHasData = (schema: string): boolean => {
    if (schema === 'information_schema' || schema.startsWith('pg_')) return false;
    const schemaObject = schemaObjects.find(value => String(value.schema || value.schema_name || value.name || '') === schema);
    // With legacy name-only inventory, ordinary schemas are the conservative
    // choice: require data rather than silently accepting a missing COPY block.
    return !schemaObject || !extensionMember(schemaObject);
  };
  for (const table of inventory.tables) {
    const schema = requiredText(table.schema || table.schema_name, `Catalog table ${objectKey(String(table.schema || table.schema_name || ''), String(table.table || table.table_name || table.name || ''))}`);
    const name = requiredText(table.table || table.table_name || table.name, `Catalog table in ${schema}`);
    const kind = String(table.kind || '');
    const label = objectKey(schema, name);
    const oid = objectOid(table);
    const extension = extensionMember(table);
    const config = extensionConfig(table);
    if (config && !extension) throw new Error(`Extension configuration metadata is inconsistent for ${label}; backup refused.`);
    const dumpExtension = extension && config ? extensionDump(table, inventory) : false;
    let definition: string;
    let data: string | undefined;
    let dataRequired = false;
    if (kind === 'r') {
      definition = 'TABLE';
      data = 'TABLE DATA';
      // Extension configuration tables are dumped separately even when the
      // extension itself is built in, if their schema contributes data.
      dataRequired = !extension || dumpExtension || (config && schemaHasData(schema));
    }
    else if (kind === 'p') { definition = 'TABLE'; data = 'TABLE DATA'; }
    else if (kind === 'v') { definition = 'VIEW'; }
    else if (kind === 'm') {
      definition = 'MATERIALIZED VIEW'; data = 'MATERIALIZED VIEW DATA';
      // An unpopulated materialized view has no refresh/data TOC entry.
      dataRequired = !extension && booleanValue(table.relispopulated ?? table.populated) !== false;
    } else if (kind === 'f') {
      definition = 'FOREIGN TABLE'; data = 'FOREIGN TABLE DATA';
      // Foreign data is not dumped without an explicit foreign-data option.
    } else if (kind === 'S') { definition = 'SEQUENCE'; data = 'SEQUENCE SET'; dataRequired = !extension; }
    else throw new Error(`Unsupported catalog relation kind ${kind || 'unknown'} for ${label}; backup refused.`);
    add(definition, schema, name, label, { oid, required: !extension });
    if (data) add(data, schema, name, label, { oid, required: dataRequired });
    // pg_dump emits ROW SECURITY only when RLS is enabled, not merely when
    // FORCE ROW LEVEL SECURITY is set on an otherwise non-RLS table.
    if (booleanValue(table.relrowsecurity) === true) {
      add('ROW SECURITY', schema, name, label, { table: name, oid, required: !extension });
    }
  }
  for (const fn of inventory.functions || []) {
    const schema = requiredText(fn.schema || fn.schema_name, 'Catalog function');
    const name = requiredText(fn.name, `Catalog function in ${schema}`);
    // pg_get_function_identity_arguments() includes names/modes and ordered-set
    // syntax; TOC routine tags use only the input proargtypes, formatted with
    // format_type(). The inventory captures that separate representation.
    const args = String(fn.toc_arguments ?? fn.arguments ?? '');
    const kind = String(fn.kind || 'f');
    const type = kind === 'p' ? 'PROCEDURE' : kind === 'a' ? 'AGGREGATE' : kind === 'f' || kind === 'w' ? 'FUNCTION' : '';
    if (!type) throw new Error(`Unsupported catalog routine kind ${kind || 'unknown'} for ${objectKey(schema, name)}; backup refused.`);
    const tag = `${name}(${kind === 'a' && !args ? '*' : args})`;
    const routineLabel = type === 'FUNCTION' ? 'function' : type === 'PROCEDURE' ? 'procedure' : 'aggregate';
    add(type, schema, tag, `${routineLabel} ${objectKey(schema, tag)}`, { oid: objectOid(fn), required: !extensionMember(fn) });
  }
  for (const trigger of inventory.triggers || []) {
    const schema = requiredText(trigger.schema || trigger.schema_name, 'Catalog trigger');
    const table = requiredText(trigger.table || trigger.table_name, `Catalog trigger in ${schema}`);
    const name = requiredText(trigger.name, `Catalog trigger on ${objectKey(schema, table)}`);
    const tableEntry = inventory.tables.find(item => {
      const itemSchema = String(item.schema || item.schema_name || '');
      const itemTable = String(item.table || item.table_name || item.name || '');
      return itemSchema === schema && itemTable === table;
    });
    const optional = extensionMember(trigger) || (tableEntry ? extensionMember(tableEntry) : false);
    add('TRIGGER', schema, name, `trigger ${objectKey(schema, table)}.${name}`, { table, oid: objectOid(trigger), required: !optional });
  }
  for (const policy of inventory.policies || []) {
    const schema = requiredText(policy.schema || policy.schema_name, 'Catalog policy');
    const table = requiredText(policy.table || policy.table_name, `Catalog policy in ${schema}`);
    const name = requiredText(policy.name, `Catalog policy on ${objectKey(schema, table)}`);
    const tableEntry = inventory.tables.find(item => {
      const itemSchema = String(item.schema || item.schema_name || '');
      const itemTable = String(item.table || item.table_name || item.name || '');
      return itemSchema === schema && itemTable === table;
    });
    const optional = extensionMember(policy) || (tableEntry ? extensionMember(tableEntry) || booleanValue(tableEntry.relrowsecurity) === false : false);
    add('POLICY', schema, name, `policy ${objectKey(schema, table)}.${name}`, { table, oid: objectOid(policy), required: !optional });
  }
  for (const extension of inventory.extensions || []) {
    const schema = requiredText(extension.schema || extension.schema_name, `Catalog extension ${String(extension.name || extension.extname || '')}`);
    const name = requiredText(extension.name || extension.extname, `Catalog extension in ${schema}`);
    add('EXTENSION', schema, name, `extension ${objectKey(schema, name)}`, { oid: objectOid(extension), required: extensionDump(extension, inventory) });
  }
  return expected;
}

function identityMatches(expected: ExpectedDumpObject, type: string, objectOidValue: string): boolean {
  if (!expected.oid) return true;
  // Sequence SET entries deliberately use nilCatalogId in pg_dump.
  if (type === 'SEQUENCE SET' && objectOidValue === '0') return true;
  return expected.oid === objectOidValue;
}

function chooseMatch(
  candidates: ExpectedDumpObject[],
  type: string,
  objectOidValue: string,
): ExpectedDumpObject | undefined {
  if (candidates.length === 0) return undefined;
  const identified = candidates.filter(item => identityMatches(item, type, objectOidValue));
  if (identified.length === 0) {
    throw new Error(`pg_restore TOC entry OID does not match the captured catalog for ${type}; backup refused.`);
  }
  if (identified.length > 1) throw new Error(`Ambiguous pg_restore TOC entry for ${type}; backup refused.`);
  return identified[0];
}

/** Check the custom archive against the catalog captured at the same snapshot. */
export function verifyDumpList(list: string, inventory: DumpCatalogInventory): void {
  const expected = expectedObjects(inventory);
  const seen = new Set<ExpectedDumpObject>();
  const tocType = 'TABLE DATA|TABLE|VIEW|MATERIALIZED VIEW DATA|MATERIALIZED VIEW|FOREIGN TABLE DATA|FOREIGN TABLE|SEQUENCE SET|SEQUENCE|FUNCTION|PROCEDURE|AGGREGATE|TRIGGER|POLICY|ROW SECURITY|SCHEMA|EXTENSION';
  // pg_restore prints: dumpId; catalogTableOid catalogObjectOid type ...
  const tocPattern = new RegExp(`^(\\d+);\\s+(\\d+)\\s+(\\d+)\\s+(${tocType})\\s+(.+)$`);
  const malformedPattern = new RegExp(`^\\d+;\\s+\\d+(?:\\s+\\d+)?\\s+(?:${tocType})(?:\\s|$)`);
  for (const line of list.split('\n')) {
    const text = line.trim();
    const match = tocPattern.exec(text);
    if (!match) {
      if (malformedPattern.test(text)) throw new Error(`Could not parse pg_restore TOC entry for ${text}; backup refused.`);
      continue;
    }
    const objectOidValue = match[3];
    const type = match[4];
    const rest = match[5];
    const raw = expected.filter(item => item.type === type && rawMatch(rest, item));
    let matched = chooseMatch(raw, type, objectOidValue);
    if (!matched && raw.length === 0) {
      const identifiers = readDumpIdentifiers(rest, identifierCount(type));
      if (identifiers.length) {
        const named = expected.filter(item => item.type === type && lexerMatch(identifiers, item));
        matched = chooseMatch(named, type, objectOidValue);
      } else if (!delimitersBalanced(rest) || schemaMentioned(rest, inventory)) {
        throw new Error(`Could not parse pg_restore TOC entry for ${type}; backup refused.`);
      }
    }
    // Optional entries cover objects pg_dump intentionally omits (notably
    // extension members). Required entries still have to be present.
    if (!matched) continue;
    if (seen.has(matched)) throw new Error(`Duplicate pg_restore TOC entry for ${matched.label}; backup refused.`);
    seen.add(matched);
  }
  const missing = new Set(expected.filter(item => item.required && !seen.has(item)).map(item => item.label));
  if (missing.size) {
    const examples = [...missing].slice(0, 20).join(', ');
    throw new Error(`pg_dump archive is missing ${missing.size} catalog object(s): ${examples}; backup refused.`);
  }
}

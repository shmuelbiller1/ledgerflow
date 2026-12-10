import { z } from '../lib/validation';
import { TransactionSchema } from '../schemas';
import { commandRegistry } from './commands/defaultRegistry';
import { COMMAND_INPUT_SCHEMA_NAMES } from './commands/openApiSchemas.generated';

import { BRAND_NAME } from '../config/brand';
/**
 * The public API described for tools (Z-01): an OpenAPI 3.1 document built from the code. The entry
 * shape is the same schema the server checks requests with (`TransactionSchema`, as JSON Schema), so
 * the two cannot drift. Command input schemas and names come directly from `commandRegistry`, avoiding
 * bundling browser-only static manifest modules on the server. Served at GET /api/v1/openapi.json.
 */
interface CachedOpenApiCommandMetadata {
  commandNameParam: Record<string, unknown>;
  commandRequest: Record<string, unknown>;
  commandInputSchemas: Record<string, unknown>;
  entrySchema: Record<string, unknown>;
}

let cachedMetadata: CachedOpenApiCommandMetadata | null = null;

function getOpenApiCommandMetadata(): CachedOpenApiCommandMetadata {
  if (cachedMetadata) return cachedMetadata;
  const generated = z.toJSONSchema(TransactionSchema, { io: 'input', unrepresentable: 'any' }) as { required?: string[] } & Record<string, unknown>;
  const entrySchema = { ...generated, required: (generated.required || []).filter(key => key !== 'uid') };
  const commands = commandRegistry.list();
  const names = commands.map(command => command.name);
  const commandNameParam = {
    name: 'name',
    in: 'path',
    required: true,
    description: 'A registered dotted command name.',
    schema: { type: 'string', enum: names },
  };
  const commandInputSchemaRefs = names.map(name => ({
    $ref: `#/components/schemas/${COMMAND_INPUT_SCHEMA_NAMES[name as keyof typeof COMMAND_INPUT_SCHEMA_NAMES]}`,
  }));
  const commandInputSchemas = Object.fromEntries(
    commands.map(command => [
      COMMAND_INPUT_SCHEMA_NAMES[command.name as keyof typeof COMMAND_INPUT_SCHEMA_NAMES],
      z.toJSONSchema(command.input, { io: 'input', unrepresentable: 'any' }),
    ]),
  );
  const commandRequest = {
    type: 'object',
    required: ['input'],
    properties: {
      workspaceId: { type: 'string', description: 'Omit only when an API key supplies its own workspace.' },
      input: { anyOf: commandInputSchemaRefs },
    },
    additionalProperties: false,
  };
  cachedMetadata = { commandNameParam, commandRequest, commandInputSchemas, entrySchema };
  return cachedMetadata;
}

const error = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
const json = (schema: object) => ({ 'application/json': { schema } });
const workspaceParam = { name: 'workspaceId', in: 'query', required: true, schema: { type: 'string' } };
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const commandDefinition = { type: 'object', required: ['name', 'area', 'roles', 'risk', 'description', 'inputSchema', 'runPath', 'previewPath'], properties: { name: { type: 'string' }, area: { type: 'string' }, roles: { type: 'array', items: { type: 'string' } }, risk: { type: 'string', enum: ['normal', 'high'] }, description: { type: 'object', additionalProperties: true }, inputSchema: { type: 'object', additionalProperties: true }, runPath: { type: 'string' }, previewPath: { type: 'string' } } };

export function openApiDocument(serverUrl = '/') {
  const { commandNameParam, commandRequest, commandInputSchemas, entrySchema } = getOpenApiCommandMetadata();
  return {
    openapi: '3.1.0',
    info: {
      title: `${BRAND_NAME} API`,
      version: '1',
      description: 'Entries in a workspace\'s books. Authenticate with an API key (`X-API-Key: <keyId>.<secret>`) or a signed-in session token. Amounts are whole cents; an entry\'s lines add up to zero.',
    },
    servers: [{ url: serverUrl }],
    security: [{ apiKey: [] }, { bearer: [] }],
    components: {
      securitySchemes: {
        apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        bearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: {
        Transaction: entrySchema,
        Error: { type: 'object', properties: { status: { type: 'string' }, error: { type: 'string' }, message: { type: 'string' } } },
        CommandRequest: commandRequest,
        CommandDefinition: commandDefinition,
        CommandPreview: { type: 'object', required: ['title', 'lines'], properties: { title: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } }, accounts: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
        ...commandInputSchemas,
      },
    },
    paths: {
      '/api/v1/commands': {
        get: {
          summary: 'List typed commands available to the authenticated caller',
          responses: {
            200: { description: 'Command names, authorization roles, examples, refusals, and input JSON Schemas', content: json({ type: 'object', properties: { status: { type: 'string' }, commands: { type: 'array', items: { $ref: '#/components/schemas/CommandDefinition' } } } }) },
            400: error('Malformed request parameters'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('API key needs read:transactions scope'),
            429: error('Rate limit exceeded'),
          },
        },
      },
      '/api/v1/commands/{name}': {
        get: {
          summary: 'Describe one typed command',
          parameters: [commandNameParam],
          responses: {
            200: { description: 'Command definition', content: json({ type: 'object', properties: { status: { type: 'string' }, command: { $ref: '#/components/schemas/CommandDefinition' } } }) },
            400: error('Malformed command name'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('API key needs read:transactions scope'),
            404: error('Unknown command'),
            429: error('Rate limit exceeded'),
          },
        },
        post: {
          summary: 'Execute a typed command',
          parameters: [commandNameParam, { name: 'Idempotency-Key', in: 'header', description: 'Stable operation ID reused for a retry; the same ID with a different request is refused.', schema: { type: 'string' } }],
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/CommandRequest' }) },
          responses: {
            200: { description: 'Command completed or an idempotent prior result was replayed' },
            400: error('Invalid input, malformed JSON, or closed posting period'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            402: error('Plan capacity refused the command'),
            403: error('Not a workspace writer, CSRF header missing, API-key scope missing, or two-step verification required'),
            404: error('Workspace or command not found'),
            409: error('Operation ID was reused for different input or state conflict'),
            413: error('Request payload exceeds size limit'),
            422: error('Semantic validation refusal'),
            429: error('Rate limit exceeded'),
          },
        },
      },
      '/api/v1/commands/{name}/preview': {
        post: {
          summary: 'Preview a typed command without committing writes',
          parameters: [commandNameParam],
          requestBody: { required: true, content: json({ $ref: '#/components/schemas/CommandRequest' }) },
          responses: {
            200: { description: 'Read-only command preview', content: json({ type: 'object', properties: { status: { type: 'string' }, command: { type: 'string' }, preview: { $ref: '#/components/schemas/CommandPreview' } } }) },
            400: error('Invalid input, malformed JSON, or closed posting period'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('Not authorized, CSRF header missing, or API-key scope missing'),
            404: error('Workspace or command not found'),
            409: error('State conflict'),
            413: error('Request payload exceeds size limit'),
            422: error('Semantic validation refusal'),
            429: error('Rate limit exceeded'),
          },
        },
      },
      '/api/v1/transactions': {
        get: {
          summary: 'List entries, newest first',
          parameters: [
            workspaceParam,
            { name: 'startDate', in: 'query', description: 'Inclusive start date filter (YYYY-MM-DD)', schema: { type: 'string' } },
            { name: 'endDate', in: 'query', description: 'Inclusive end date filter (YYYY-MM-DD)', schema: { type: 'string' } },
            { name: 'accountId', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 100 } },
            { name: 'cursor', in: 'query', description: 'The `nextCursor` of the previous page', schema: { type: 'string' } },
            { name: 'fields', in: 'query', description: 'Only these fields of each entry (and its id), comma-separated (Z-04)', schema: { type: 'string' } },
          ],
          responses: {
            200: { description: 'A page of entries (with an ETag; send it as If-None-Match for a 304)', content: json({ type: 'object', properties: { transactions: { type: 'array', items: { $ref: '#/components/schemas/Transaction' } }, nextCursor: { type: ['string', 'null'] } } }) },
            304: { description: 'Not modified since the ETag sent' },
            400: error('A bad parameter'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('Not a member of the workspace or missing scope'),
            404: error('Workspace not found'),
            429: error('Rate limit exceeded'),
          },
        },
        post: {
          summary: 'Create one entry',
          requestBody: { required: true, content: json({ type: 'object', required: ['transaction'], properties: { transaction: { $ref: '#/components/schemas/Transaction' } } }) },
          responses: {
            200: { description: 'Created' },
            400: error('Refused (unbalanced, unknown account, bad field, or malformed JSON)'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            402: error('Over the plan\'s entry limit'),
            403: error('Not authorized, read-only role, CSRF header missing, or missing scope'),
            404: error('Workspace not found'),
            409: error('In a closed period or idempotency conflict'),
            413: error('Request payload exceeds 1 MB limit'),
            422: error('Semantic validation refusal'),
            429: error('Rate limit exceeded'),
          },
        },
      },
      '/api/v1/transactions/batch-create': {
        post: {
          summary: 'Create up to 500 entries, all or none (Z-03)',
          requestBody: { required: true, content: json({ type: 'object', required: ['workspaceId', 'transactions'], properties: { workspaceId: { type: 'string' }, transactions: { type: 'array', maxItems: 500, items: { $ref: '#/components/schemas/Transaction' } } } }) },
          responses: {
            200: { description: 'All created; their ids in the order sent', content: json({ type: 'object', properties: { data: { type: 'object', properties: { created: { type: 'integer' }, ids: { type: 'array', items: { type: 'string' } } } } } }) },
            400: error('One entry refused (named by index) or malformed JSON; nothing written'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            402: error('Over the plan\'s entry limit'),
            403: error('Not authorized, read-only role, CSRF header missing, or missing scope'),
            404: error('Workspace not found'),
            409: error('An entry in a closed period, or an id that exists'),
            413: error('Request payload exceeds 50 MB limit'),
            422: error('Semantic validation refusal'),
            429: error('Rate limit exceeded'),
          },
        },
      },
      '/api/v1/transactions/{id}': {
        put: {
          summary: 'Change an entry',
          parameters: [idParam, { name: 'If-Match', in: 'header', description: 'The entry\'s updatedAt in quotes: refused with 412 if it changed since (Z-05)', schema: { type: 'string' } }],
          requestBody: { required: true, content: json({ type: 'object', properties: { transaction: { $ref: '#/components/schemas/Transaction' }, partialUpdate: { type: 'object' } } }) },
          responses: {
            200: { description: 'Saved' },
            400: error('Invalid payload, restricted partial field, or malformed JSON'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('Not authorized, read-only role, locked entry, or missing scope'),
            404: error('Entry or workspace not found'),
            409: error('Changed since (expectedUpdatedAt), source-document lock, or closed period'),
            412: error('Changed since the If-Match version'),
            413: error('Request payload exceeds 1 MB limit'),
            422: error('Semantic validation refusal'),
            429: error('Rate limit exceeded'),
          },
        },
        delete: {
          summary: 'Delete an entry (drafts only; void a posted one instead)',
          parameters: [idParam],
          responses: {
            200: { description: 'Deleted' },
            400: error('Invalid entry identifier or closed period'),
            401: error('Missing, invalid, expired, or revoked credentials'),
            403: error('Not allowed or read-only role'),
            404: error('Entry not found'),
            409: error('Posted or document-backed entry, or in a closed period'),
            429: error('Rate limit exceeded'),
          },
        },
      },
    },
  };
}

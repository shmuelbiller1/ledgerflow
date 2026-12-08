import { z } from '../../lib/validation';
import { toGeminiDeclaration } from '../../../assistant/gemini';

// Runtime-only batch drafting: the review service applies the same admission and per-step checks
// atomically. The model supplies no workspace, sandbox, accept, or confirmation fields.
export const proposeBatchInput = z.object({
  steps: z.array(z.object({ command: z.string().min(3).max(120), input: z.record(z.string(), z.unknown()) }).strict()).min(1).max(50),
}).strict();
export const proposeBatchTool = toGeminiDeclaration({
  name: 'propose_batch',
  description: 'Draft multiple separate steps for the person to review; never apply them to the live books. Use only known available command names and each command’s own input schema. If any step is refused, the entire batch is refused. High-risk steps still require individual confirmation with two-step sign-in.',
  schema: z.toJSONSchema(proposeBatchInput, { io: 'input', unrepresentable: 'any' }),
});


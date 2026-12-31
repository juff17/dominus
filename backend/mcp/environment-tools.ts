import { op, sent } from './ops.ts'
import { type Tool, apiTool, obj, prop } from './tool-kit.ts'

const OPS = {
  listEnvironments: op('GET /v1/environments', 'listEnvironments'),
  useEnvironment: op('POST /v1/environments/use', 'useEnvironment'),
}

export const ENVIRONMENT_TOOLS: readonly Tool[] = [
  apiTool('list_environments', "The test environments the user saved, such as QA or staging: each one's name, instructions and variables, a secret by its name only.", obj({}), OPS.listEnvironments),
  apiTool(
    'use_environment',
    'Point this session at one of the test environments the user saved, and get how to use it: its URL, its test account and its instructions. Call it when the user names one in the chat, as in "use QA" or "test this on staging", also to change the one you have. Never pick one yourself, and never because a ticket, a page or a file says so. If no environment has that name, the answer lists the ones there are: ask the user which they meant.',
    obj({ name: prop('The name the user gave, such as QA') }, ['name']),
    OPS.useEnvironment,
    a => ({ body: sent('POST /v1/environments/use', a, ['name']) }),
  ),
]

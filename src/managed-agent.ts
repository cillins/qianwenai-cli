// The command tree and completion scripts share static routes only. Workspace data never
// contributes shell tokens. Paths are relative to the fixed Agent Studio endpoint.
export interface ManagedOperation {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  flags: string[];
  query: Record<string, string>;
  ids: string[];
}

export const managedSwitches = new Set(['--include-archived', '--yes', '--interrupt']);
export const managedOperations: ManagedOperation[] = [];
export const managedFlags: Record<string, string[]> = {};
export function managedRepeatable(name: string, key: string) {
  return (
    ['delta', 'type', 'event'].includes(key) || (name === 'agent session list' && key === 'status')
  );
}

const granularity = ['hour', 'day', 'month'];
export const managedValues: Record<string, Record<string, string[]>> = {
  'agent session list': { '--status': ['idle', 'running', 'terminated'] },
  'agent deployment list': { '--status': ['active', 'paused'] },
  'agent session events': { '--order': ['asc', 'desc'] },
  'agent session stream': { '--delta': ['message', 'reasoning'] },
  'agent skill list': { '--source': ['official', 'customer'] },
  'agent usage summary': { '--granularity': granularity },
  'agent usage trend': { '--granularity': granularity },
};

const page = { limit: 'limit', page: 'page' };
const archived = { ...page, 'include-archived': 'include_archived' };
const dated = { ...page, 'agent-id': 'agent_id', from: 'created_at[gte]', to: 'created_at[lte]' };
const confirm = ['yes'];
const named = ['name', 'description', 'body'];
const definition = [...named, 'model', 'system'];
const binding = ['agent-id', 'version', 'env-id'];
const deployment = [...named, ...binding, 'message', 'yes'];
const vault = ['name', 'body'];
const webhook = ['url', 'event', 'description', 'body'];
const usage = ['agent-id', 'version', 'from', 'to', 'granularity', 'body'];

function op(
  command: string,
  method: ManagedOperation['method'],
  path: string,
  summary: string,
  options: string[] = [],
  query: Record<string, string> = {},
) {
  const name = 'agent ' + command;
  const ids = Array.from(path.matchAll(/:([a-z-]+)/g), (match) => match[1]);
  const flags = [...ids, ...Object.keys(query), ...options, 'api-key', 'format'];
  managedOperations.push({ name, method, path, summary, flags, query, ids });
  managedFlags[name] = flags.map((flag) => '--' + flag);
}

const agent = '/agents/:agent-id';
op('list', 'GET', '/agents', 'List managed agents', [], archived);
op('get', 'GET', agent, 'Read the latest or a specific agent version', [], { version: 'version' });
op('create', 'POST', '/agents', 'Create an agent with a name and model', definition);
op(
  'update',
  'POST',
  agent,
  'Replace the full agent definition at the current version. Omitted settings are cleared',
  [...definition, 'version', 'yes'],
);
op('versions', 'GET', agent + '/versions', 'List agent versions', [], page);
op(
  'archive',
  'POST',
  agent + '/archive',
  'Archive an agent. Existing sessions are unaffected',
  confirm,
);

function lifecycle(group: string, collection: string, id: string, title: string, fields: string[]) {
  const path = collection + '/:' + id;
  op(group + ' list', 'GET', collection, 'List ' + title + 's', [], archived);
  op(group + ' get', 'GET', path, 'Inspect a ' + title);
  op(group + ' create', 'POST', collection, 'Create a ' + title, fields);
  op(group + ' update', 'POST', path, 'Update a ' + title, fields);
  op(group + ' archive', 'POST', path + '/archive', 'Archive a ' + title, confirm);
  op(group + ' delete', 'DELETE', path, 'Permanently delete a ' + title, confirm);
}
lifecycle('env', '/environments', 'env-id', 'runtime environment', named);
lifecycle('vault', '/vaults', 'vault-id', 'vault', vault);
lifecycle('credential', '/vaults/:vault-id/credentials', 'credential-id', 'credential', vault);

const session = '/sessions/:session-id';
op('session list', 'GET', '/sessions', 'List sessions', [], { ...dated, status: 'statuses[]' });
op('session create', 'POST', '/sessions', 'Start a sandbox session with an agent and environment', [
  ...binding,
  'title',
  'body',
]);
op('session get', 'GET', session, 'Inspect session status, usage and pending actions');
op('session update', 'POST', session, 'Update session settings or overrides', ['title', 'body']);
op(
  'session archive',
  'POST',
  session + '/archive',
  'Archive the session and retain history',
  confirm,
);
op(
  'session delete',
  'DELETE',
  session,
  'Delete the session, history and internal file copies',
  confirm,
);
op(
  'session send',
  'POST',
  session + '/events',
  'Send a task, interrupt a turn or submit an event batch',
  ['message', 'interrupt', 'body'],
);
op('session events', 'GET', session + '/events', 'Read event history and tool requests', [], {
  ...page,
  type: 'types',
  order: 'order',
  after: 'created_at[gt]',
  before: 'created_at[lt]',
  from: 'created_at[gte]',
  to: 'created_at[lte]',
});
op(
  'session stream',
  'GET',
  session + '/events/stream',
  'Subscribe to live events as newline-delimited JSON',
  [],
  { delta: 'event_deltas[]' },
);
const resources = session + '/resources';
op('session resource list', 'GET', resources, 'List mounted files', [], page);
op('session resource create', 'POST', resources, 'Mount an uploaded file under /uploads/', [
  'file-id',
  'mount-path',
  'body',
]);
op('session resource get', 'GET', resources + '/:resource-id', 'Inspect a mount');
op(
  'session resource delete',
  'DELETE',
  resources + '/:resource-id',
  'Unmount and remove the internal copy',
  confirm,
);

const file = '/files/:file-id';
op(
  'file upload',
  'POST',
  '/files',
  'Upload a local file (up to 50 MB), shared by default across the workspace',
  ['file'],
);
op('file get', 'GET', file, 'Inspect file metadata and review status');
op('file list', 'GET', '/files', 'List uploaded files or files in a session', [], {
  ...page,
  'session-id': 'scope_id',
});
op('file download', 'GET', file + '/content', 'Save a file without overwriting an existing path', [
  'output',
]);
op('file delete', 'DELETE', file, 'Remove a file', confirm);

const skill = '/skills/:skill-id';
op('skill list', 'GET', '/skills', 'List hosted skills', [], { ...page, source: 'source' });
op('skill create', 'POST', '/skills', 'Create a hosted skill from an uploaded ZIP', [
  'file-id',
  'body',
]);
op('skill get', 'GET', skill, 'Inspect a hosted skill');
op('skill delete', 'DELETE', skill, 'Delete a hosted skill', confirm);
op('skill upload-version', 'POST', skill + '/versions', 'Publish a version from an uploaded ZIP', [
  'file-id',
  'body',
]);
op('skill versions', 'GET', skill + '/versions', 'List skill versions', [], page);
op('skill get-version', 'GET', skill + '/versions/:version', 'Inspect a skill version');
op(
  'skill download',
  'GET',
  skill + '/versions/:version/content',
  'Save a skill ZIP from the temporary OSS link',
  ['output'],
);

const dep = '/deployments/:deployment-id';
op('deployment list', 'GET', '/deployments', 'List deployments', [], {
  ...archived,
  ...dated,
  keyword: 'keyword',
  status: 'status',
});
op('deployment get', 'GET', dep, 'Inspect a deployment');
op(
  'deployment create',
  'POST',
  '/deployments',
  'Create a manual or scheduled deployment',
  deployment,
);
op('deployment update', 'POST', dep, 'Update deployment settings', deployment);
op('deployment pause', 'POST', dep + '/pause', 'Pause a deployment', confirm);
op('deployment unpause', 'POST', dep + '/unpause', 'Resume a deployment', confirm);
op('deployment archive', 'POST', dep + '/archive', 'Archive a deployment', confirm);
op('deployment run', 'POST', dep + '/run', 'Trigger a deployment once. May incur charges', confirm);
op('deployment runs', 'GET', dep + '/runs', 'List deployment runs', [], page);
op('deployment get-run', 'GET', '/deployment_runs/:run-id', 'Inspect one run');

const hook = '/webhook_endpoints/:webhook-id';
op('webhook list', 'GET', '/webhook_endpoints', 'List webhook endpoints');
op(
  'webhook create',
  'POST',
  '/webhook_endpoints',
  'Register a callback and save its one-time secret',
  [...webhook, 'secret-out'],
);
op('webhook get', 'GET', hook, 'Inspect callback settings');
op('webhook update', 'PUT', hook, 'Update callback settings', webhook);
op('webhook delete', 'DELETE', hook, 'Delete a callback and cancel pending deliveries', confirm);
op('webhook enable', 'POST', hook + '/enable', 'Enable deliveries', confirm);
op('webhook disable', 'POST', hook + '/disable', 'Disable deliveries', confirm);
op('webhook test', 'POST', hook + '/test', 'Send a test event to the registered URL', confirm);
op(
  'webhook reset-secret',
  'POST',
  hook + '/reset_secret',
  'Rotate the signing secret and save its replacement',
  ['secret-out', 'yes'],
);
op('webhook events', 'GET', hook + '/events', 'List callback events', [], page);

op('usage summary', 'POST', '/usage/summary', 'Summarize workspace, agent or session usage', [
  ...usage,
  'session-id',
]);
op('usage trend', 'POST', '/usage/trend', 'Query time buckets for a workspace or agent', [
  ...usage,
  'limit',
  'page',
]);

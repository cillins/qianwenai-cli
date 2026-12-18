import { stripVTControlCharacters } from 'node:util';
import { formatTextTable } from '../../output/format.js';
import { isObject, type JsonObject } from '../../services/agent-infra.js';
import type { MemoryRequest } from '../../services/memory-service.js';

function cell(value: unknown): string {
  if (value == null) return '';
  return stripVTControlCharacters(
    typeof value === 'string' ? value : JSON.stringify(value),
  ).replace(/[\r\n\t]+/g, ' ');
}

function table(rows: JsonObject[], fields: Record<string, string>, empty: string): void {
  if (!rows.length) {
    console.log(empty);
    return;
  }
  const keys = Object.keys(fields).filter((key) => rows.some((row) => row[key] != null));
  if (!keys.length) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  console.log(
    formatTextTable(
      keys.map((k) => fields[k]),
      rows.map((row) => keys.map((key) => cell(row[key]))),
    ),
  );
}

export function renderMemory(request: MemoryRequest, data: JsonObject): void {
  const nodeFields = {
    memory_node_id: 'NODE ID',
    event: 'CHANGE',
    score: 'SCORE',
    content: 'CONTENT',
  };
  if (Array.isArray(data.memory_nodes)) {
    table(
      data.memory_nodes,
      request.command === 'search' && (request.body.memory_types || request.body.project_ids)
        ? { memory_type: 'TYPE', project_id: 'PROJECT ID', ...nodeFields }
        : nodeFields,
      request.command === 'add' ? 'No memory changes.' : 'No memories found.',
    );
    return;
  }
  if (Array.isArray(data.events) || data.event_id) {
    if (data.event_id) console.log('Event ID  ' + cell(data.event_id));
    if (Array.isArray(data.events)) {
      const events = data.events.filter(isObject);
      table(
        events,
        {
          event_id: 'EVENT ID',
          resource_type: 'TYPE',
          resource_id: 'RESOURCE ID',
          status: 'STATUS',
        },
        'No event details.',
      );
      const changes = events.flatMap((event) =>
        Array.isArray(event.result) ? event.result.filter(isObject) : [],
      );
      if (changes.length) table(changes, { memory_type: 'TYPE', ...nodeFields }, '');
    }
    return;
  }
  if (isObject(data.profile) && Array.isArray(data.profile.attributes)) {
    // The service can return a template field without a value before extraction.
    const attributes = data.profile.attributes.flatMap(
      ({ name, value, value_items }): JsonObject[] => {
        const items = Array.isArray(value_items) ? value_items.filter(isObject) : [];
        if (!items.length) return [{ name, value: value ?? '—' }];
        return items.map((item) => ({
          name,
          value: item.value ?? '—',
          item_id: item.item_id,
          status: item.status,
        }));
      },
    );
    table(
      attributes,
      { name: 'ATTRIBUTE', value: 'VALUE', item_id: 'ITEM ID', status: 'STATUS' },
      'No profile attributes.',
    );
    return;
  }
  if (Array.isArray(data.profile_schemas) && data.profile_schemas.every(isObject)) {
    table(
      data.profile_schemas,
      {
        profile_schema_id: 'SCHEMA ID',
        name: 'NAME',
        plan_version: 'PLAN',
        description: 'DESCRIPTION',
      },
      'No profile schemas.',
    );
    return;
  }
  if (request.command === 'schema-create') {
    console.log('Profile schema ID  ' + cell(data.profile_schema_id));
    return;
  }
  if (
    request.command === 'delete' ||
    request.command === 'schema-delete' ||
    request.command === 'update' ||
    request.command === 'schema-update'
  ) {
    const action = request.command.endsWith('delete') ? 'Deleted' : 'Updated';
    console.log(
      action +
        (request.command.startsWith('schema-') ? ' profile schema ' : ' memory node ') +
        cell(request.id),
    );
    return;
  }
  // Schema details can contain arbitrary nested attributes.
  console.log(JSON.stringify(data, null, 2));
}

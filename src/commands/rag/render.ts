import { stripVTControlCharacters } from 'node:util';
import { formatTextTable } from '../../output/format.js';
import { isRagObject, type JsonObject } from '../../services/rag-api.js';
import { passageText, type RagRequest } from '../../services/rag-service.js';
import { formatAsiaShanghaiDate, formatShanghaiDateTimeForDisplay } from '../../utils/date.js';

function text(value: unknown): string {
  return stripVTControlCharacters(
    typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  );
}

function table(headers: string[], items: unknown[][]): void {
  console.log(
    formatTextTable(
      headers,
      items.map((row) => row.map((value) => text(value ?? ''))),
    ),
  );
}

function renderMonitor(data: JsonObject): void {
  const missing = '—';
  const storage = data.storage;
  console.log(text(['Index', data.index_id, data.edition].filter(Boolean).join(' ')));
  if (isRagObject(storage)) {
    table(
      ['USED (GB)', 'LIMIT (GB)', 'REMAINING (GB)', 'USAGE'],
      [
        [
          storage.used_gb ?? missing,
          storage.limit_gb ?? missing,
          storage.remaining_gb ?? missing,
          storage.usage_percent == null ? missing : storage.usage_percent + '%',
        ],
      ],
    );
  } else {
    console.log('No index storage data available.');
  }
  if (typeof data.from !== 'string' || typeof data.to !== 'string') return;
  const from = formatShanghaiDateTimeForDisplay(data.from);
  const to = formatShanghaiDateTimeForDisplay(data.to);
  console.log(text('Retrievals  ' + from + ' → ' + to + ' (UTC+08:00)'));
  const qps = data.qps;
  if (isRagObject(qps)) {
    table(
      ['REQUESTS', 'PEAK QPS', 'AVG QPS (ACTIVE SECONDS)'],
      [
        [
          qps.total_requests ?? missing,
          qps.peak_qps ?? missing,
          qps.avg_qps_of_active_seconds ?? missing,
        ],
      ],
    );
  } else {
    console.log('No QPS data available.');
  }
  if (!Array.isArray(data.windows)) return;
  if (!data.windows.length) {
    console.log('No monitoring windows available.');
    return;
  }
  const time = (seconds: unknown) =>
    typeof seconds === 'number' && Number.isFinite(new Date(seconds * 1000).getTime())
      ? formatAsiaShanghaiDate(seconds * 1000, 'datetime')
      : missing;
  const count = (part: unknown) => (isRagObject(part) ? (part.totalRequests ?? missing) : missing);
  table(
    ['FROM', 'TO', 'REQUESTS', 'PEAK QPS', 'OK', 'THROTTLED', 'FAILED'],
    data.windows.map((w) => [
      time(w.windowRange),
      time(w.windowRangeEnd),
      count(w),
      w.peakQpsInWindowRange ?? missing,
      count(w.successData),
      count(w.limitData),
      count(w.failData),
    ]),
  );
}

function renderManagement(command: string, data: JsonObject): void {
  if (command === 'monitor' || command === 'storage') return renderMonitor(data);
  const rows = Array.isArray(data.rows) ? data.rows.filter(isRagObject) : [];
  if (command === 'list') {
    if (!rows.length) console.log('No knowledge bases found.');
    else if (rows.every((r) => r.id != null))
      table(
        ['INDEX ID', 'NAME'],
        rows.map((r) => [r.id, r.name]),
      );
    else console.log(text(data));
    return;
  }
  if (command === 'service-list') {
    if (!rows.length) console.log('No published retrieval services found.');
    else
      table(
        ['AGENT ID', 'NAME', 'INDEX IDS'],
        rows.map((r) => [
          r.agent_id,
          r.agent_name,
          Array.isArray(r.pipeline_list)
            ? r.pipeline_list
                .filter(isRagObject)
                .map((p) => p.pipeline_id)
                .join(', ')
            : '',
        ]),
      );
    return;
  }
  if (command === 'doc-list') {
    if (!rows.length) console.log('No documents found.');
    else
      table(
        ['DOC ID', 'NAME', 'STATUS', 'JOB ID'],
        rows.map((r) => [r.doc_id, r.doc_name, r.status ?? r.code, r.ingestion_id]),
      );
    return;
  }
  if (command === 'doc-details') {
    if (!rows.length) console.log('No documents found.');
    else
      table(
        ['DOC ID', 'NAME', 'STATUS', 'MODE', 'CHUNK SIZE', 'OVERLAP'],
        rows.map((r) => [
          r.doc_id,
          r.doc_name,
          r.status ?? r.code,
          r.chunkMode,
          r.chunkSize,
          r.overlapSize,
        ]),
      );
    return;
  }
  if (command === 'chunk-list') {
    const nodes = data.nodes;
    if (!Array.isArray(nodes) || !nodes.every(isRagObject) || !nodes.length) {
      console.log('No chunks found.');
      return;
    }
    nodes.forEach((row, i) => {
      const fields = isRagObject(row.metadata) ? row.metadata : {};
      const heading = [
        '[' + (i + 1) + ']',
        fields._id,
        fields.doc_name ?? fields.doc_id,
        fields.title,
        fields._chunk_status_message ??
          (fields._chunk_status != null ? 'status ' + fields._chunk_status : null),
        fields.is_displayed_chunk_content === false ? 'hidden' : null,
      ];
      console.log(text(heading.filter(Boolean).join(' · ')) + '\n' + text(passageText(row) ?? row));
    });
    return;
  }
  if (command === 'chunk-add') {
    const suffix = typeof data.data_id === 'string' ? ' (data_id ' + data.data_id + ')' : '';
    console.log(text('Added chunk to ' + data.index_id + suffix));
    return;
  }
  if (command === 'chunk-update') {
    console.log(text('Updated chunk ' + data.chunk_id + ' in ' + data.index_id));
    if (data.warning) console.log(text(data.warning));
    return;
  }
  if (command === 'chunk-delete') {
    const ids = Array.isArray(data.chunk_ids) ? data.chunk_ids : [];
    console.log(
      text(
        'Deleted ' +
          ids.length +
          ' chunk' +
          (ids.length === 1 ? '' : 's') +
          ' from ' +
          data.index_id +
          ': ' +
          ids.join(', '),
      ),
    );
    return;
  }
  if (command === 'update' || command === 'delete') {
    console.log(
      text((command === 'update' ? 'Updated' : 'Deleted') + ' knowledge base ' + data.index_id),
    );
    return;
  }
  if (command === 'doc-delete') {
    const confirmed = Array.isArray(data.deleted) && data.deleted.includes(data.doc_id);
    console.log(
      text(
        (confirmed ? 'Deleted document ' : 'Deletion requested for document ') +
          data.doc_id +
          ' in ' +
          data.index_id,
      ),
    );
    return;
  }
  table(['INDEX ID', 'JOB ID', 'STATUS'], [[data.index_id, data.job_id, data.ingestion_status]]);
  if (Array.isArray(data.file_ids)) console.log(text('File IDs: ' + data.file_ids.join(', ')));
  if (Array.isArray(data.category_ids))
    console.log(text('Category IDs: ' + data.category_ids.join(', ')));
  if (rows.length)
    table(
      ['DOC ID', 'STATUS', 'MESSAGE'],
      rows.map((r) => [r.doc_id, r.code ?? r.status, r.message]),
    );
}

export function renderKnowledge(command: RagRequest['command'], result: unknown): void {
  if (command !== 'search' && command !== 'retrieve' && isRagObject(result)) {
    renderManagement(command, result);
    return;
  }
  const data = command === 'search' && isRagObject(result) ? result.data : result;
  const rows = isRagObject(data) ? data.nodes : undefined;
  if (!Array.isArray(rows) || !rows.every(isRagObject)) {
    console.log(text(result));
    return;
  }
  if (!rows.length) {
    console.log('No matching passages.');
    return;
  }
  rows.forEach((row, i) => {
    const metadata = row.metadata;
    const fields = isRagObject(metadata) ? metadata : {};
    const source = fields.doc_name ?? row.doc_name ?? fields.doc_id;
    const page = fields.page_number;
    const score = row.score;
    const heading = [
      '[' + (i + 1) + ']',
      source,
      page != null ? 'p. ' + page : null,
      score != null ? 'score ' + score : null,
    ];
    console.log(text(heading.filter(Boolean).join(' · ')) + '\n' + text(passageText(row) ?? row));
  });
}

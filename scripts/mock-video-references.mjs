// Preloaded in the CLI subprocess. Never delegate a request to the network.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';

function record(event) {
  appendFileSync('requests.jsonl', JSON.stringify(event) + '\n');
}

globalThis.fetch = async (url, init = {}) => {
  const endpoint = new URL(url);
  const wasm = 'data:application/octet-stream;base64,';
  if (endpoint.href.startsWith(wasm)) {
    return new Response(Buffer.from(endpoint.href.slice(wasm.length), 'base64'));
  }
  if (endpoint.origin === 'https://alioth.alicdn.com') return Response.json([]);

  // Record attempts before validating them, even if the CLI catches a mock error.
  record(endpoint.pathname);
  if (endpoint.href === 'https://mock.test/upload') {
    const file = init.body.get('file');
    assert.equal(init.body.get('key'), `tmp/${file.name}`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), readFileSync(file.name));
    record(file.name);
    return new Response(null, { status: 204 });
  }

  const headers = new Headers(init.headers);
  const key = process.env.QIANWEN_API_KEY;
  assert.equal(headers.get('Authorization'), `Bearer ${key}`);
  assert.equal(
    endpoint.origin === 'https://token-plan.maas.qianwenaiapi.com',
    key.startsWith('sk-sp-'),
  );
  if (endpoint.pathname === '/api/v1/uploads') {
    assert.equal(init.method, 'GET');
    assert.equal(endpoint.searchParams.get('action'), 'getPolicy');
    record(endpoint.searchParams.get('model'));
    return Response.json({
      data: {
        upload_host: 'https://mock.test/upload',
        upload_dir: 'tmp',
        max_file_size_mb: 10,
        OSSAccessKeyId: 'mock',
        signature: 'mock',
        policy: 'mock',
      },
    });
  }
  assert.equal(endpoint.pathname, '/api/v1/services/aigc/video-generation/video-synthesis');
  assert.equal(init.method, 'POST');
  assert.equal(headers.get('X-DashScope-Async'), 'enable');
  record({ body: JSON.parse(init.body), resolve: headers.get('X-DashScope-OssResourceResolve') });
  return Response.json({ output: { task_id: 'video-1', task_status: 'PENDING' } });
};

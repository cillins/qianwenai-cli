import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const expectedKey = process.env.QIANWEN_API_KEY;
const expectedImageModel = process.env.SMOKE_IMAGE_MODEL ?? 'qwen-image-3.0-pro';
const planImage = process.env.SMOKE_PLAN_IMAGE;
const frameUrl = 'https://mock.test/final.jpg?signature=a%2Fb&version=2';
let planRequests = 0;
let ragRequests = 0;
const ragUpload = 'https://mock.oss-cn-beijing.aliyuncs.com/guide?Signature=offline';
let ragUploaded = false;
let memorySubmitted = false;
let musicSubmitted = false;
const localFetch = globalThis.fetch;

globalThis.fetch = async (url, opts) => {
  // The terminal renderer loads its embedded WebAssembly via a local data URL.
  if (String(url).startsWith('data:application/octet-stream;base64,')) return localFetch(url);
  if (String(url).startsWith('https://alioth.alicdn.com/')) return Response.json([]);
  if (String(url) === 'https://mock.test/upload') {
    assert.ok(!planImage, 'Token Plan should never upload to OSS');
    assert.equal(opts.body.get('key'), 'tmp/local.png');
    assert.deepEqual(
      Buffer.from(await opts.body.get('file').arrayBuffer()),
      readFileSync('local.png'),
    );
    return new Response(null, { status: 204 });
  }
  if (String(url) === 'https://mock.test/image.png') return new Response('test result');
  if (
    String(url) === 'https://mock.test/song.wav' ||
    String(url) === 'https://mock.test/song.mp3'
  ) {
    const format = process.argv.includes('music') ? 'wav' : 'mp3';
    assert.equal(String(url), `https://mock.test/song.${format}`);
    assert.equal(new Headers(opts?.headers).has('Authorization'), false);
    return new Response(`${format} result`);
  }
  if (String(url) === 'https://mock.test/video.mp4') {
    if (process.argv.includes('generate') || process.argv.includes('--save-last-frame')) {
      assert.ok(process.argv.includes('--out'), 'Unexpected video download');
    }
    return new Response('video result');
  }
  if (String(url) === frameUrl) {
    assert.ok(process.argv.includes('--save-last-frame'), 'Unexpected last frame download');
    return new Response(readFileSync('sample.jpg'), { headers: { 'Content-Type': 'image/jpeg' } });
  }
  if (String(url) === 'https://mock.test/export?id=2') return new Response('mov result');
  const endpoint = new URL(url);
  const headers = new Headers(opts.headers);
  if (String(url) === ragUpload) {
    assert.equal(opts.method, 'PUT');
    assert.equal(opts.redirect, 'error');
    assert.equal(headers.has('Authorization'), false);
    assert.equal(headers.get('x-bailian-extra'), 'offline');
    assert.deepEqual(Buffer.from(await opts.body.arrayBuffer()), readFileSync('售后手册.txt'));
    ragUploaded = true;
    return new Response(null, { status: 200 });
  }
  if (planImage) {
    // Each Token Plan command makes one inference request, even if an upload error is caught.
    assert.equal(++planRequests, 1);
    assert.notEqual(endpoint.pathname, '/api/v1/uploads');
    assert.equal(endpoint.origin, 'https://token-plan.maas.qianwenaiapi.com');
    assert.equal(headers.has('X-DashScope-OssResourceResolve'), false);
  }
  assert.equal(headers.get('Authorization'), `Bearer ${expectedKey}`);
  if (endpoint.pathname === '/api/v1/services/aigc/music-generation/music-synthesis') {
    assert.equal(endpoint.origin, 'https://cn-beijing.maas.qianwenaiapi.com');
    assert.equal(opts.method, 'POST');
    assert.equal(headers.get('X-DashScope-Async'), 'enable');
    assert.equal(headers.has('X-DashScope-SSE'), false);
    assert.equal(musicSubmitted, false, 'Unexpected repeated music submission');
    const { model, input, parameters } = JSON.parse(opts.body);
    assert.equal(model, 'happyshrimp-2.0');
    assert.equal(input.prompt, '参考音频1，改编为民谣');
    assert.equal(input.lyrics, readFileSync('lyrics.txt', 'utf8'));
    assert.equal(input.ref_audios.length, 1);
    const expectedAudio = 'data:audio/mpeg;base64,' + readFileSync('demo.mp3', 'base64');
    assert.ok(input.ref_audios[0].url === expectedAudio, 'Expected inline MP3 reference');
    assert.deepEqual(parameters, { enable_aigc_watermark: process.argv.includes('--watermark') });
    musicSubmitted = true;
    return Response.json({ output: { task_id: 'music-1', task_status: 'PENDING' } });
  }
  if (endpoint.pathname === '/api/v1/tasks/music-1') {
    assert.ok(!process.argv.includes('--no-wait'), 'Unexpected music task poll');
    assert.equal(opts.method, 'GET');
    assert.equal(musicSubmitted, process.argv.includes('music'));
    assert.equal(endpoint.origin, 'https://cn-beijing.maas.qianwenaiapi.com');
    return Response.json({
      output: {
        task_id: 'music-1',
        task_status: 'SUCCEEDED',
        audio_url: 'https://mock.test/song.mp3',
        raw_audio_url: 'https://mock.test/song.wav',
        title: '海岸',
        lyrics: readFileSync('lyrics.txt', 'utf8'),
        timed_lyrics: [{ text: '沿着海岸走', start_ms: 0, end_ms: 3400 }],
      },
    });
  }
  if (
    endpoint.origin === 'https://cn-beijing.maas.qianwenaiapi.com' &&
    endpoint.pathname.startsWith('/api/v1/agentstudio/')
  ) {
    assert.equal(opts.redirect, 'error');
    const base = '/api/v1/agentstudio';
    switch (opts.method + ' ' + endpoint.pathname) {
      case 'POST ' + base + '/sessions':
        assert.deepEqual(JSON.parse(opts.body), {
          agent: { type: 'agent', id: 'a1', version: 2 },
          environment_id: 'env1',
        });
        return Response.json({ id: 's1', status: 'idle' });
      case 'POST ' + base + '/sessions/s1/events':
        assert.deepEqual(JSON.parse(opts.body), {
          input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: '检查报告' }] }],
        });
        return Response.json({ data: [{ id: 'event1' }] });
      case 'GET ' + base + '/sessions/s1/events':
      case 'GET ' + base + '/sessions/s1/events/stream': {
        assert.equal(endpoint.search, '', 'Event output flags must stay local');
        const event = (type, data) => ({ type, content: [{ type: 'data', data }] });
        const data = [
          event('tool_call', { name: 'read', call_id: 'c1' }),
          event('tool_call_output', { name: 'read', call_id: 'c1', output: 'full tool result' }),
          { type: 'message', role: 'assistant', content: [{ type: 'text', text: '检查完成' }] },
          event('session_status', {
            session_status: 'idle',
            stop_reason: { type: 'end_turn' },
            turn_usage: { model_usage: [{ model: 'test', total_tokens: 123 }] },
          }),
        ];
        if (endpoint.pathname.endsWith('/events')) return Response.json({ data });
        assert.equal(headers.get('accept'), 'text/event-stream');
        const frames = data.map((item) => 'data: ' + JSON.stringify(item) + '\n\n');
        return new Response(frames.join(''), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      default:
        assert.fail('Unexpected Managed Agent operation');
    }
  }
  if (endpoint.origin === 'https://maas.qianwenaiapi.com') {
    if (endpoint.pathname.startsWith('/api/v2/apps/memory/')) {
      assert.equal(opts.redirect, 'error');
      const body = opts.body && JSON.parse(opts.body);
      const node = { memory_node_id: 'node-1', content: '周报先列风险' };
      const event = { event_id: 'event-1', resource_type: 'observation' };
      switch (opts.method + ' ' + endpoint.pathname.slice('/api/v2/apps/memory'.length)) {
        case 'POST /add-async':
          assert.equal(memorySubmitted, false);
          memorySubmitted = true;
          assert.deepEqual(body, {
            user_id: 'demo',
            messages: [{ role: 'user', content: node.content }],
            profile_schema: 'schema-1',
            timestamp: 1767225600,
          });
          return Response.json({ event_id: event.event_id, request_id: 'submit-1' });
        case 'GET /events/event-1':
          assert.equal(memorySubmitted, true);
          assert.equal(body, undefined);
          return Response.json({
            request_id: 'poll-1',
            events: [{ ...event, status: 'SUCCEEDED', result: [node] }],
          });
        case 'GET /memory_nodes':
          assert.deepEqual(Object.fromEntries(endpoint.searchParams), {
            user_id: 'demo',
            memory_library_id: 'lib-1',
            project_id: 'rule-1',
          });
          return Response.json({ memory_nodes: [node] });
        case 'POST /memory_nodes/search':
          if (body.messages?.length === 2) {
            assert.deepEqual(body, {
              user_id: 'demo',
              memory_library_id: 'lib-1',
              project_ids: ['rule-1', 'rule-2'],
              memory_types: ['observation'],
              messages: [
                { role: 'assistant', content: '准备写周报。' },
                { role: 'user', content: '先写什么？' },
              ],
            });
            return Response.json({ memory_nodes: [node] });
          }
          assert.deepEqual(body, {
            user_id: 'demo',
            messages: [{ role: 'user', content: '周报' }],
            top_k: 3,
            plan_version: 'Lite',
          });
          return Response.json({ memory_nodes: [node] });
        case 'GET /profile_schemas/schema-1/user_profile':
          assert.equal(endpoint.searchParams.get('user_id'), 'demo');
          if (endpoint.searchParams.get('need_detail') === 'true') {
            assert.equal(endpoint.searchParams.get('memory_library_id'), 'lib-1');
            const item = { item_id: 'item-1', status: 'ACTIVE', value: node.content };
            return Response.json({
              profile: { attributes: [{ name: '格式', value_items: [item] }] },
            });
          }
          return Response.json({
            profile: { attributes: [{ name: '格式', value: node.content }] },
          });
        case 'PATCH /memory_nodes/node-1':
          assert.deepEqual(body, { user_id: 'demo', custom_content: '周报先列进展' });
          return Response.json({ request_id: 'patch-1' });
        case 'DELETE /memory_nodes/node-1':
          assert.equal(body, undefined);
          return new Response(null, { status: 204 });
        default:
          assert.fail('Unexpected memory operation');
      }
    }
    if (endpoint.pathname.startsWith('/api/v1/connector/dash/')) {
      assert.equal(opts.method, 'POST');
      const body = JSON.parse(opts.body);
      const reply = (data) => Response.json({ status: 200, code: 'Success', data });
      switch (endpoint.pathname.split('/').pop()) {
        case 'listCategory':
          return reply({ categoryList: [{ categoryId: 'default-id', isDefault: true }] });
        case 'applyFileUploadLease':
          assert.equal(body.category, 'default-id');
          assert.equal(body.fileName, '售后手册.txt');
          return reply({
            leaseId: 'test-lease',
            param: {
              method: 'PUT',
              url: ragUpload,
              headers: { 'x-bailian-extra': 'offline', 'Content-Type': 'text/plain' },
            },
          });
        case 'addFile':
          assert.ok(ragUploaded);
          assert.equal(body.leaseId, 'test-lease');
          return reply({ fileId: 'file_1' });
        case 'describeFile':
          assert.equal(body.fileId, 'file_1');
          return reply({ status: 'PARSE_SUCCESS' });
        default:
          assert.fail('Unexpected data center operation');
      }
    }
    const rerank = endpoint.pathname === '/api/v1/services/rerank/text-rerank/text-rerank';
    assert.equal(++ragRequests, rerank ? 2 : 1);
    const reply = (data) => Response.json({ code: 'Success', success: true, data });
    if (opts.method === 'GET') {
      assert.equal(opts.body, undefined);
      const query = Object.fromEntries(endpoint.searchParams);
      if (endpoint.pathname === '/api/v1/indices/rag/index/list') {
        assert.deepEqual(query, { page_number: '1', page_size: '10' });
        return reply({ rows: [{ id: 'kb-1', name: '售后' }] });
      }
      assert.equal(query.index_id, 'kb-1');
      const doc = {
        doc_id: 'file_2',
        doc_name: '发货须知',
        ingestion_id: 'job-2',
        status: 'FINISH',
      };
      if (endpoint.pathname === '/api/v1/indices/rag/index/files') {
        assert.equal(query.page_number, '2');
        assert.equal(query.page_size, '1');
        return reply({ page_number: 2, page_size: 1, total_count: 2, rows: [doc] });
      }
      assert.equal(endpoint.pathname, '/api/v1/indices/rag/index_job/status');
      assert.equal(query.job_id, 'job-2');
      return reply({ id: 'job-2', ingestion_status: 'COMPLETED', total_count: 1, rows: [doc] });
    }
    assert.equal(opts.method, 'POST');
    const body = JSON.parse(opts.body);
    if (endpoint.pathname === '/api/v1/indices/rag/index/create_v2') {
      assert.ok(ragUploaded);
      assert.equal(body.name, '售后');
      assert.equal(body.description, '售后手册');
      assert.equal(body.sourceType, 'DATA_CENTER_FILE');
      assert.deepEqual(body.docIds, ['file_1']);
      assert.deepEqual(body.dataSources, [{ sourceType: 'DATA_CENTER_FILE' }]);
      return reply({ pipelineId: 'kb-1', ingestionId: 'job-1', status: 'PENDING' });
    }
    if (endpoint.pathname === '/api/v1/indices/rag/index/update') {
      assert.deepEqual(body, {
        id: 'kb-1',
        name: '售后与配送',
        description: '售后手册和发货须知',
        rerankMinScore: 0.25,
      });
      return reply({ id: 'kb-1', updated_at: 1782191157000 });
    }
    if (endpoint.pathname === '/api/v1/indices/rag/index/monitor') {
      const { startTimestamp, endTimestamp } = body;
      assert.deepEqual(body, { indexId: 'kb-1', startTimestamp, endTimestamp });
      assert.match(startTimestamp, /^\d{10}$/);
      assert.match(endTimestamp, /^\d{10}$/);
      const start = Number(startTimestamp);
      const end = Number(endTimestamp);
      assert.equal(end - start, process.argv.includes('7d') ? 7 * 86_400 : 86_400);
      const window = {
        windowRange: start,
        windowRangeEnd: end,
        peakQpsInWindowRange: 5,
        totalRequests: 30,
        avgQpsOfActiveSeconds: 2.5,
      };
      return Response.json({
        code: 'Success',
        status_code: 200,
        request_id: 'monitor-1',
        data: {
          pipelineCommercialType: 'standard',
          storageMonitorData: { indexStorageUsage: 1.5, indexStorageLimit: 10 },
          qpsMonitorData: {
            peakQps: 5,
            totalRequests: 30,
            avgQpsOfActiveSeconds: 2.5,
            monitorData: [window],
          },
        },
      });
    }
    if (endpoint.pathname === '/api/v1/indices/rag/index/job/create') {
      assert.deepEqual(body, {
        indexId: 'kb-1',
        sourceType: 'DATA_CENTER_FILE',
        docIds: ['file_2'],
      });
      return reply({ pipelineId: 'kb-1', ingestionId: 'job-2', status: 'PENDING' });
    }
    if (endpoint.pathname === '/api/v1/indices/rag/index/delete_file') {
      assert.deepEqual(body, { index_id: 'kb-1', doc_ids: ['file_2'] });
      return reply({ deleted: ['file_2'] });
    }
    if (endpoint.pathname === '/api/v1/indices/rag/index/delete') {
      assert.deepEqual(body, { index_id: 'kb-1' });
      return reply();
    }
    if (endpoint.pathname === '/api/v1/indices/rag/app/list') {
      const filters = { agent_scene: 'search', agent_status: 'deployed' };
      assert.deepEqual(body, { ...filters, page_number: 2, page_size: 5 });
      const service = { agent_id: 'search-id', agent_name: '售后检索', ...filters };
      return reply({ page_number: 2, page_size: 5, total_count: 6, rows: [service] });
    }
    const node = { text: '七天内', score: 0.6, metadata: { doc_name: '售后手册' } };
    if (endpoint.pathname === '/api/v1/indices/rag/index/retrieve') {
      assert.deepEqual(body, { index_id: 'kb-1', query: '期限', top_k: 100 });
      const nodes = [{ text: '三天内', score: 0.8, metadata: { doc_name: '发货须知' } }, node];
      return reply({ nodes });
    }
    if (rerank) {
      assert.ok(!process.argv.includes('--no-rerank'), 'Unexpected rerank request');
      assert.deepEqual(body, {
        model: 'qwen3-rerank',
        input: { query: '期限', documents: ['三天内', '七天内'] },
        parameters: { top_n: 2, return_documents: false },
      });
      const results = [
        { index: 1, relevance_score: 0.95 },
        { index: 0, relevance_score: 0.1 },
      ];
      return Response.json({ output: { results }, request_id: 'rerank-1' });
    }
    assert.equal(endpoint.pathname, '/api/v1/indices/knowledge/search');
    assert.deepEqual(body, { agent_id: 'search-id', query: '期限' });
    return reply({ total: 2, nodes: [node, { text: '三天内', score: 0.4 }] });
  }
  if (endpoint.pathname.startsWith('/api/v1/')) {
    if (endpoint.pathname === '/api/v1/uploads') {
      assert.equal(endpoint.searchParams.get('model'), expectedImageModel);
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
    if (endpoint.pathname.endsWith('/multimodal-generation/generation')) {
      const { model, input, parameters } = JSON.parse(opts.body);
      assert.equal(model, expectedImageModel);
      const parts = input.messages[0].content;
      if (planImage) {
        assert.deepEqual(parts, [{ image: planImage }, { text: 'edit' }]);
        if (process.env.SMOKE_REJECT_IMAGE) {
          return Response.json(
            { code: 'InvalidParameter', message: 'Rejected image ' + parts[0].image },
            { status: 400 },
          );
        }
      } else if (parts[0].image) {
        assert.equal(parts[1].text, 'edit');
        if (parts[0].image.startsWith('oss://')) {
          assert.equal(headers.get('X-DashScope-OssResourceResolve'), 'enable');
          assert.equal(parts[0].image, 'oss://tmp/local.png');
          assert.equal(parameters.size, '2048*2048');
        } else {
          assert.equal(headers.has('X-DashScope-OssResourceResolve'), false);
          assert.equal(parts[0].image, 'https://mock.test/source.png');
          assert.equal(parameters.size, '1024*1024');
        }
      } else {
        assert.deepEqual(parts, [{ text: 'draw' }]);
        assert.equal(parameters.size, '2048*2048');
        assert.equal(parameters.n, 1);
      }
      const content = [{ image: 'https://mock.test/image.png' }];
      return Response.json({ output: { choices: [{ message: { content } }] } });
    }
    if (endpoint.pathname.endsWith('/video-generation/video-synthesis')) {
      const { model, input, parameters } = JSON.parse(opts.body);
      assert.equal(model, 'happywan');
      assert.equal(input.prompt, 'pan');
      if (Object.hasOwn(parameters, 'return_last_frame')) {
        assert.deepEqual(input, { prompt: 'pan' });
        assert.deepEqual(parameters, { duration: 5, resolution: '720P', return_last_frame: true });
        return Response.json({ output: { task_id: 'frame-1', task_status: 'PENDING' } });
      }
      if (parameters.output_format === 'mov') {
        assert.deepEqual(parameters, {
          duration: 5,
          resolution: '720P',
          output_format: 'mov',
          audio: false,
        });
        return Response.json({ output: { task_id: 'mov-1', task_status: 'PENDING' } });
      }
      if (planImage) {
        assert.deepEqual(input.media, [{ type: 'first_frame', url: planImage }]);
      } else {
        assert.deepEqual(parameters, { duration: 5, resolution: '720P', audio: false });
      }
      return Response.json({ output: { task_id: 'video-1', task_status: 'PENDING' } });
    }
    if (endpoint.pathname === '/api/v1/tasks/mov-1') {
      return Response.json({
        output: {
          video_url: 'https://mock.test/export?id=2',
          output_format: 'mov',
          task_status: 'SUCCEEDED',
          task_id: 'mov-1',
        },
      });
    }
    if (endpoint.pathname === '/api/v1/tasks/frame-1') {
      assert.ok(!process.argv.includes('--no-wait'), 'Unexpected task poll');
      return Response.json({
        output: {
          video_url: 'https://mock.test/video.mp4',
          last_frame_url: frameUrl,
          task_status: 'SUCCEEDED',
          task_id: 'frame-1',
        },
      });
    }
    if (endpoint.pathname === '/api/v1/tasks/video-1') {
      return Response.json({
        output: {
          video_url: 'https://mock.test/video.mp4',
          task_status: 'SUCCEEDED',
          task_id: 'video-1',
          usage: { duration: 99, fps: 24 },
        },
        usage: { duration: 5, output_video_duration: 5, input_video_duration: 0, SR: 720 },
      });
    }
  }
  assert.match(String(url), /\/chat\/completions$/);
  const body = JSON.parse(opts.body);
  const parts = body.messages[0].content;
  if (planImage) {
    assert.equal(body.model, 'qwen3.8-flash');
    assert.deepEqual(parts, [
      { type: 'image_url', image_url: { url: planImage } },
      { type: 'text', text: 'hello' },
    ]);
  }
  const content = planImage ? parts[1].text : parts;
  if (body.stream)
    return new Response(
      'data: ' +
        JSON.stringify({ id: 'sample', choices: [{ delta: { content }, finish_reason: 'stop' }] }) +
        '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  return Response.json({
    id: 'sample',
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
  });
};

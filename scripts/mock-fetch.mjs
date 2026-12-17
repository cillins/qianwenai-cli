import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const expectedKey = process.env.QIANWEN_API_KEY;
const expectedImageModel = process.env.SMOKE_IMAGE_MODEL ?? 'qwen-image-3.0-pro';
const planImage = process.env.SMOKE_PLAN_IMAGE;
const frameUrl = 'https://mock.test/final.jpg?signature=a%2Fb&version=2';
let planRequests = 0;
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
  if (planImage) {
    // Each Token Plan command makes one inference request, even if an upload error is caught.
    assert.equal(++planRequests, 1);
    assert.notEqual(endpoint.pathname, '/api/v1/uploads');
    assert.equal(endpoint.origin, 'https://token-plan.maas.qianwenaiapi.com');
    assert.equal(headers.has('X-DashScope-OssResourceResolve'), false);
  }
  assert.equal(headers.get('Authorization'), `Bearer ${expectedKey}`);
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

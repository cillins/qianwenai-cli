// Exercise the built CLI without live keys or external requests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const home = mkdtempSync(join(tmpdir(), 'qianwenai-check-'));
const entry = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../dist/bin/qianwenai.js', import.meta.url));
const mock = new URL('./mock-fetch.mjs', import.meta.url).href;
function run(args, status = 0, env = {}) {
  const result = spawnSync(process.execPath, ['--import', mock, entry, ...args], {
    cwd: home,
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, QIANWEN_KEYRING: 'no', ...env },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(result.status, status, result.stderr || result.error?.message);
  return (status ? result.stderr : result.stdout).trim();
}
function checkImage(args, env) {
  const result = JSON.parse(run(args, 0, env));
  assert.equal(readFileSync(join(home, result.data.images[0].path), 'utf8'), 'test result');
}
function checkFrame(data, framePath, videoPath) {
  assert.equal(data.task_status, 'SUCCEEDED');
  assert.equal(data.video_url, 'https://mock.test/video.mp4');
  assert.equal(data.last_frame_url, 'https://mock.test/final.jpg?signature=a%2Fb&version=2');
  assert.equal(data.last_frame_path, framePath);
  assert.equal(data.path, videoPath);
  if (framePath) {
    assert.deepEqual(readFileSync(join(home, framePath)), readFileSync(join(home, 'sample.jpg')));
  }
  if (videoPath) assert.equal(readFileSync(join(home, videoPath), 'utf8'), 'video result');
}
try {
  const key = { QIANWEN_API_KEY: 'sk-offline-test' };
  const chat = ['chat', 'create', 'hello', '--format', 'json'];
  assert.equal(JSON.parse(run(chat, 2)).error.code, 'AUTH_REQUIRED');
  assert.equal(JSON.parse(run(chat, 0, key)).data.content, 'hello');
  assert.equal(run([...chat, '--quiet'], 0, key), '');
  const stream = run([...chat, '--stream'], 0, key)
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(stream[0].delta, 'hello');
  assert.equal(stream.at(-1).meta.finish_reason, 'stop');
  const capabilities = ['models', 'capabilities', '--format', 'json'];
  const imageModels = [
    'qwen-image-3.0-pro',
    'qwen-image-3.0',
    'qwen-image-2.1-pro',
    'qwen-image-2.1-turbo',
    'qwen-image-2.0-pro',
    'qwen-image-2.0',
  ];
  const { models } = JSON.parse(run([...capabilities, '--output', 'image']));
  assert.deepEqual(
    models.map((model) => model.id),
    imageModels,
  );
  for (const model of models) {
    assert.deepEqual(model.modes, ['text-to-image', 'image-edit']);
    assert.deepEqual(model.size_presets, ['1K', '2K']);
    assert.deepEqual(model.edit_size_presets, ['1K', '2K']);
  }
  assert.equal(JSON.parse(run([...capabilities, 'unknown-demo'], 7)).error.code, 'MODEL_NOT_FOUND');
  const image = ['image', 'generate', '--format', 'json'];
  // A 1×1 grayscale PNG with alpha.
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  writeFileSync(join(home, 'local.png'), png, 'base64');
  const localEdit = [...image, 'edit', '--image', 'local.png', '--size', '2K'];
  checkImage(localEdit, { QIANWEN_API_KEY: 'sk-ws-offline-test' });
  checkImage(localEdit, key);
  const sourceUrl = 'https://mock.test/source.png';
  for (const model of imageModels) {
    const flags = [...image, '--model', model];
    const env = { ...key, SMOKE_IMAGE_MODEL: model };
    checkImage([...flags, 'draw', '--size', '2K', '--n', '1'], env);
    checkImage([...flags, 'edit', '--image', sourceUrl, '--size', '1K'], env);
  }
  const input = { messages: [{ role: 'user', content: [{ image: sourceUrl }, { text: 'edit' }] }] };
  const editRequest = (model) =>
    JSON.stringify({ model, input, parameters: { size: '1024*1024' } });
  assert.equal(JSON.parse(run([...image, 'draw'], 2)).error.code, 'AUTH_REQUIRED');
  writeFileSync(join(home, 'removed.json'), editRequest('wan2.7-image'));
  for (const args of [
    ['edit', '--image', 'local.png', '--model', 'z-image-turbo'],
    ['--request', '@removed.json', '--model', 'qwen-image-3.0-pro'],
  ]) {
    const error = JSON.parse(run([...image, ...args], 4)).error;
    assert.equal(error.code, 'INVALID_ARGUMENT');
    assert.match(error.message, /Qwen Image/);
  }
  checkImage([...image, '--request', editRequest('qwen-image-3.0')], {
    ...key,
    SMOKE_IMAGE_MODEL: 'qwen-image-3.0',
  });
  for (const model of ['wan2.7-image-pro', 'wanx-v1', 'z-image-turbo', 'qwen-image-unknown']) {
    for (const args of [
      ['draw', '--model', model],
      ['--request', editRequest(model)],
    ]) {
      assert.equal(JSON.parse(run([...image, ...args], 4, key)).error.code, 'INVALID_ARGUMENT');
    }
  }
  assert.equal(
    JSON.parse(run([...image, 'edit', '--image', 'local.png', '--size', '4K'], 4, key)).error.code,
    'INVALID_ARGUMENT',
  );
  const video = [
    'video',
    'generate',
    'pan',
    '--model',
    'happywan',
    '--duration',
    '5',
    '--resolution',
    '720p',
    '--format',
    'json',
  ];
  const remote = 'https://mock.test/source.png?signature=a%2Fb&version=2';
  for (const source of ['local.png', remote]) {
    const plan = {
      QIANWEN_API_KEY: 'sk-sp-offline-test',
      // Leave a lower-priority pay-as-you-go key available to catch unintended fallback.
      DASHSCOPE_API_KEY: key.QIANWEN_API_KEY,
      SMOKE_PLAN_IMAGE: source === remote ? remote : `data:image/png;base64,${png}`,
    };
    const vision = [...chat, '--model', 'qwen3.8-flash', '--image', source];
    assert.equal(JSON.parse(run(vision, 0, plan)).data.content, 'hello');
    checkImage([...image, 'edit', '--image', source], plan);
    const submitted = JSON.parse(run([...video, '--first-frame', source, '--no-wait'], 0, plan));
    assert.equal(submitted.data.task_id, 'video-1');
    assert.equal(submitted.data.task_status, 'PENDING');
    if (source === 'local.png') {
      for (const model of ['qwen-image-2.0-pro', 'qwen-image-2.0']) {
        checkImage([...image, 'edit', '--model', model, '--image', source], {
          ...plan,
          SMOKE_IMAGE_MODEL: model,
        });
      }
      const errorText = run([...image, 'edit', '--image', source], 1, {
        ...plan,
        SMOKE_REJECT_IMAGE: 'yes',
      });
      assert.equal(JSON.parse(errorText).error.code, 'InvalidParameter');
      assert.ok(!errorText.includes(png), 'Upstream errors should not expose the input image');
    }
  }
  const first = JSON.parse(run([...video, '--request', '{"parameters":{"audio":false}}'], 0, key));
  const getVideo = ['task', 'get', first.data.task_id, '--format', 'json'];
  const later = JSON.parse(run(getVideo, 0, key));
  assert.deepEqual(first.meta.usage, {
    duration: 5,
    input_video_duration: 0,
    output_video_duration: 5,
    fps: 24,
    SR: 720,
  });
  assert.deepEqual(later.meta.usage, first.meta.usage);
  assert.equal(first.data.path, undefined);
  assert.equal(later.data.path, 'video.mp4');
  assert.equal(readFileSync(join(home, later.data.path), 'utf8'), 'video result');
  for (const { data } of [first, later]) {
    assert.equal(data.last_frame_url, undefined);
    assert.equal(data.last_frame_path, undefined);
  }
  const missing = JSON.parse(run([...getVideo, '--save-last-frame', 'missing.jpg'], 1, key));
  assert.equal(missing.error.code, 'LAST_FRAME_UNAVAILABLE');
  assert.equal(existsSync(join(home, 'missing.jpg')), false);
  // A 1×1 grayscale JPEG.
  const jpeg =
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=';
  writeFileSync(join(home, 'sample.jpg'), jpeg, 'base64');
  const frameOnly = JSON.parse(run([...video, '--save-last-frame', 'only'], 0, key));
  checkFrame(frameOnly.data, 'only.jpg');
  const both = JSON.parse(
    run([...video, '--save-last-frame', 'both.jpg', '--out', 'both.mp4'], 0, key),
  );
  checkFrame(both.data, 'both.jpg', 'both.mp4');
  // A native request may expose the frame URL without asking for a local copy.
  const nativeFrame = JSON.parse(
    run([...video, '--request', '{"parameters":{"return_last_frame":true}}'], 0, key),
  );
  checkFrame(nativeFrame.data);
  const saveFrame = ['--save-last-frame', 'later.jpg'];
  const pending = JSON.parse(run([...video, ...saveFrame, '--no-wait'], 0, key));
  assert.equal(pending.data.task_id, 'frame-1');
  assert.equal(pending.data.task_status, 'PENDING');
  assert.equal(pending.data.last_frame_path, undefined);
  assert.equal(existsSync(join(home, 'later.jpg')), false);
  const getFrame = ['task', 'get', pending.data.task_id, '--format', 'json'];
  const retrieved = JSON.parse(run([...getFrame, ...saveFrame], 0, key));
  checkFrame(retrieved.data, 'later.jpg');
  const retrievedBoth = JSON.parse(
    run([...getFrame, '--save-last-frame', 'saved.jpeg', '--out', 'later.mp4'], 0, key),
  );
  checkFrame(retrievedBoth.data, 'saved.jpeg', 'later.mp4');
  const mov = JSON.parse(
    run([...video, '--output-format', 'mov', '--no-audio', '--out', 'direct'], 0, key),
  );
  const queried = JSON.parse(
    run(['task', 'get', mov.data.task_id, '--out', 'queried', '--format', 'json'], 0, key),
  );
  for (const [result, name] of [
    [mov, 'direct.mov'],
    [queried, 'queried.mov'],
  ]) {
    assert.equal(result.data.path, name);
    assert.equal(readFileSync(join(home, name), 'utf8'), 'mov result');
  }
  assert.equal(
    JSON.parse(run([...video, '--request', '{"parameters":{"duration":10}}'], 4, key)).error.code,
    'PARAM_LAYER_CONFLICT',
  );
  assert.equal(JSON.parse(run(['auth', 'status', '--format', 'json'])).authenticated, false);
  for (const step of ['init', 'validate', 'install']) run(['plugin', step, './hello-demo']);
  assert.equal(JSON.parse(run(['hello-demo', 'hello', 'Alice', '--format', 'json'])).name, 'Alice');
  run(['plugin', 'uninstall', 'hello-demo']);
  assert.deepEqual(JSON.parse(run(['plugin', 'list', '--format', 'json'])).plugins, []);
  console.log(
    'Passed offline chat, streaming, Qwen Image generation, editing and model validation, Token Plan images, pay-as-you-go uploads, video usage, last frame downloads, quiet mode, auth status and plugin lifecycle.',
  );
} finally {
  rmSync(home, { force: true, recursive: true });
}

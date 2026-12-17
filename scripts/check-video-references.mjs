// Exercise the built CLI with synthetic media, isolated credentials and a fetch mock.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../dist/bin/qianwenai.js', import.meta.url));
const mock = new URL('./mock-video-references.mjs', import.meta.url).href;
const home = mkdtempSync(join(tmpdir(), 'qianwenai-video-check-'));
const log = join(home, 'requests.jsonl');
const happy = 'happywan';
const happyPrime = 'happywan-prime';
const wan = 'wan3.0-video';
const wanPrime = 'wan3.0-video-prime';

function run(args, { plan = false, error, model = happy, uploads = [] } = {}) {
  writeFileSync(log, '');
  const cli = ['video', 'generate', ...args, '--format', 'json', '--no-wait'];
  const result = spawnSync(process.execPath, ['--import', mock, entry, ...cli], {
    cwd: home,
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: home, // No external probes or credential helpers.
      QIANWEN_KEYRING: 'no',
      QIANWEN_API_KEY: plan ? 'sk-sp-offline-test' : 'sk-offline-test',
    },
    encoding: 'utf8',
    timeout: 10_000,
  });
  const calls = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const context = `${args.join(' ')}\n${result.stderr || result.error?.message || ''}`;
  if (error) {
    assert.deepEqual(calls, [], context);
    assert.equal(result.status, error === 'UNKNOWN_OPTION' ? 1 : 4, context);
    const failure = JSON.parse(result.stderr).error;
    assert.equal(failure.code, error, context);
    return failure;
  }

  assert.equal(result.status, 0, context);
  assert.equal(JSON.parse(result.stdout).data.task_id, 'video-1', context);
  const { body, resolve } = calls.pop();
  assert.deepEqual(calls, [
    ...uploads.flatMap((name) => ['/api/v1/uploads', model, '/upload', name]),
    '/api/v1/services/aigc/video-generation/video-synthesis',
  ]);
  assert.equal(resolve, uploads.length ? 'enable' : null);
  assert.equal(body.model, model);
  assert.equal(Object.hasOwn(body.parameters, 'seed'), false, context);
  return body;
}

function checkParameters(model, flags, expected) {
  const args = ['pan', '--model', model, ...flags];
  assert.deepEqual(run(args, { model }).parameters, expected, args.join(' '));
}

const request = (parameters) => ['--request', JSON.stringify({ parameters })];

try {
  // Format signatures suffice for the CLI's local preflight. No media is actually decoded.
  const files = {
    'a.png': '\x89PNG\r\n\x1a\n',
    'b.jpg': '\xff\xd8\xff\xe0',
    'clip.mp4': '\0\0\0\x18ftypisom',
    'voice.mp3': 'ID3',
    'story.md': '# Story',
  };
  for (const [file, bytes] of Object.entries(files))
    writeFileSync(join(home, file), bytes, 'latin1');
  const inline = (file, mime) =>
    `data:${mime};base64,${Buffer.from(files[file], 'latin1').toString('base64')}`;
  const image = ['--ref-image', 'a.png'];
  const audio = ['--ref-audio', 'voice.mp3'];
  const video = ['--ref-video', 'clip.mp4'];
  const doc = ['--ref-file', 'story.md'];
  const link = ['--ref-link', 'https://mock.test/story?q=a%2Fb'];
  const frames = ['--first-frame', 'a.png', '--last-frame', 'b.jpg'];
  const saveFrame = ['--save-last-frame', 'end.jpg'];
  const mixed = run(['pan', ...image, '--ref-image', 'b.jpg', ...video, ...audio], {
    uploads: ['a.png', 'b.jpg', 'clip.mp4', 'voice.mp3'],
  });
  assert.deepEqual(mixed.input, {
    prompt: 'pan',
    media: [
      { type: 'reference_image', url: 'oss://tmp/a.png' },
      { type: 'reference_image', url: 'oss://tmp/b.jpg' },
      { type: 'reference_video', url: 'oss://tmp/clip.mp4' },
      { type: 'reference_audio', url: 'oss://tmp/voice.mp3' },
    ],
  });
  assert.deepEqual(mixed.parameters, { reference_task_type: 'reference' });

  assert.deepEqual(run(frames, { uploads: ['a.png', 'b.jpg'] }).input.media, [
    { type: 'first_frame', url: 'oss://tmp/a.png' },
    { type: 'last_frame', url: 'oss://tmp/b.jpg' },
  ]);
  assert.deepEqual(run(frames, { plan: true }).input.media, [
    { type: 'first_frame', url: inline('a.png', 'image/png') },
    { type: 'last_frame', url: inline('b.jpg', 'image/jpeg') },
  ]);
  const plan = run([...image, ...audio], { plan: true });
  assert.deepEqual(plan.parameters, { reference_task_type: 'reference' });
  assert.deepEqual(plan.input.media, [
    { type: 'reference_image', url: inline('a.png', 'image/png') },
    { type: 'reference_audio', url: inline('voice.mp3', 'audio/mpeg') },
  ]);

  // Neither automatic model selection nor document references should set any switches.
  for (const model of [wan, wanPrime]) {
    const flags = model === wan ? [] : ['--model', model];
    const file = run([...flags, ...doc], { model, uploads: ['story.md'] });
    assert.deepEqual(file.input.media, [{ type: 'file', url: 'oss://tmp/story.md' }]);
    assert.deepEqual(file.parameters, {}, model);
    const page = run([...flags, ...link], { model, plan: true });
    assert.deepEqual(page.input.media, [{ type: 'link', url: link[1] }]);
    assert.deepEqual(page.parameters, {}, model);
  }
  const extended = run([...doc, '--prompt-extend'], { model: wan, uploads: ['story.md'] });
  assert.deepEqual(extended.parameters, { prompt_extend: true });
  checkParameters(wanPrime, [...link, ...request({ duration: 5 })], { duration: 5 });
  const native = { input: { media: [{ type: 'file', url: 'https://mock.test/story.md' }] } };
  const raw = run(['--request', JSON.stringify(native)], { model: wan });
  assert.deepEqual(raw.input, native.input);
  assert.deepEqual(raw.parameters, {});

  const url = 'https://mock.test/clip.mp4';
  const first = 'https://mock.test/start.jpg';
  for (const model of [happy, wan, happyPrime, wanPrime]) {
    const isHappy = model.startsWith(happy);
    checkParameters(model, [], {});
    const still = run(['--model', model, '--first-frame', first], { model });
    assert.deepEqual(still.input.media, [{ type: 'first_frame', url: first }]);
    assert.deepEqual(still.parameters, {}, model);
    if (isHappy) {
      checkParameters(model, saveFrame, { return_last_frame: true });
    } else {
      run(['--model', model, ...image, ...saveFrame], { error: 'INVALID_ARGUMENT' });
      const failure = run(['--model', model, '--last-frame', 'b.jpg'], {
        error: 'INVALID_ARGUMENT',
      });
      assert.match(failure.message, /--last-frame.*--first-frame/);
    }
    for (const [mode, intent] of [
      ['edit', '编辑视频'],
      ['extend', '延长视频'],
    ]) {
      const body = run(['pan', '--model', model, '--mode', mode, '--ref-video', url], { model });
      assert.deepEqual(body.input.media, [{ type: 'reference_video', url }]);
      assert.equal(body.input.prompt, isHappy ? 'pan' : `${intent}，pan`);
      assert.deepEqual(body.parameters, {
        duration: -1,
        ratio: 'adaptive',
        ...(isHappy && { reference_task_type: mode }),
      });
    }
  }

  // Test the submitted JSON, including explicit false and unrelated native fields.
  for (const [model, ratio] of [
    [happy, '21:9'],
    [happyPrime, '16:9'],
    [wan, '4:3'],
    [wanPrime, '3:4'],
  ]) {
    checkParameters(model, ['--ratio', ratio, '--no-audio', '--watermark'], {
      ratio,
      audio: false,
      watermark: true,
    });
  }
  checkParameters(
    happy,
    [
      '--ratio',
      '1:1',
      '--dynamic-range',
      'sdr',
      '--output-format',
      'mov',
      '--audio',
      '--no-watermark',
      ...request({ duration: 5, return_last_frame: true }),
    ],
    {
      ratio: '1:1',
      dynamic_range: 'sdr',
      output_format: 'mov',
      audio: true,
      watermark: false,
      duration: 5,
      return_last_frame: true,
    },
  );
  const fourK = ['--resolution', '4K'];
  for (const ratio of ['UHD', 'DCI']) {
    checkParameters(
      happyPrime,
      [...fourK, '--ratio', ratio, '--dynamic-range', 'hdr', '--output-format', 'mp4'],
      {
        resolution: '4K',
        ratio,
        dynamic_range: 'hdr',
        output_format: 'mp4',
      },
    );
  }
  checkParameters(wan, ['--ratio', '9:16', '--no-prompt-extend', ...request({ audio: false })], {
    ratio: '9:16',
    audio: false,
    prompt_extend: false,
  });
  checkParameters(wanPrime, ['--ratio', 'adaptive', '--prompt-extend'], {
    ratio: 'adaptive',
    prompt_extend: true,
  });

  // A native field conflicts even when both sources set it to the same falsy value.
  for (const [model, key, value, ...flags] of [
    [happy, 'ratio', '4:3', '--ratio', '16:9'],
    [happy, 'audio', false, '--no-audio'],
    [happyPrime, 'watermark', false, '--no-watermark'],
    [happyPrime, 'dynamic_range', 'sdr', '--dynamic-range', 'sdr'],
    [happy, 'output_format', 'mp4', '--output-format', 'mov'],
    [happy, 'return_last_frame', true, ...saveFrame],
    [happyPrime, 'return_last_frame', false, ...saveFrame],
    [wanPrime, 'prompt_extend', false, '--no-prompt-extend'],
  ]) {
    const args = ['--model', model, ...image, ...flags, ...request({ [key]: value })];
    const failure = run(args, { error: 'PARAM_LAYER_CONFLICT' });
    assert.ok(failure.message.includes(`parameters.${key}`), failure.message);
  }

  // Each invalid option is paired with local media. run() rejects even an upload policy request.
  for (const args of [
    ['--ratio', '5:4'],
    ['--dynamic-range', 'auto'],
    ['--output-format', 'avi'],
    ['--save-last-frame', 'end.png'],
    ['--model', happyPrime, '--no-prompt-extend'],
    ['--model', wan, '--dynamic-range', 'sdr'],
    ['--model', wanPrime, '--output-format', 'mp4'],
    ['--model', happyPrime, '--dynamic-range', 'hdr', '--resolution', '1080P'],
    ['--model', happyPrime, ...fourK, '--output-format', 'mov'],
    ['--model', happyPrime, '--ratio', 'UHD'],
    ['--model', happyPrime, '--ratio', 'DCI', '--resolution', '1080P'],
    [...doc, '--no-prompt-extend'],
    [...doc, ...saveFrame],
    [...link, '--no-prompt-extend'],
    ['--model', wanPrime, ...doc, ...request({ prompt_extend: false })],
  ])
    run([...image, ...args], { error: 'INVALID_ARGUMENT' });
  for (const model of [happy, wan, wanPrime])
    run([...image, '--model', model, ...fourK], { error: 'INVALID_ARGUMENT' });
  for (const ratio of ['UHD', 'DCI'])
    run([...frames, '--model', happyPrime, ...fourK, '--ratio', ratio], {
      error: 'INVALID_ARGUMENT',
    });

  run(['pan', '--image', 'a.png'], { error: 'UNKNOWN_OPTION' });
  run(['pan', '--model', wan, '--seed', '0'], { error: 'UNKNOWN_OPTION' });
  for (const args of [
    [...frames, ...image],
    ['--first-frame', 'a.png', '--first-frame', 'b.jpg'],
    ['--model', happy, ...doc],
    ['--model', 'happyhorse-1.1-r2v', ...image],
    ['--model', 'wan2.7-r2v', ...video],
    [...doc, ...link],
    ['--model', wan, ...Array(11).fill(image).flat()],
    ['pan', '--mode', 'extend', ...video, ...image],
    ['pan', '--mode', 'edit', ...video, '--ratio', '16:9'],
    ['pan', '--mode', 'extend', ...video, '--ratio', '9:16'],
  ])
    run(args, { error: 'INVALID_ARGUMENT' });
  run([...image, '--request', '{"input":{"prompt":"pan"}}'], { error: 'PARAM_LAYER_CONFLICT' });
  run([...image, ...video], { plan: true, error: 'LOCAL_UPLOAD_UNSUPPORTED' });
  truncateSync(join(home, 'voice.mp3'), 15 * 1024 * 1024 + 1);
  run([...image, ...audio], { error: 'FILE_TOO_LARGE' });
  console.log(
    'Passed offline video parameter, reference, upload, Token Plan, mode and validation checks.',
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}

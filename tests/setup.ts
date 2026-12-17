import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// A user's output format, credentials and installed plugins must not influence
// a test. Each test file has its own home, even when suites run concurrently.
const home = mkdtempSync(join(tmpdir(), 'qianwenai-test-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.QIANWEN_KEYRING = 'no';
delete process.env.QIANWEN_API_KEY;
delete process.env.DASHSCOPE_API_KEY;
afterAll(() => rmSync(home, { recursive: true, force: true }));

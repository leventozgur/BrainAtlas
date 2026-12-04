// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { captureMode, defaultConfig, setConfigValue, validateConfig } from '../../packages/core/src/config/index.mjs';

const withCapture = (capture) => ({ ...defaultConfig('lite'), capture });

test('capture is optional and is not written by defaultConfig', () => {
  const cfg = defaultConfig('lite');
  assert.equal(Object.hasOwn(cfg, 'capture'), false);
  assert.equal(validateConfig(cfg).ok, true);
});

test('capture accepts ask and auto in every profile and rejects other values', () => {
  for (const profile of ['lite', 'full', 'custom']) {
    for (const capture of ['ask', 'auto']) {
      const cfg = { ...defaultConfig(profile), capture };
      assert.equal(validateConfig(cfg).ok, true, `${profile}/${capture}`);
    }
    const invalid = { ...defaultConfig(profile), capture: 'maybe' };
    const result = validateConfig(invalid);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.path === 'capture'));
  }
  for (const capture of ['never', '', 1, null, true, []]) {
    const result = validateConfig(withCapture(capture));
    assert.equal(result.ok, false, JSON.stringify(capture));
    assert.ok(result.errors.some((error) => error.path === 'capture'));
  }
});

test('setConfigValue writes capture and rejects an unknown mode', () => {
  for (const profile of ['lite', 'full', 'custom']) {
    const cfg = setConfigValue(defaultConfig(profile), 'capture', 'auto');
    assert.equal(cfg.capture, 'auto');
    assert.equal(validateConfig(cfg).ok, true);
    assert.equal(setConfigValue(cfg, 'capture', 'ask').capture, 'ask');
  }
  assert.throws(() => setConfigValue(defaultConfig('lite'), 'capture', 'maybe'), {
    code: 'E_CONFIG_INVALID',
  });
});

test('captureMode returns auto only for an explicit auto value', () => {
  assert.equal(captureMode({ capture: 'auto' }), 'auto');
  assert.equal(captureMode({ capture: 'ask' }), 'ask');
  assert.equal(captureMode({}), 'ask');
  assert.equal(captureMode({ capture: 'maybe' }), 'ask');
  assert.equal(captureMode({ capture: undefined }), 'ask');
  assert.equal(captureMode(undefined), 'ask');
  assert.equal(captureMode(null), 'ask');
});

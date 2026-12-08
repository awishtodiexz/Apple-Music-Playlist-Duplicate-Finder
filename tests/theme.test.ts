import assert from 'node:assert/strict';
import test from 'node:test';
import { isThemePreference } from '../src/theme';

test('only known theme values are accepted', () => {
  for (const value of ['auto', 'light', 'dark']) {
    assert.equal(isThemePreference(value), true);
  }
  for (const value of ['Auto', 'system', '', null, undefined, 0]) {
    assert.equal(isThemePreference(value), false);
  }
});

import assert from 'node:assert/strict';
import type { Described, Display } from '../src/core.ts';

/** The display, which must be described. */
export function shown(display: Display): Described {
  assert.ok(display.described, `not described: ${'not_described' in display && display.not_described}`);
  return display;
}

/** Why a display is raw, which it must be. */
export function reason(display: Display): string {
  assert.ok(!display.described, 'it should not be described');
  return display.not_described;
}

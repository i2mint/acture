/// <reference lib="dom" />

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { z } from 'zod';
import { createRegistry, defineCommand, ok } from 'acture';
import { bindHotkeys, collectBindings, isCharacterKeyBinding } from './bind.js';

function pressKey(target: Window | HTMLElement, key: string, modifiers: {
  meta?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
} = {}): void {
  const event = new KeyboardEvent('keydown', {
    key,
    metaKey: modifiers.meta ?? false,
    ctrlKey: modifiers.ctrl ?? false,
    altKey: modifiers.alt ?? false,
    shiftKey: modifiers.shift ?? false,
    bubbles: true,
    cancelable: true,
  });
  (target as EventTarget).dispatchEvent(event);
}

describe('acture-hotkeys', () => {
  beforeEach(() => {
    // jsdom defaults to 'Linux' navigator.platform — tinykeys treats
    // non-Mac as Ctrl for $mod, which is what we want for these tests.
  });

  describe('collectBindings', () => {
    it('produces one entry per (key, command) pair, preserving insertion order', () => {
      const registry = createRegistry();
      registry.register(
        defineCommand({
          id: 'a',
          title: 'A',
          keybinding: 'g',
          execute: () => ok(undefined),
        }),
      );
      registry.register(
        defineCommand({
          id: 'b',
          title: 'B',
          keybinding: 'g',
          when: 'editor.focused',
          execute: () => ok(undefined),
        }),
      );

      const table = collectBindings(registry);
      expect(table.size).toBe(1);
      const descriptors = table.get('g')!;
      expect(descriptors.map((d) => d.commandId)).toEqual(['a', 'b']);
    });

    it('skips commands without a keybinding', () => {
      const registry = createRegistry();
      registry.register(
        defineCommand({ id: 'noKb', title: 'No kb', execute: () => ok(undefined) }),
      );
      expect(collectBindings(registry).size).toBe(0);
    });

    it('expands a string-array keybinding into one entry per binding', () => {
      const registry = createRegistry();
      registry.register(
        defineCommand({
          id: 'multi',
          title: 'Multi',
          keybinding: ['$mod+k', '$mod+p'],
          execute: () => ok(undefined),
        }),
      );
      const table = collectBindings(registry);
      expect(table.has('$mod+k')).toBe(true);
      expect(table.has('$mod+p')).toBe(true);
    });
  });

  describe('bindHotkeys — dispatch behavior', () => {
    it('dispatches the command on key match', async () => {
      const registry = createRegistry();
      const execute = vi.fn(() => ok({ done: true }));
      registry.register(
        defineCommand({
          id: 'app.toggle',
          title: 'Toggle',
          keybinding: 'g',
          execute,
        }),
      );

      const stop = bindHotkeys(registry, { target: window });
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execute).toHaveBeenCalledTimes(1);
      stop();
    });

    it('first-registered-wins under matching context', async () => {
      const registry = createRegistry();
      const execFirst = vi.fn(() => ok('first'));
      const execSecond = vi.fn(() => ok('second'));
      // First wins by registration order when its when-clause passes.
      registry.register(
        defineCommand({
          id: 'first',
          title: 'First',
          keybinding: 'g',
          when: 'mode == "edit"',
          execute: execFirst,
        }),
      );
      registry.register(
        defineCommand({
          id: 'second',
          title: 'Second',
          keybinding: 'g',
          when: 'mode == "view"',
          execute: execSecond,
        }),
      );

      let mode = 'edit';
      const stop = bindHotkeys(registry, {
        target: window,
        contextProvider: () => ({ mode }),
      });
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execFirst).toHaveBeenCalledTimes(1);
      expect(execSecond).not.toHaveBeenCalled();

      mode = 'view';
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execSecond).toHaveBeenCalledTimes(1);
      stop();
    });

    it('ignores hotkeys while typing in an input by default', async () => {
      const registry = createRegistry();
      const execute = vi.fn(() => ok(undefined));
      registry.register(
        defineCommand({
          id: 'cmd',
          title: 'C',
          keybinding: 'g',
          execute,
        }),
      );
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      const stop = bindHotkeys(registry, { target: window });
      pressKey(input, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execute).not.toHaveBeenCalled();
      stop();
      input.remove();
    });

    it('a throwing when-clause does not crash the handler — a fallback candidate still fires', async () => {
      const registry = createRegistry();
      const execFallback = vi.fn(() => ok(undefined));
      // First candidate: a function when-clause that throws (reads a ctx slice
      // that isn't populated). Must not swallow the fallback below.
      registry.register(
        defineCommand({
          id: 'thrower',
          title: 'T',
          keybinding: 'g',
          when: (ctx: { editor?: { focused?: boolean } }) => ctx.editor!.focused!,
          execute: () => ok(undefined),
        }),
      );
      registry.register(
        defineCommand({ id: 'fallback', title: 'F', keybinding: 'g', execute: execFallback }),
      );
      const stop = bindHotkeys(registry, { target: window, contextProvider: () => ({}) });
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execFallback).toHaveBeenCalledTimes(1);
      stop();
    });

    it('ignores hotkeys while typing in a shadow-DOM input (composedPath retargeting)', async () => {
      const registry = createRegistry();
      const execute = vi.fn(() => ok(undefined));
      registry.register(
        defineCommand({ id: 'cmd', title: 'C', keybinding: 'g', execute }),
      );
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = host.attachShadow({ mode: 'open' });
      const input = document.createElement('input');
      root.appendChild(input);
      const stop = bindHotkeys(registry, { target: window });
      // composed: true so the event crosses the shadow boundary to the window
      // listener; event.target retargets to the host, but composedPath()[0] is
      // the real inner <input> — which DEFAULT_IGNORE must detect.
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'g', bubbles: true, composed: true, cancelable: true }),
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(execute).not.toHaveBeenCalled();
      stop();
      host.remove();
    });

    it('rebinds on commandsChanged when a new keybinding is registered', async () => {
      const registry = createRegistry();
      const stop = bindHotkeys(registry, { target: window });
      const execute = vi.fn(() => ok(undefined));
      // Register AFTER bindHotkeys — the rebind path is exercised.
      registry.register(
        defineCommand({
          id: 'late',
          title: 'L',
          keybinding: 'h',
          execute,
        }),
      );
      pressKey(window, 'h');
      await new Promise((r) => setTimeout(r, 0));
      expect(execute).toHaveBeenCalledTimes(1);
      stop();
    });

    it('does not dispatch parameterized commands (no params from a hotkey)', async () => {
      // The dispatcher will reject because Zod validation fails on
      // undefined input; the test asserts the result shape is err.
      const registry = createRegistry();
      registry.register(
        defineCommand({
          id: 'app.set',
          title: 'Set',
          keybinding: 'p',
          params: z.object({ value: z.string() }),
          execute: (p) => ok(p),
        }),
      );
      const onDispatched = vi.fn();
      const stop = bindHotkeys(registry, { target: window, onDispatched });
      pressKey(window, 'p');
      await new Promise((r) => setTimeout(r, 0));
      expect(onDispatched).toHaveBeenCalledTimes(1);
      const [, result] = onDispatched.mock.calls[0]!;
      expect(result.ok).toBe(false);
      stop();
    });

    it('stop() unbinds everything', async () => {
      const registry = createRegistry();
      const execute = vi.fn(() => ok(undefined));
      registry.register(
        defineCommand({ id: 'x', title: 'X', keybinding: 'g', execute }),
      );
      const stop = bindHotkeys(registry, { target: window });
      stop();
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(execute).not.toHaveBeenCalled();
    });
  });

  describe('WCAG 2.1.4 character-key switch', () => {
    it('classifies character-key bindings', () => {
      for (const kb of ['g', 'g i', '?', 'Shift+KeyG', 'Digit1', 'Slash']) {
        expect(isCharacterKeyBinding(kb), kb).toBe(true);
      }
      for (const kb of ['$mod+k', 'Control+g', 'Alt+x', 'Escape', 'F1', 'g $mod+i', 'ArrowDown']) {
        expect(isCharacterKeyBinding(kb), kb).toBe(false);
      }
    });

    it('leaves character keys alone when the switch is off, live', async () => {
      const registry = createRegistry();
      const single = vi.fn(() => ok(1));
      const modified = vi.fn(() => ok(2));
      registry.register(defineCommand({ id: 'a', title: 'A', keybinding: 'g', execute: single }));
      registry.register(defineCommand({ id: 'b', title: 'B', keybinding: 'Control+h', execute: modified }));
      let on = false;
      const stop = bindHotkeys(registry, { target: window, characterKeyShortcuts: () => on });
      pressKey(window, 'g');
      pressKey(window, 'h', { ctrl: true });
      await new Promise((r) => setTimeout(r, 0));
      expect(single).not.toHaveBeenCalled();
      expect(modified).toHaveBeenCalledTimes(1);
      on = true; // the user flips the setting; no rebind needed
      pressKey(window, 'g');
      await new Promise((r) => setTimeout(r, 0));
      expect(single).toHaveBeenCalledTimes(1);
      stop();
    });
  });
});

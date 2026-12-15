import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { WebSocket } from 'ws';
import { TerminalManager } from '../src/terminal.js';

class Viewer extends EventEmitter {
  readyState = 1;
  output: string[] = [];
  send(frame: string) {
    this.output.push(JSON.parse(frame).data);
  }
  resize(cols: number) {
    this.emit('message', Buffer.from(JSON.stringify({ type: 'resize', cols, rows: 30 })));
  }
}

test('same-size tmux viewers get independent initial paints and never replay status fragments', async (t) => {
  const pty = createRequire(import.meta.url)('node-pty');
  const clients: EventEmitter[] = [];
  const spawn = t.mock.method(pty, 'spawn', () => {
    const events = new EventEmitter();
    clients.push(events);
    return {
      onData: (fn: (data: string) => void) => events.on('data', fn),
      onExit: (fn: () => void) => events.on('exit', fn),
      resize: (cols: number) => events.emit('resize', cols),
      kill: () => events.emit('kill'),
    };
  });
  const manager = new TerminalManager();
  const first = new Viewer();
  const second = new Viewer();
  await manager.attachGlobalTmux(first as unknown as WebSocket);
  assert.equal(clients.length, 0);
  first.resize(130);
  clients[0].emit('data', '%   18% ');
  await manager.attachGlobalTmux(second as unknown as WebSocket);
  second.resize(130);
  assert.deepEqual(second.output, []);
  assert.equal(spawn.mock.callCount(), 2);
  for (const { arguments: [cmd, args, opts] } of spawn.mock.calls) {
    assert.equal(cmd, 'tmux');
    assert.deepEqual(args, ['new-session', '-A', '-s', 'niu-hub']);
    assert.deepEqual([opts.cols, opts.rows], [130, 30]);
  }
  clients[1].emit('data', '\x1b[2J> pwd');
  assert.deepEqual(first.output, ['%   18% ']);
  const killed = t.mock.fn();
  clients[0].on('kill', killed);
  first.emit('close');
  assert.equal(killed.mock.callCount(), 1);
  const resized = t.mock.fn();
  clients[1].on('resize', resized);
  second.resize(140);
  assert.equal(resized.mock.calls[0].arguments[0], 140);
  clients[1].emit('data', ' live');
  assert.deepEqual(second.output, ['\x1b[2J> pwd', ' live']);
});

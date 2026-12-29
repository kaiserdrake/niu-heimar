// Codex launches this transport outside its workspace-write shell. Only the hub
// authenticates agents and dispatches tools. Never print headers or vault URLs.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { request } from 'node:http';

const [dir, endpoint] = process.argv.slice(2);
async function header() {
  // hc assigns a terminal address after the process has already started.
  for (let attempt = 0; ; attempt++) {
    try { return (await readFile(path.join(dir, 'agent.header'), 'utf8')).trim(); }
    catch (err) {
      if (err.code !== 'ENOENT' || attempt >= 150) throw err;
      await delay(50);
    }
  }
}

// The hub bounds each RPC after it leaves the queue. Use the local HTTP
// socket directly so a fetch headers deadline cannot expire mid-queue.
function post(url, headers, line) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers, agent: false }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        if (response.statusCode >= 200 && response.statusCode < 300) resolve(body);
        else reject(new Error());
      });
    });
    req.on('error', reject);
    req.end(line);
  });
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let id;
  try {
    const packet = JSON.parse(line);
    id = packet.id;
    const headers = { 'Content-Type': 'application/json' };
    let url = endpoint;
    if (endpoint === 'vault') {
      const config = JSON.parse(await readFile(path.join(dir, 'builtins.json'), 'utf8'));
      // Agents launched before the rename have the old key.
      url = (config.mcpServers['vault-mcp'] ?? config.mcpServers['obsidian-vault-mcp']).url;
    } else {
      headers['x-niu-agent-token'] = (await header()).replace(/^x-niu-agent-token:\s*/i, '');
    }
    const body = await post(url, headers, line);
    if (id !== undefined) console.log(JSON.stringify(JSON.parse(body)));
  } catch {
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id,
      error: { code: -32603, message: 'Hub MCP unavailable or access revoked' } }));
  }
}

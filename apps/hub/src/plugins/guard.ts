// Removes WebRTC before plugin code runs. Chromium ignores the CSP "webrtc" directive, so without
// this a sandboxed frame can send UDP to any address.
//
// A guard in the entry page is not enough: a plugin can create `srcdoc` child frames, which get
// fresh globals. But the asset policy allows no inline script, eval, blob: or data: script, so all
// plugin code arrives as a JavaScript file from this route. Every such response is prefixed here.
//
// The prefix must not use any name the file can redeclare (its function declarations are hoisted
// above the prefix), and each form fails closed if the browser loads the file the other way:
//   - no Origin header (classic script): the global is `this`; as a module `this` is undefined.
//   - Origin header (module): an import, evaluated in its own scope before the module; in a classic
//     script it is a syntax error. So a classic script with `crossorigin` does not run.
//
// Tested in headless Chromium only. A later browser feature that runs script without a package
// file, or another way to send packets, would not be covered.

/** Served by the asset route itself; a package file of this name is never read. */
export const GUARD_FILE = '__9hub_guard.js';

const NAMES = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCIceTransport', 'RTCIceGatherer'];
const remove = (global: string) => NAMES.map(name => `delete ${global}.${name};`).join('');
const survived = (global: string) => NAMES.map(name => `"${name}" in ${global}`).join('||');

export const GUARD_MODULE =
  `if(typeof window==="object"){${remove('window')}if(${survived('window')})throw new Error("WebRTC is not removable")}\n`;

const CLASSIC = `;(function(g){"use strict";${remove('g')}if(${survived('g')})throw 0})(this);`;

/** A "use strict" directive, which only counts as the first statement of a file. */
const STRICT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(["'])use strict\1/;

/** One line, so that line numbers in the file stay as they were. */
export function guardScript(source: Buffer, module: boolean, guardUrl: string): Buffer {
  const code = source[0] === 0xef && source[1] === 0xbb && source[2] === 0xbf ? source.subarray(3) : source;
  const prefix = module
    ? `import${JSON.stringify(guardUrl)};`
    : (STRICT.test(code.subarray(0, 4096).toString('utf8')) ? '"use strict";' : '') + CLASSIC;
  return Buffer.concat([Buffer.from(prefix), code]);
}

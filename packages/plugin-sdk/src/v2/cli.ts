#!/usr/bin/env node
import { checkPluginDirectory, packPlugin } from './pack.js';

const usage = 'Usage: 9hub-plugin check <folder>\n       9hub-plugin pack <folder> [--out <folder>]';
const [command, directory, ...rest] = process.argv.slice(2);

try {
  if (command === 'check' && directory && !rest.length) {
    const { manifest, files } = await checkPluginDirectory(directory);
    console.log(`${manifest.id} ${manifest.version}: ${files.length} files, OK`);
  } else if (command === 'pack' && directory && (!rest.length || rest.length === 2 && rest[0] === '--out')) {
    const { file, sha256, files } = await packPlugin(directory, { outDir: rest[1] });
    console.log(`${file}\n${files.length} files\nsha256 ${sha256}`);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

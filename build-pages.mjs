// Stage only browser assets. Never publish the repository root or stale files.
import {copyFileSync, lstatSync, mkdirSync, readFileSync} from 'node:fs';
import simulator from './app.js';
import {join} from 'node:path';

const files = [
  'index.html', 'styles.css', 'cinema.js', 'live-bulletins.js', 'app.js', 'config.json',
];

const config = JSON.parse(readFileSync('config.json', 'utf8'));
if (!simulator.parseBulletin(config.official)) throw Error('Invalid bulletin snapshot');
if (!Array.isArray(config.pools) || config.pools.length === 0) throw Error('No configured pools');
for (const file of files) {
  if (!lstatSync(file).isFile()) throw Error('Not a regular file: ' + file);
}

const output = process.argv[2] || 'dist';
mkdirSync(output);
for (const file of files) copyFileSync(file, join(output, file));
console.log(output + ': ' + files.length + ' files, ' + (config.pools.length + config.official.events.length) + ' banners, checked ' + config.official.checkedAt);

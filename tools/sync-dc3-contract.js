#!/usr/bin/env node
'use strict';
// Copies the DeviceClass3 API contract (contract/dc3-api.json) into test/contract/ and records where it came from
// (test/contract/dc3-api.source.json: repo, commit, sha256). The tests use only the copy, so they run without the
// DeviceClass3 repo. The same script lives in station-sim and SuperStationAutomation².
//   node tools/sync-dc3-contract.js [path to DeviceClass3]   copy (default ../../DeviceClass3)
//   node tools/sync-dc3-contract.js --check [path]           copy unchanged? (exit 1 if edited); notes a newer DC3
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const COPY = path.join(ROOT, 'test', 'contract', 'dc3-api.json');
const SOURCE = path.join(ROOT, 'test', 'contract', 'dc3-api.source.json');
// Line ends do not count (git autocrlf turns LF into CRLF on Windows checkouts).
const sha256 = (buf) => crypto.createHash('sha256').update(buf.toString('utf8').replace(/\r\n/g, '\n')).digest('hex');

function git(dc3, args) {
  try { return execFileSync('git', ['-C', dc3, ...args], { encoding: 'utf8' }).trim(); } catch { return null; }
}

function main(argv) {
  const check = argv.includes('--check');
  const dc3 = path.resolve(ROOT, argv.find((a) => !a.startsWith('--')) || '../../DeviceClass3');
  const original = path.join(dc3, 'contract', 'dc3-api.json');
  if (check) {
    const source = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
    if (sha256(fs.readFileSync(COPY)) !== source.sha256) {
      console.error('test/contract/dc3-api.json was edited: never edit the copy, run tools/sync-dc3-contract.js');
      return 1;
    }
    if (fs.existsSync(original) && sha256(fs.readFileSync(original)) !== source.sha256) {
      console.log(`note: ${original} differs from the copy (DeviceClass3 changed the contract): sync it`);
    }
    return 0;
  }
  const bytes = fs.readFileSync(original);
  const doc = JSON.parse(bytes.toString('utf8'));
  const status = git(dc3, ['status', '--porcelain', '--', 'contract/dc3-api.json']);
  fs.mkdirSync(path.dirname(COPY), { recursive: true });
  fs.writeFileSync(COPY, bytes);
  fs.writeFileSync(SOURCE, JSON.stringify({
    repo: 'github.com/dm5xx/DeviceClass3',
    file: 'contract/dc3-api.json',
    apiVersion: doc.apiVersion,
    commit: git(dc3, ['rev-parse', 'HEAD']),
    uncommitted: status === null ? null : status !== '',
    sha256: sha256(bytes),
  }, null, 2) + '\n');
  console.log(`copied DC3 API ${doc.apiVersion} from ${original}${status ? ' (uncommitted in DeviceClass3!)' : ''}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));

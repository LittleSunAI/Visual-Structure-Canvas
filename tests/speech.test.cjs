'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
test('Vosk loads the prebuilt Windows x64 speech binding', {
  skip: process.platform !== 'win32' || process.arch !== 'x64'
}, () => {
  require('../advisor/wake-worker.js');
  const vosk = require('vosk');
  assert.equal(typeof vosk.Model, 'function');
  vosk.setLogLevel(-1);
});
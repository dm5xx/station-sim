'use strict';
// Public API for in-process use (SSA² tests): startStation(config?, {holdMs, keepaliveMs, control}).
const { Station, startStation, loadConfig, validateConfig, DEFAULT_CONFIG } = require('./Station');
const { Dc3Device } = require('./dc3/Dc3Device');
const { FlexRadio } = require('./flex/FlexRadio');
const { buildPacket, parsePacket } = require('./flex/FlexDiscovery');
const { TestService } = require('./web/TestService');

module.exports = { Station, startStation, loadConfig, validateConfig, DEFAULT_CONFIG, Dc3Device, FlexRadio, TestService, buildPacket, parsePacket };

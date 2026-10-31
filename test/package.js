'use strict';

// The package files: package.json, io-package.json and the admin's jsonConfig, against ioBroker's rules and schemas.
const path = require('node:path');
const { tests } = require('@iobroker/testing');

tests.packageFiles(path.join(__dirname, '..'));

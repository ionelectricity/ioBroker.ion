'use strict';

/*
 * The adapter needs @ionelectricity/lan 0.3 or newer, which names channels and relay groups by id. With an older
 * package it refuses to start, and says which version it needs, rather than fail later on a group number.
 */

const assert = require('node:assert/strict');
const path = require('node:path');

describe('@ionelectricity/lan', () => {
    const lanPath = require.resolve('@ionelectricity/lan');
    const lib = name => path.join(__dirname, '..', '..', 'lib', `${name}.js`);

    it('is a version that names channels and groups by id', () => {
        const { Channel, Group } = require('../../lib/lan');
        assert.deepEqual(Object.values(Channel), ['channel1', 'channel2', 'channel3', 'channel4']);
        assert.deepEqual(Object.values(Group), ['group1', 'group2', 'group3', 'group4']);
    });

    it('with 0.2, the adapter refuses to load and says which version it needs', () => {
        const ours = ['lan', 'objects', 'devices'].map(lib);
        const saved = new Map([lanPath, ...ours].map(file => [file, require.cache[file]]));
        // What 0.2 exported: the same, without the Channel and Group ids.
        const { Channel, Group, ...older } = require('@ionelectricity/lan');
        assert.ok(Channel && Group, 'the installed package is 0.3 or newer');
        try {
            require.cache[lanPath] = /** @type {any} */ ({
                id: lanPath, filename: lanPath, loaded: true, exports: { ...older, version: '0.2.0' },
            });
            for (const file of ours) {
                delete require.cache[file];
            }
            // lib/devices.js is what main.js loads; it loads the other two.
            for (const name of ['devices', 'objects', 'lan']) {
                assert.throws(() => require(lib(name)), {
                    name: 'Error',
                    message: 'The iON adapter needs @ionelectricity/lan 0.3 or newer, which names channels and ' +
                        'groups by id, not 0.2.0.',
                }, name);
            }
        } finally {
            for (const [file, module] of saved) {
                if (module) {
                    require.cache[file] = module;
                } else {
                    delete require.cache[file];
                }
            }
        }
    });
});

'use strict';

/*
 * The @ionelectricity/lan package, checked: the adapter needs 0.3 or newer, which names channels and relay groups by
 * id, channel1 to channel4 and group1 to group4 (ion-lan#7). 0.2 numbered them, and the adapter would fail later, on
 * a number, so with it the adapter refuses to start and says which version it needs.
 */

const lan = require('@ionelectricity/lan');

if (!lan.Channel || !lan.Group) {
    throw new Error('The iON adapter needs @ionelectricity/lan 0.3 or newer, which names channels and groups by id, ' +
        `not ${lan.version || 'an older version'}.`);
}

module.exports = lan;

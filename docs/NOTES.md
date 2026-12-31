# Notes: version 0.2.0 (December 2026)

Work notes of the December marathon, unit `open-github-issues/integration-iobroker-ion` (kiro-web sampaio96 "December marathon f1c47b32" (sub-agent iobroker)), branch `marathon/integration-iobroker-ion`. The user-facing description is the [README](../README.md), whose "Changes in version 0.2.0" lists every change, old and new.

## What changed

- **@ionelectricity/lan 0.3.0** from [ion-lan-js](https://github.com/ionelectricity/ion-lan-js) (the archived ion-lan repository was split on 2026-12-29). 0.3.0 is [ion-lan-js#2](https://github.com/ionelectricity/ion-lan-js/pull/2), not merged yet; it names channels and relay groups by id ([ion-lan#7](https://github.com/ionelectricity/ion-lan/issues/7)). `package.json` asks for `^0.3.0`, and `lib/lan.js` refuses to load an older package: the adapter doesn't start, and its log says "The iON adapter needs @ionelectricity/lan 0.3 or newer, which names channels and groups by id, not 0.2.0."
- **Ids in the adapter's own objects too**, since ion-lan#7 says no driver may number channels or groups. The relay's channels are `channels.channel1` to `channels.channel4` and its groups `groups.group1` to `groups.group4` (folders `channels` and `groups`; 0.1.0 had `channel1` and `group1` next to the device's own states). A channel's `group` state holds the group's id, a string (`"group1"`), where 0.1.0 had a number. Object names, log lines and warnings name ids: "channel1", "group1: channel1, channel2", "group2 is locked: …", "group1 (channel1, channel2); group2 (channel3, channel4)".
- **Numbers refused.** The subscriptions take any name in the group's place (`*.groups.*.on`, `.mode`, `.release`), so a write to `groups.2.on` reaches the adapter, which sends nothing and warns: `There is no group "2" in relay_….groups.2.on: the groups are group1 to group4. Groups are named, not numbered: write relay_….groups.group2.on, not relay_….groups.2.on.` Near misses (`group_2`, the relay's own key, `Group2`, `group-2`, `group 2`) get "Did you mean relay_….groups.group2.on?". A group the relay doesn't have gets "group3 has no channels, so it doesn't exist. The relay's groups: group1, group2." (with "The channels were regrouped; its objects go with the next reading." when it existed at the last reading).
- **Error advice in the adapter's terms.** The adapter's own messages name the state to write (`….groups.group2.mode`, `….groups.group2.release`). Where a message of the package reaches the log unchanged, `inAdapterTerms` turns its `setMode(RelayMode.MANUAL_OVERRIDE, 'group2')` into "write manual_override to relay_….groups.group2.mode", and its `read()` advice into "The next reading shows …".
- **Names**, after BRANDS.md's December names: iON Circuits (the iON 4-Circuit Smart Relay, in the README's first line and the `package.json` description) and HANblue® in prose: `io-package.json` `titleLang`, `desc` and `news` in all eleven languages, the settings page, the relay's device object (`desc`), the log label (`iON Circuits "Workshop" at 192.168.1.50`) and the log lines. Keywords and identifiers keep plain `HANblue`; `iON Circuits` is a new keyword. Version 0.2.0 in `package.json` and `io-package.json`, with its `common.news` entry.
- **Unchanged:** the HANblue® objects (phases `L1` to `L3` and tariffs `tariff1` to `tariff6` keep their numbers), the device ids (`relay_…`, `hanblue_…`), the adapter name `ion`, the settings and their `native` keys, the commands' values and the lock rules.

## How to test

```sh
git clone -b marathon/open-github-issues-ion-lan-strings-js --recurse-submodules https://github.com/ionelectricity/ion-lan-js.git ../ion-lan-js
(cd ../ion-lan-js && npm install && npm pack)
npm install --no-save ../ion-lan-js/ionelectricity-lan-0.3.0.tgz   # a copy, not a link: npm pack bundles it
ION_LAN_SIMULATOR=../ion-lan-js/ion-lan-simulator/simulator/ion_sim.py npm test   # unit, devices, package
TMPDIR=<a writable folder> ION_LAN_SIMULATOR=../ion-lan-js/ion-lan-simulator/simulator/ion_sim.py npm run test:integration
```

Without `ION_LAN_SIMULATOR`, the tests look for a checkout of [ion-lan-simulator](https://github.com/ionelectricity/ion-lan-simulator) next to this repository. Once ion-lan-js#2 and [ion-lan-js#1](https://github.com/ionelectricity/ion-lan-js/pull/1), which it builds on, are merged, leave out `-b marathon/open-github-issues-ion-lan-strings-js`.

Last run (2026-12-31 21:05 UTC, Node.js 24.24.0, npm 11.4.2, Python 3.11.15, @ionelectricity/lan 0.3.0 packed from ion-lan-js#2 at 0eb8bb0, simulator from its ion-lan-simulator submodule at 9245318; mocha 12.0.3, @iobroker/testing 6.3.6, @iobroker/adapter-core 3.6.0, js-controller 8.0.5 in the integration test): **unit 22, devices 22, package 50 and integration 7 tests pass**. Before the change, the 0.1.0 code with @ionelectricity/lan 0.2.0 passed unit 15, devices 16, package 50 and integration 6, on the same versions.

New tests: the tree under `channels` and `groups` with nothing numbered in ids or names (`test/unit/objects.test.js`, `test/devices`); a group named by number, near misses, prototype keys (`__proto__`, `constructor`, `hasOwnProperty`, `toString`), `group5`, `channel2` and an empty name, each refused before anything is sent and with the state to write where it is clear; a group without channels; a group regrouped away since the last reading; the numbered refusal in a real js-controller (`test/integration.js`); and the refusal to load with @ionelectricity/lan 0.2 (`test/unit/lan.test.js`, which fakes 0.2's exports); and, from the review, the package's real messages taken from the simulator (`test/devices`: the `setMode()` advice for one and two groups, a mode change under way, a switch command that waited for an earlier one and wasn't sent), so that a change in the package's wording shows in the tests. With the real 0.2.0 package bundled instead, the adapter doesn't start in js-controller 8.0.5 either: the integration test's "The adapter starts" fails, and the adapter's output is the error above.

## Decisions

- **Folders `channels` and `groups`.** The unit's examples are `…channels.channel1.voltage` and `…groups.group1.on`. 0.1.0's flat `channel1` and `group1` already used ids; the folders make the tree the package's `reading.channels.channel1` and `reading.groups.group1` (and the Node-RED messages), keep the collections apart from the device's own states, and cost nothing while there are no users, in a version that breaks the `group` state anyway.
- **Where numbers can come in.** An ioBroker adapter takes no message payloads: users name groups in state ids, so that is where the rule applies. A refused write is warned about once per state (then at debug level, like the other refusals), and the state is left as written: it has no object, and the adapter doesn't delete what a script wrote. Writes to 0.1.0's ids (`relay_….group2.on`) aren't caught, since the adapter no longer subscribes to them; the README tells 0.1.0 users what to change.
- **Duplicates** have no counterpart here: a state id names one group. Repeated writes to one state run in order, and the newest one takes over the acknowledgement, as in 0.1.0 (the queue test).
- **Prototype keys** are names like any other: group ids are checked against the package's `Group` list, and only checked ids are looked up in the package's group objects.
- **Channels** are read-only states, so no input names a channel, and there is no channel counterpart of the group refusal.
- **Messages start with the id in lower case** ("group2 is locked: …"), as the package's do; ids are case-sensitive, so `Group2` is refused, with "Did you mean".
- **Version 0.2.0**, not 1.0.0 (changed in the review): a breaking change in a 0.x version bumps the minor part, as @ionelectricity/lan did (0.2 to 0.3) and as the other drivers did for the same change (ion-home-assistant, ion-telegraf and ion-venus-os from 0.2 to 0.3; ion-node-red, already past 1, from 3 to 4). 1.0.0 would declare the objects stable, which is better left to the first published version.
- **Translations**: product names stay as they are in every language. German uses its compound rule (`iON-Circuits-Relais`, `HANblue®-Zählerleser`, like 0.1.0's `HANblue-Zählerleser`), Dutch `iON Circuits-relais`, Portuguese is European Portuguese.
- **The URLs are right now.** November's notes say `github.com/ionelectricity/ioBroker.ion` didn't exist; the repository is there now, so `package.json` and `io-package.json` keep those URLs.

## Open for Gonçalo

- **Folders or flat ids?** `channels.channel1` and `groups.group1` instead of 0.1.0's `channel1` and `group1` under the device. Say if you'd rather keep the flat ids; only the `group` value and the names numbered channels and groups there.
- **0.1.0's objects stay** after an upgrade, and stop updating; the README says to delete the relays' device objects. There are no users, so the adapter doesn't clean them up itself; once there are, it could delete the old `channel1` to `channel4` and `group1` to `group4` objects at its first start.
- **Connection errors in code terms.** Some of the package's messages give advice as code, such as `pass { passcode: "..." }` or `Pass https: false or leave it unset.`; the adapter logs them as they are, as 0.1.0 did. They don't name channels or groups, so this unit leaves them; they could be worded in the settings page's terms (Passcode, HTTPS: Off).
- **Translations** of `news` and `desc` were written without a native speaker's check; the settings page is still English only (`i18n: false`).
- **js-controller versions.** `io-package.json` asks for js-controller 6.0.11 or later; this run tested 8.0.5 only (`controllerVersion: 'latest'`), and November tested 7.2.5.
- November's open points below (firmware, licence, icon, publishing, managed groups) still stand, except the repository's URL.

# Notes: the adapter on ion-lan 0.2.0 (relay groups)

These are November's notes, kept as they were: their repositories and commands are from before ion-lan was split. Version 0.2.0's notes above have the current ones.

Branch `marathon/pip-npm-drivers`, November 2026 (prompts repository: `pip-npm-drivers/`). October left steps 1 and 2 of 6 on GitHub (`4410ef7`: settings, objects, one loop per device); step 3 was only on a Mac. Since then the relay firmware replaced its two build variants with **relay groups**: each of the four channels is in one of up to four groups, the group's channels switch together, and each group has a mode. ion-lan 0.2.0 follows the firmware, and the adapter follows ion-lan; there are no users, so nothing is migrated.

## Plan

1. [x] Objects for relay groups (`6b10dcf`): per channel the measurements, `on` and `group`; per group that exists `on`, `mode`, `reportedMode`, `modeCause`, `locked`, `release`.
2. [x] Reading and commands (`e6c7386`): group objects made, renamed and deleted as an installer regroups (also groups that went while the adapter was stopped); writes without ack become ion-lan commands; refusals logged once, the state put back.
3. [x] Settings page (`07c73de`): tables of relays and HANblues; the admin encrypts the passcodes (`encryptedAttributes`), the adapter decrypts them.
4. [x] Integration test in a real js-controller (`6518214`).
5. [x] Commands one after the other (`8ae4dfe`).
6. [x] README, these notes, banned-word scan, PR.

## Decisions

- **Only `release` releases a lock.** ion-lan takes `manual_override` as the release of a locked group; the adapter reads the groups first and refuses `manual_override` for a locked group, so that a script that puts every group in manual override never clears a protection trip. Same rule as the Node-RED, FUXA, OPC UA and Home Assistant drivers. `release` on a group that isn't locked changes nothing and logs it.
- **Switching needs manual override** (or a schedule override another app started), as in ion-lan and the app; `managed` groups refuse it too.
- **Commands queue per relay.** ioBroker passes state changes on without waiting, so a script's `mode` then `on` reached ion-lan together and the switch was checked before the mode change. Now each relay's commands run in the order they come. A reading taken while a command waits leaves that state alone; a newer write to the same state takes over its acknowledgement.
- **Ids:** device objects are named after the address (and port), so renaming a device keeps its ids. Groups are `group1` to `group4`, named "Group 1: channels 1, 2".
- **`@ionelectricity/lan` travels inside the package** (`bundleDependencies`) until it is on npm; `package-lock.json` is gitignored, since it would record a local tarball path.

## How to test

```sh
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ion-lan.git ../ion-lan
(cd ../ion-lan/js && npm ci && npm run build && npm pack)
npm install --no-save ../ion-lan/js/ionelectricity-lan-0.2.0.tgz   # a copy, not a link: npm pack bundles it
ION_LAN_SIMULATOR=../ion-lan/simulator/ion_sim.py npm test           # unit, devices, package
TMPDIR=<a writable folder> ION_LAN_SIMULATOR=../ion-lan/simulator/ion_sim.py npm run test:integration
```

The device tests and the integration test start ion-lan's simulator (python3) on free local ports, and are skipped without it. The integration test installs js-controller from npm into `TMPDIR`.

## Status

- 2026-11-30 04:15 (previous session): steps 1 to 4 pushed; README and notes not written.
- 2026-11-30 13:50: commands queue (`8ae4dfe`, with a test that fails without it), README, these notes. Against ion-lan `ae3e533` on Node.js 22.23.4: unit 15, devices 16, package 50 and integration 6 tests pass (js-controller 7.2.5). `iobroker url <the packed .tgz>` installed the adapter with ion-lan bundled, and `iobroker add ion` added an instance, in the test's js-controller. Banned-word scan: no hits.

**Tested** against the simulator: settings (defaults, bad rows, encrypted passcodes, minimum intervals), objects and values, stale readings, a refused passcode, a relay that is starting, an unreachable device, the HANblue; switching, modes, refusals and their messages, a protection trip and a switch on the panel and their release, a state left alone while its command runs, regrouping at runtime and while stopped; in js-controller: start, reading, switching from states, a refusal, a release, regrouping.

**Not tested:** a real ioBroker installation (only the test controller), the admin page in a browser (its JSON passes the schema check of the package tests), a real relay or HANblue, HTTPS with certificates, the firmware itself (see below).

## Open for Gustavo

- **Firmware it needs:** the relay's main branch still has `channel_N` keys and POST on `/api/relays`, and releases a lock with the mode `unlock`. Through ion-lan 0.2.0 the adapter needs PRs #86 to #90 (group keys, PATCH) and issue #94 (`manual_override` as the release).
- **Licence:** AGPL-3.0-only, like the other drivers. Most ioBroker adapters are MIT; the ioBroker repository accepts both.
- **Icon:** `admin/ion.png` is a placeholder; the iON icon goes there. `io-package.json` `extIcon` and `readme` point at the `ionelectricity` URLs below.
- **Names and URLs:** npm `iobroker.ion` (free on npm today); `package.json` points at `github.com/ionelectricity/ioBroker.ion`, which doesn't exist: the repository is `ion-intelligent-electricity/ioBroker.ion`. Transfer it, or change the URLs.
- **Publishing:** `bundleDependencies` goes once `@ionelectricity/lan` is on npm. Before the ioBroker repositories: the adapter checker, and translations of the admin page's texts (they are English only).
- **Managed groups:** switch commands are refused in `managed`, as ion-lan and the app do, although the firmware takes them.

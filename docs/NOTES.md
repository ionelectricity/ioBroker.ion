# Notes: the adapter on ion-lan 0.2.0 (relay groups)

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

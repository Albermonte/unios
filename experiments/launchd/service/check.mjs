import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [, , bootPath, servicePath, clientPath] = process.argv;
assert.ok(bootPath && servicePath && clientPath && process.argv.length === 5,
  'Usage: node check.mjs BOOT_LOG SERVICE_LOG CLIENT_LOG');

const [boot, service, client] = await Promise.all(
  [bootPath, servicePath, clientPath].map(path => readFile(path, 'utf8')),
);
const serviceLines = service.trim().split(/\r?\n/);
const clientLines = client.trim().split(/\r?\n/);
const checkedIn = serviceLines[0].match(/^service check-in pid ([1-9]\d*) ppid 1 name dev\.unios\.mach-service$/);
const lookedUp = clientLines[0].match(/^client lookup pid ([1-9]\d*) ppid 1 name dev\.unios\.mach-service$/);
const reply = clientLines[1]?.match(/^client received reply from pid ([1-9]\d*) nonce ([0-9a-f]{8}) value 42$/);

assert.ok(checkedIn, 'Missing launchd service check-in');
assert.ok(lookedUp, 'Missing independent client lookup');
assert.ok(reply, 'Missing validated client reply');
const [, servicePid] = checkedIn;
const [, clientPid] = lookedUp;
const [, senderPid, nonce] = reply;
assert.ok(Number(servicePid) > 1 && Number(clientPid) > 1, 'Expected launchd child processes');
assert.notEqual(servicePid, clientPid, 'Service and client shared a PID');
assert.equal(senderPid, servicePid, 'Reply came from another process');
assert.deepEqual(serviceLines.slice(1), [`service sent reply to pid ${clientPid} nonce ${nonce} value 42`],
  'Service reply record does not match the client PID and nonce');
assert.equal(clientLines.length, 2, 'Unexpected additional client output');

const bootLines = boot.split(/\r?\n/);
assert.match(boot, /^exec \/sbin\/launchd: dyld 0x[\da-f]+ sp 0x[\da-f]+$/m);
for (const [role, pid] of [['service', servicePid], ['client', clientPid]]) {
  const exits = bootLines.filter(line => line.includes(`(/usr/local/bin/unios-mach-${role}) exits, status `));
  assert.deepEqual(exits, [`ikernel: pid ${pid} (/usr/local/bin/unios-mach-${role}) exits, status 0`],
    `Expected one clean exit for ${role} PID ${pid}`);
}

console.log(`PASS launchd Mach service ${servicePid}, client ${clientPid}, nonce ${nonce}`);

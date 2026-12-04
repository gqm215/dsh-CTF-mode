import assert from 'node:assert/strict'
import test from 'node:test'
import { winSpecs } from '../../plugins/cli-layer/manifest-win.mjs'

const byName = Object.fromEntries(winSpecs.map((spec) => [spec.name, spec]))
const config = {
  win: {
    idat: 'C:\\ida\\idat.exe',
    java: 'C:\\jbr\\java.exe',
    jadxJar: 'C:\\jadx\\all.jar',
    adb: 'C:\\adb\\adb.exe',
    vmrun: 'C:\\vm\\vmrun.exe',
    es: 'C:\\es\\es.exe',
    pwsh: 'C:\\pwsh\\pwsh.exe',
    efind: 'C:\\efind.ps1',
    cdb: 'C:\\cdb\\cdb.exe',
  },
}

test('idat defaults to -A and puts the binary last', () => {
  const out = byName.idat.build({ binary: 'D:\\x.exe', script: 'D:\\s.py' }, { config })
  assert.deepEqual(out, { binary: 'C:\\ida\\idat.exe', argv: ['-A', '-SD:\\s.py', 'D:\\x.exe'] })
})

test('jadx uses the JBR java + fat jar + JadxCLI', () => {
  const out = byName.jadx.build({ apk: 'D:\\a.apk', outputDir: 'D:\\out' }, { config })
  assert.deepEqual(out, {
    binary: 'C:\\jbr\\java.exe',
    argv: ['-cp', 'C:\\jadx\\all.jar', 'jadx.cli.JadxCLI', 'D:\\a.apk', '-d', 'D:\\out'],
  })
})

test('jadx argv overrides only the JadxCLI tail', () => {
  const out = byName.jadx.build({ argv: ['--version'] }, { config })
  assert.deepEqual(out.argv, ['-cp', 'C:\\jadx\\all.jar', 'jadx.cli.JadxCLI', '--version'])
})

test('adb and vmrun pass command + args verbatim', () => {
  assert.deepEqual(byName.adb.build({ command: 'devices' }, { config }), {
    binary: 'C:\\adb\\adb.exe',
    argv: ['devices'],
  })
  assert.deepEqual(byName.vmrun.build({ command: 'start', vmx: 'D:\\a.vmx', args: ['nogui'] }, { config }).argv, [
    'start', 'D:\\a.vmx', 'nogui',
  ])
})

test('efind runs pwsh with a constant script and argv fields', () => {
  const out = byName.efind.build({ query: 'ida.exe', path: 'D:\\CTF', max: 5, json: true }, { config })
  assert.deepEqual(out, {
    binary: 'C:\\pwsh\\pwsh.exe',
    argv: ['-NoProfile', '-File', 'C:\\efind.ps1', 'ida.exe', '-Path', 'D:\\CTF', '-Max', '5', '-Json'],
  })
})

test('missing required fields throw unless argv is given', () => {
  assert.throws(() => byName.adb.build({}, { config }), /command.*required/)
  assert.doesNotThrow(() => byName.adb.build({ argv: ['version'] }, { config }))
})

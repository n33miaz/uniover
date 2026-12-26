// The app keeps the sign-in in its own data, which no copy may take to another phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const main = join(import.meta.dirname, '../android/app/src/main');
const read = (file) => readFileSync(join(main, file), 'utf8');

const domains = ['root', 'file', 'database', 'sharedpref', 'external'].flatMap((name) =>
  name === 'external' ? [name] : [name, `device_${name}`],
);

test('the system backup stays off', () => {
  assert.match(read('AndroidManifest.xml'), /android:allowBackup="false"/);
});

// Android 12 and later read these rules besides allowBackup.
test('neither a backup nor a transfer between phones takes any data', () => {
  assert.match(read('AndroidManifest.xml'), /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const rules = read('res/xml/data_extraction_rules.xml');
  for (const mode of ['cloud-backup', 'device-transfer']) {
    const section = rules.match(new RegExp(`<${mode}>([\\s\\S]*?)</${mode}>`))?.[1] ?? '';
    assert.doesNotMatch(section, /<include\b/, mode);
    for (const domain of domains) {
      assert.match(section, new RegExp(`<exclude domain="${domain}" path="\\." />`), `${mode}: ${domain}`);
    }
  }
});

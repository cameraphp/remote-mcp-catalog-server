import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/** The Dockerfile, the CI workflow and the running Node must use the same exact version. */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const image = /node:(\d+\.\d+\.\d+)-trixie-slim@sha256:[0-9a-f]{64}/;

const inDockerfile = image.exec(read('Dockerfile'));
const inWorkflow = image.exec(read('.github/workflows/ci.yml'));
assert.ok(inDockerfile && inWorkflow, 'the Node image must be pinned by version and digest');
assert.equal(inWorkflow[0], inDockerfile[0], 'CI and Dockerfile use different Node images');
assert.equal(process.version, `v${inDockerfile[1]}`, 'the running Node differs from the pinned one');
console.log(`Node ${process.version} matches the Dockerfile and the CI workflow.`);

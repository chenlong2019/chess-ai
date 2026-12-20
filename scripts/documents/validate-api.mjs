import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

// OpenAPI 3.1 uses JSON Schema 2020-12. Keep the validator out of the client bundle.
export function schemaCheck(spec) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const base = 'https://example.invalid/xiangqi.openapi.json';
  ajv.addSchema(spec, base);
  const paths = new Map();
  for (const [route, resource] of Object.entries(spec.paths)) {
    for (const [verb, op] of Object.entries(resource)) {
      paths.set(op.operationId, `${base}#/paths/${route.replaceAll('/', '~1')}/${verb}`);
    }
  }
  return (id, field, data) => {
    const pointer = typeof field === 'number' ? `parameters/${field}` :
      `${field === 'request' ? 'requestBody' : `responses/${field}`}/content/application~1json`;
    const check = ajv.getSchema(`${paths.get(id)}/${pointer}/schema`);
    assert.ok(check, `Missing schema for ${id} ${field}`);
    // Never print an actual request or response, even if validation fails.
    if (!check(data)) assert.fail(`${id} ${field} ${ajv.errorsText(check.errors)}`);
  };
}

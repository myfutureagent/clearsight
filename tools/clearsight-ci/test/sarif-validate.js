'use strict';
const assert = require('node:assert');
// Structural SARIF 2.1.0 validation covering the schema's required properties and the
// constraints GitHub code scanning enforces (the full JSON schema isn't available offline).
function validateSarif(s) {
  assert.equal(s.version, '2.1.0');
  assert.match(s.$schema, /sarif-2\.1\.0/);
  assert.ok(Array.isArray(s.runs) && s.runs.length === 1);
  const r = s.runs[0];
  assert.equal(typeof r.tool.driver.name, 'string');
  const ruleIds = new Set();
  r.tool.driver.rules.forEach((rule) => {
    assert.equal(typeof rule.id, 'string'); assert.ok(!ruleIds.has(rule.id), 'unique rule ids'); ruleIds.add(rule.id);
    assert.equal(typeof rule.shortDescription.text, 'string');
    assert.ok(['none', 'note', 'warning', 'error'].includes(rule.defaultConfiguration.level));
    assert.ok(Array.isArray(rule.properties.tags));
  });
  r.results.forEach((res) => {
    assert.ok(ruleIds.has(res.ruleId));
    assert.ok(Number.isInteger(res.ruleIndex) && res.ruleIndex >= 0);
    assert.ok(['none', 'note', 'warning', 'error'].includes(res.level));
    assert.equal(typeof res.message.text, 'string'); assert.ok(res.message.text.length);
    assert.ok(Array.isArray(res.locations) && res.locations.length >= 1);
    const pl = res.locations[0].physicalLocation;
    assert.equal(typeof pl.artifactLocation.uri, 'string');
    assert.ok(Number.isInteger(pl.region.startLine) && pl.region.startLine >= 1);
    assert.ok(Number.isInteger(pl.region.startColumn) && pl.region.startColumn >= 1);
    if (res.baselineState) assert.ok(['new', 'unchanged', 'updated', 'absent'].includes(res.baselineState));
    for (const v of Object.values(res.partialFingerprints || {})) assert.equal(typeof v, 'string');
  });
}

module.exports = { validateSarif };

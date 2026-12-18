import assert from 'node:assert/strict';
import test from 'node:test';
import { STARTER_SKILLS } from '../src/skills/starterSkills.js';

test('/ui-audit starter skill has the expected name and screenshot prompt', () => {
  const uiAudit = STARTER_SKILLS.find((s) => s.slug === '/ui-audit');
  assert.ok(uiAudit, 'expected /ui-audit in STARTER_SKILLS');
  assert.equal(uiAudit.name, 'Screenshot UI Audit');
  assert.equal(uiAudit.promptTemplate, 'Address each numbered mark in the attached annotated screenshot.');
});

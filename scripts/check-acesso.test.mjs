import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, scan } from './check-acesso.mjs';

const rules = (text) => scan('a.ts', text).map((f) => f.rule);

test('acusa permissão, papel e conta lidos do token', () => {
  for (const l of ["if (payload.realm_access?.roles.includes('x')) ok();", 'const { resource_access } = data;', 'const s = claims.scope;', "const g = token?.['groups'];", 'const o = decoded.organization;', 'const t = x.mg_tenant;'])
    assert.ok(rules(l).includes('permissao-do-token'), l);
});

test('acusa decisão por papel, escrita no Keycloak e leitor de token', () => {
  assert.deepEqual(rules("if (req.user?.roles?.includes('admin')) ok();"), ['papel-no-codigo']);
  assert.deepEqual(rules('await fetch(`${base}/admin/realms/${realm}/users`);'), ['escrita-no-keycloak']);
  assert.deepEqual(rules("import { jwtVerify } from 'jose';"), ['leitor-de-token']);
  assert.deepEqual(rules("const j = require('jsonwebtoken');"), ['leitor-de-token']);
});

test('acusa login que pede organização ou papel ao Keycloak', () => {
  for (const l of ["params: { scope: 'openid profile email organization:*' }", "if (process.env.KEYCLOAK_ORGANIZATIONS === 'true') ok();", "scope: 'openid roles',"])
    assert.deepEqual(rules(l), ['conta-no-login'], l);
});

test('não acusa identidade, permissão do control plane nem comentário', () => {
  for (const l of ['const sub = payload.sub;', "scope: 'openid profile email',", "const tipo = 'organization.parties.changed.v1';", "principal.scopes.includes('rocket:admin');", 'const r = role.permissions.includes(key);', '// realm_access não concede nada', ' * lê mg_tenant'])
    assert.deepEqual(rules(l), [], l);
});

test('exceção vale só para a regra e o arquivo dela, e reprova quando sobra ou não tem motivo', () => {
  const found = scan('a.ts', 'const s = claims.scope;');
  const ok = { rule: 'permissao-do-token', path: 'a.ts', reason: 'motivo' };
  assert.deepEqual(judge(found, [ok]), { blocking: [], stale: [], unexplained: [] });
  assert.equal(judge(found, [{ ...ok, path: 'b.ts' }]).blocking.length, 1);
  assert.equal(judge([], [ok]).stale.length, 1);
  assert.equal(judge(found, [{ ...ok, reason: ' ' }]).unexplained.length, 1);
});
